#!/usr/bin/env node
/**
 * gen-factual.mjs — Phase 2 of the CSV→datamine migration (see MIGRATION_PLAN.md).
 *
 * Generates the OBJECTIVE weapon data straight from the datamine, joined to app display-names via
 * the Phase-1 bridge (data/generated/wid_bridge.json). Emits:
 *
 *   data/generated/weapons.factual.json   — app_name -> { wid, class, source, rarity, sealable,
 *                                            bulletType, poolLimit, crit:{chance,mul}, levels:[…],
 *                                            limit_break:[…] }
 *   data/generated/parity_report.md        — where the datamine disagrees with the current app data.js
 *
 * These are FACTUAL fields only (exist in the game binary): base per-level stats, crit, sealable,
 * rarity, bulletType, pool limit, limit-break table. It NEVER touches editorial fields (traits,
 * blurbs, arcana ratings, ode_category) — those stay hand-authored. This phase produces the
 * generated file + a discrepancy report; it does NOT change data.js (build-data.mjs still owns that
 * until Phase 3 flips the merge). Datamine values are ground truth; the report exists so a human
 * signs off on each divergence before Phase 3.
 *
 * Usage: node tools/gen-factual.mjs [--write]   (default: report to stdout; --write emits files)
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evolutionsByWid } from './evo-from-game.mjs';
import { levelTexts, loadLoc } from './level-text.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT     = join(__dirname, '..');
const DATAMINE_ROOT = process.env.VS_DATAMINE_ROOT || join(REPO_ROOT, '..');
const WEAPONS_ALL   = join(DATAMINE_ROOT, '_vs_extract/OUTPUT/weapons_all.json');
const LIMITBREAK    = join(DATAMINE_ROOT, '_vs_extract/OUTPUT/limitbreak_all.json');
const GLIMMER       = join(DATAMINE_ROOT, '_vs_decompile/code/glimmer_map.json');
const I2LOC         = join(DATAMINE_ROOT, '_vs_extract/OUTPUT/I2Languages.asset');
const BRIDGE        = join(REPO_ROOT, 'data/generated/wid_bridge.json');
const DATA_JS       = join(REPO_ROOT, 'data/data.js');
const OUT_FACTUAL   = join(REPO_ROOT, 'data/generated/weapons.factual.json');
const OUT_REPORT    = join(REPO_ROOT, 'data/generated/parity_report.md');
const doWrite = process.argv.includes('--write');

const req = (p, what) => { if (!existsSync(p)) { console.error(`gen-factual: missing ${what}: ${p}`); process.exit(1); } return JSON.parse(readFileSync(p, 'utf8')); };

const weaponsAll = req(WEAPONS_ALL, 'weapons_all.json');
const limitbreak = req(LIMITBREAK, 'limitbreak_all.json');
const bridge     = req(BRIDGE, 'wid_bridge.json (run gen-bridge.mjs --write first)').map;
const glimmer    = req(GLIMMER, '_vs_decompile/code/glimmer_map.json');
if (!existsSync(I2LOC)) { console.error(`gen-factual: missing I2Languages.asset: ${I2LOC}`); process.exit(1); }
const loc        = loadLoc(I2LOC);

// Category (L2, game flags): Union = an evolution merging 2+ weapons (evolvesFrom, power-ups excluded);
// Evolution = any other isEvolution; Counterpart = isSpecialOnly with a *COUNTER WeaponType id;
// Gift = isSpecialOnly power-up (familiars); Special = other isSpecialOnly; Base = the rest.
function categoryOf(wid) {
  const L = weaponsAll[wid].levels[0] || {};
  const weaponsIn = (L.evolvesFrom || []).filter(x => !weaponsAll[x]?.levels?.[0]?.isPowerUp);
  if (L.isEvolution) return weaponsIn.length > 1 ? 'Union' : 'Evolution';
  if (L.isSpecialOnly) return /COUNTER/.test(wid) ? 'Counterpart' : L.isPowerUp ? 'Gift' : 'Special';
  return 'Base';
}

// Limit break rows as the game shows them (L3: LevelUpItemUI.ParseLimitBreakData @0x1874d75c0): label =
// loc lang/limitBreak_<stat>, value = Decimal(float) x factor (power x10; area/speed/critChance/chance x100;
// cooldown x-100; amount/pierce/duration raw ints). Rarity = roll weight, max = cap (raw, not shown in game).
const LB = { power: ['might', 10], area: ['area', 100], speed: ['speed', 100], amount: ['amount', 1], penetrating: ['passes', 1],
  duration: ['duration', 1], cooldown: ['cooldown', -100], critChance: ['critical', 100], chance: ['chance', 100] };
const dec = v => String(Number(Number(Math.fround(v).toPrecision(7)).toPrecision(15)));
function limitBreakRows(rows) {
  if (!rows) return null;
  return rows.map(r => {
    const k = Object.keys(r).find(k => k !== 'rarity' && k !== 'max');
    const [term, mul] = LB[k] || [];
    const t = term && loc.get('lang/limitBreak_' + term);
    if (!t) throw new Error(`gen-factual: no limit-break label for '${k}'`);
    const m = /^(.*?)\s*([+-]?%0%?)$/.exec(t);
    return { stat: m[1], value: m[2].replace('%0', dec(Number(r[k]) * mul)), rarity: String(r.rarity ?? ''), max: r.max == null ? '' : String(r.max) };
  });
}

// Evolutions, in the app's direction (source → result + requirements), named the way the app names weapons.
const evoByWid = evolutionsByWid(weaponsAll, glimmer);
const widToApp = new Map();
for (const [n, b] of Object.entries(bridge)) if (b.wid && !widToApp.has(b.wid)) widToApp.set(b.wid, n);
const appName = wid => widToApp.get(wid) || weaponsAll[wid]?.real_name || wid;   // tech names pass through

// App's current shipped values (for parity) — from the built data.js.
const sandbox = { window: {} };
new Function('window', readFileSync(DATA_JS, 'utf8'))(sandbox.window);
const appByName = new Map(sandbox.window.VS_DATA.weapons.map(w => [w.name, w]));

// Per-level scaling fields we capture (the ones that vary across a weapon's levels).
const LEVEL_FIELDS = ['power', 'area', 'speed', 'amount', 'interval', 'repeatInterval', 'critChance', 'critMul', 'hitsWalls', 'poolLimit'];
const num = v => (v === undefined || v === null || v === '') ? null : (typeof v === 'number' ? v : (isNaN(+v) ? v : +v));

const factual = {};
const cov = { withStats: 0, withCrit: 0, withLB: 0, sealableTrue: 0, appOnly: 0, missingInDatamine: [] };
const parity = { rarity: [], category: [], levels: [], limit: [] };
const norm = x => String(x ?? '').replace(/\s+/g, ' ').trim();

for (const [name, b] of Object.entries(bridge)) {
  if (!b.wid) { cov.appOnly++; continue; }
  const w = weaponsAll[b.wid];
  if (!w) { cov.missingInDatamine.push(`${name} (${b.wid})`); continue; }
  const lv0 = (w.levels && w.levels[0]) || {};
  const levels = (w.levels || []).map(L => {
    const o = { level: L.level };
    for (const f of LEVEL_FIELDS) if (L[f] !== undefined) o[f] = num(L[f]);
    return o;
  });
  const critChance = num(lv0.critChance), critMul = num(lv0.critMul);
  const entry = {
    wid: b.wid, class: b.class, source: b.source, real_name: b.real_name,
    rarity: num(lv0.rarity),
    sealable: lv0.sealable === undefined ? null : !!lv0.sealable,
    bulletType: lv0.bulletType ?? null,
    poolLimit: num(lv0.poolLimit),
    crit: (critChance || critMul) ? { chance: critChance, mul: critMul } : null,
    levels,
    limit_break: limitbreak[b.wid] || null,
    category: categoryOf(b.wid),
    level_ups: levelTexts(b.wid, weaponsAll, loc),
    limit_break_rows: limitBreakRows(limitbreak[b.wid]),
    evo: (evoByWid.get(b.wid) || []).map(e => ({ into: appName(e.into), needs: e.needs.map(appName), ...(e.flags ? { flags: e.flags } : {}) })),
  };
  factual[name] = entry;

  if (levels.some(l => l.power != null)) cov.withStats++;
  if (entry.crit) cov.withCrit++;
  if (entry.limit_break) cov.withLB++;
  if (entry.sealable) cov.sealableTrue++;

  // Parity: rarity is the one FACTUAL field the app already ships (VS_DATA.weapons[].rarity).
  const app = appByName.get(name);
  if (app && entry.rarity != null && Number(app.rarity) !== Number(entry.rarity))
    parity.rarity.push({ name, wid: b.wid, app: app.rarity, datamine: entry.rarity });
  if (app && app.category !== entry.category) parity.category.push({ name, app: app.category, game: entry.category });
  if (app) {
    const a = app.level_ups || [], g = entry.level_ups || [];
    for (let i = 0; i < Math.max(a.length, g.length); i++)
      if (norm(a[i]) !== norm(g[i])) parity.levels.push({ name, level: i + 1, app: a[i], game: g[i] });
    const fmt = r => `${r.stat} ${r.value} (w${r.rarity}${r.max !== '' ? `, max ${r.max}` : ''})`;
    const al = (app.limit_break || []).map(fmt).join('; '), gl = (entry.limit_break_rows || []).map(fmt).join('; ');
    if (al !== gl) parity.limit.push({ name, app: al, game: gl });
  }
}

// ─── Report ───────────────────────────────────────────────────────────────
const resolved = Object.keys(factual).length;
const lines = [];
const p = s => { lines.push(s); console.log(s); };
p(`# Datamine ↔ App Parity Report (Phase 2)`);
p(``);
p(`Generated by \`tools/gen-factual.mjs\`. Datamine values are ground truth; this report exists so`);
p(`each divergence is signed off BEFORE Phase 3 flips build-data.mjs to the merged pipeline.`);
p(``);
p(`## Coverage`);
p(`- weapons with a WID (factual join): **${resolved}**`);
p(`- …carrying base stats (power/level): **${cov.withStats}**`);
p(`- …crit-capable (critChance/critMul): **${cov.withCrit}**`);
p(`- …with a limit-break table: **${cov.withLB}**`);
p(`- …sealable = true: **${cov.sealableTrue}**`);
p(`- app-only (no datamine stats, e.g. pickups/Chaos): **${cov.appOnly}**`);
if (cov.missingInDatamine.length) {
  p(`- ⚠ bridged WID absent from weapons_all.json: **${cov.missingInDatamine.length}**`);
  for (const m of cov.missingInDatamine) p(`  - ${m}`);
}
p(``);
p(`## rarity discrepancies (app vs datamine): ${parity.rarity.length}`);
p(`The app currently defaults many evolved weapons to rarity 0 (the hand-CSV never carried it);`);
p(`the datamine has the real value. Datamine wins in Phase 3.`);
p(``);
if (parity.rarity.length) {
  p(`| weapon | wid | app | datamine |`);
  p(`|---|---|---:|---:|`);
  for (const r of parity.rarity) p(`| ${r.name} | ${r.wid} | ${r.app} | ${r.datamine} |`);
}

const cell = x => (x == null || x === '') ? '—' : String(x).replace(/\|/g, '\\|');
p(``);
p(`## category discrepancies (app vs game flags): ${parity.category.length}`);
if (parity.category.length) { p(`| weapon | app | game |`); p(`|---|---|---|`); for (const r of parity.category) p(`| ${r.name} | ${r.app} | ${r.game} |`); }
p(``);
p(`## level-up text discrepancies: ${parity.levels.length} lines on ${new Set(parity.levels.map(r => r.name)).size} weapons`);
if (parity.levels.length) { p(`| weapon | lv | app | game |`); p(`|---|---:|---|---|`); for (const r of parity.levels) p(`| ${r.name} | ${r.level} | ${cell(r.app)} | ${cell(r.game)} |`); }
p(``);
p(`## limit-break discrepancies: ${parity.limit.length}`);
if (parity.limit.length) { p(`| weapon | app | game |`); p(`|---|---|---|`); for (const r of parity.limit) p(`| ${r.name} | ${cell(r.app)} | ${cell(r.game)} |`); }

if (doWrite) {
  mkdirSync(dirname(OUT_FACTUAL), { recursive: true });
  writeFileSync(OUT_FACTUAL, JSON.stringify({
    _comment: 'GENERATED by tools/gen-factual.mjs — do not edit by hand. Objective weapon data from the datamine, joined to app names via wid_bridge.json (MIGRATION_PLAN.md Phase 2). Editorial fields are NOT here.',
    _stats: { resolved, ...Object.fromEntries(Object.entries(cov).filter(([k]) => k !== 'missingInDatamine')) },
    map: factual,
  }, null, 2) + '\n');
  writeFileSync(OUT_REPORT, lines.join('\n') + '\n');
  console.log(`\nwrote ${OUT_FACTUAL}`);
  console.log(`wrote ${OUT_REPORT}`);
} else {
  console.log(`\n(dry run — re-run with --write to emit data/generated/weapons.factual.json + parity_report.md)`);
}
