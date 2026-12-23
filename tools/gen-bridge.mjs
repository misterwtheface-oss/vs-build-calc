#!/usr/bin/env node
/**
 * gen-bridge.mjs — Phase 1 of the CSV→datamine migration (see MIGRATION_PLAN.md).
 *
 * Builds the durable JOIN SPINE between the app's name-keyed weapon data and the datamine's
 * WID-keyed authoritative data. Emits data/generated/wid_bridge.json:
 *
 *   { app_name -> { wid, class, source, real_name, matched_by } }   ("app_only" entries have wid:null)
 *
 * Matching precedence (transparent — each result carries `matched_by`):
 *   1. curated alias           (data/overlays/name_aliases.json "aliases")           → matched_by:"alias"
 *   2. declared app_only       (overlay "app_only"; beats every automatic match)     → wid:null, matched_by:"app-only"
 *   3. exact unique real_name  (weapons_all.json real_name, no collision)            → matched_by:"exact"
 *   4. collision real_name     (shared real_name; resolved by rule or override)      → matched_by:"collision-*"
 *   5. normalized secondary    (real_name/name/wid/frameName, alnum-lowered, unique) → matched_by:"normalized"
 *      then an unresolved Special-category entry                                     → wid:null, matched_by:"app-only"
 *   6. unresolved              → reported as an ERROR (needs a curated disposition)
 *
 * The datamine lives OUTSIDE the app repo (sibling dirs). Its root defaults to REPO_ROOT/..
 * (the workspace), overridable via VS_DATAMINE_ROOT. The OUTPUT is committed into the app repo,
 * so build-data.mjs stays self-contained and reproducible without the datamine present — the
 * generator is only re-run when refreshing from a new datamine export.
 *
 * Usage: node tools/gen-bridge.mjs [--write]   (default: dry-run report; --write emits the JSON)
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT      = join(__dirname, '..');
const DATAMINE_ROOT  = process.env.VS_DATAMINE_ROOT || join(REPO_ROOT, '..');
const WEAPONS_ALL    = join(DATAMINE_ROOT, '_vs_extract/OUTPUT/weapons_all.json');
const WID_CLASS_MAP  = join(DATAMINE_ROOT, '_vs_decompile/code/wid_class_map.json');
const DATA_JS        = join(REPO_ROOT, 'data/data.js');
const ALIAS_FILE     = join(REPO_ROOT, 'data/overlays/name_aliases.json');
const OUT_FILE       = join(REPO_ROOT, 'data/generated/wid_bridge.json');
const doWrite = process.argv.includes('--write');

const norm = s => (s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
// Suffix tokens that mark a NON-primary variant when two WIDs share a real_name
// (counterpart/follower/pickup/selector art, whip-tip skins). Used to break collision ties.
const VARIANT_TOKENS = /(COUNTER|FOLLOWER|PICKUP|SELECTOR|CENTRAL|WHIP|SKIN|ALT|EVO\d|_2$|2$)/i;

function readJson(p, what) {
  if (!existsSync(p)) { console.error(`gen-bridge: missing ${what}: ${p}`); process.exit(1); }
  return JSON.parse(readFileSync(p, 'utf8'));
}

// The app's authoritative weapon identity set is the BUILT data.js (VS_DATA.weapons) — already
// parsed by build-data.mjs's full RFC-4180 + brace-aware CSV reader. Sourcing names/categories from
// there (rather than re-parsing the brace-DSL CSV) avoids duplicating that parser and guarantees the
// bridge covers exactly the weapons the app actually ships.
function readAppWeapons(p) {
  const sandbox = { window: {} };
  new Function('window', readFileSync(p, 'utf8'))(sandbox.window);
  return (sandbox.window.VS_DATA.weapons || []).map(w => ({ name: w.name, category: w.category || 'Base' }));
}

const weaponsAll = readJson(WEAPONS_ALL, 'weapons_all.json');
const widClass   = readJson(WID_CLASS_MAP, 'wid_class_map.json').map || {};
const alias      = existsSync(ALIAS_FILE) ? JSON.parse(readFileSync(ALIAS_FILE, 'utf8')) : { aliases: {}, collision_overrides: {}, app_only: [] };
const appWeapons = readAppWeapons(DATA_JS);

// Build datamine indexes.
const byRealName = new Map();      // real_name -> [wid]
const normIndex  = new Map();      // normalized key -> Set(wid)
for (const [wid, v] of Object.entries(weaponsAll)) {
  const rn = (v.real_name || '').trim();
  if (rn) { if (!byRealName.has(rn)) byRealName.set(rn, []); byRealName.get(rn).push(wid); }
  for (const c of [v.real_name, v.name, wid, (v.frameName || '').replace(/\.png$/i, '')]) {
    const k = norm(c); if (!k) continue;
    if (!normIndex.has(k)) normIndex.set(k, new Set());
    normIndex.get(k).add(wid);
  }
}

function resolveCollision(wids) {
  // Prefer a WID whose name lacks a variant-suffix token; tie-break by shortest WID.
  const primaries = wids.filter(w => !VARIANT_TOKENS.test(w));
  const pool = primaries.length ? primaries : wids;
  return [...pool].sort((a, b) => a.length - b.length || a.localeCompare(b))[0];
}

const info = wid => {
  const v = weaponsAll[wid] || {};
  return { wid, class: (widClass[wid] || {}).class || null, source: v.source || null, real_name: (v.real_name || '').trim() || null };
};

const appOnly = new Set(alias.app_only || []);
const bridge = {};
const report = { exact: 0, alias: 0, collisionAuto: 0, collisionOverride: 0, normalized: 0, appOnly: 0, unresolved: [], collisions: [] };

for (const { name, category } of appWeapons) {
  if (alias.aliases && alias.aliases[name]) {
    bridge[name] = { ...info(alias.aliases[name]), matched_by: 'alias' }; report.alias++; continue;
  }
  // a declared disposition beats every automatic match: a pickup may share its name with a weapon
  // (Nduja Fritta the pickup ≠ NDUJA; Rapid Fire the pickup ≠ FB_RAPIDFIRE)
  if (appOnly.has(name)) {
    bridge[name] = { wid: null, class: null, source: null, real_name: null, matched_by: 'app-only' }; report.appOnly++; continue;
  }
  const exact = byRealName.get(name);
  if (exact && exact.length === 1) { bridge[name] = { ...info(exact[0]), matched_by: 'exact' }; report.exact++; continue; }
  if (exact && exact.length > 1) {
    const override = (alias.collision_overrides || {})[name];
    const chosen = override && exact.includes(override) ? override : resolveCollision(exact);
    bridge[name] = { ...info(chosen), matched_by: override ? 'collision-override' : 'collision-auto' };
    report[override ? 'collisionOverride' : 'collisionAuto']++;
    report.collisions.push({ name, chosen, candidates: exact, override: !!override });
    continue;
  }
  const nk = normIndex.get(norm(name));
  if (nk && nk.size === 1) { bridge[name] = { ...info([...nk][0]), matched_by: 'normalized' }; report.normalized++; continue; }
  if (category === 'Special') {
    bridge[name] = { wid: null, class: null, source: null, real_name: null, matched_by: 'app-only' }; report.appOnly++; continue;
  }
  report.unresolved.push({ name, category, normCandidates: nk ? [...nk] : [] });
}

// ─── Report ───────────────────────────────────────────────────────────────
const total = appWeapons.length;
const resolved = report.exact + report.alias + report.collisionAuto + report.collisionOverride + report.normalized;
console.log(`\ngen-bridge: ${total} app weapons`);
console.log(`  exact real_name .......... ${report.exact}`);
console.log(`  curated alias ............ ${report.alias}`);
console.log(`  collision (auto) ......... ${report.collisionAuto}`);
console.log(`  collision (override) ..... ${report.collisionOverride}`);
console.log(`  normalized secondary ..... ${report.normalized}`);
console.log(`  → resolved to a WID ...... ${resolved}`);
console.log(`  app-only (no stats) ...... ${report.appOnly}`);
console.log(`  UNRESOLVED ............... ${report.unresolved.length}`);

if (report.collisions.length) {
  console.log(`\n  collisions auto-resolved (review; pin via "collision_overrides" if wrong):`);
  for (const c of report.collisions)
    console.log(`   • ${c.name}: → ${c.chosen}   [candidates: ${c.candidates.join(', ')}]${c.override ? ' (override)' : ''}`);
}
if (report.unresolved.length) {
  console.log(`\n  ⚠ UNRESOLVED — add to name_aliases.json ("aliases" wid, or "app_only"):`);
  for (const u of report.unresolved)
    console.log(`   • ${u.name} [${u.category}]${u.normCandidates.length ? '  near: ' + u.normCandidates.join(', ') : ''}`);
}

if (doWrite) {
  mkdirSync(dirname(OUT_FILE), { recursive: true });
  const payload = {
    _comment: 'GENERATED by tools/gen-bridge.mjs — do not edit by hand. app display-name → datamine WID join spine (MIGRATION_PLAN.md Phase 1). Curate exceptions in data/overlays/name_aliases.json.',
    _stats: { total, resolved, appOnly: report.appOnly, unresolved: report.unresolved.length },
    map: bridge,
  };
  writeFileSync(OUT_FILE, JSON.stringify(payload, null, 2) + '\n');
  console.log(`\n  wrote ${OUT_FILE}`);
} else {
  console.log(`\n  (dry run — re-run with --write to emit data/generated/wid_bridge.json)`);
}

process.exit(report.unresolved.length ? 1 : 0);
