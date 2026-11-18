#!/usr/bin/env node
/**
 * field-manifest.mjs — the migration burn-down (MIGRATION_PLAN.md § PLAN v2, Increment 0b).
 *
 * Enumerates every leaf field path in VS_DATA (data/data.js) and matches it against
 * data/overlays/field_manifest.json (first matching pattern wins; '*' = one key). Every field must be
 * covered, so a new field can't enter the app without a declared source and target.
 *
 * Usage:
 *   node tools/field-manifest.mjs           # coverage check + burn-down by increment
 *   node tools/field-manifest.mjs --list    # every field with its source / target
 *
 * Exit code: 0 = every field mapped, 1 = unmapped fields. verify-data.mjs runs the same check.
 */

import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(__dirname, '..');
const MANIFEST = join(REPO_ROOT, 'data', 'overlays', 'field_manifest.json');

export function loadVsData(file) {
  const sandbox = { window: {} };
  new Function('window', readFileSync(file, 'utf8'))(sandbox.window);
  return sandbox.window.VS_DATA;
}

function leafPaths(D) {
  const out = new Set();
  const walk = (v, p) => {
    if (Array.isArray(v)) { for (const x of v) walk(x, p + '[]'); return; }
    if (v && typeof v === 'object') { for (const k of Object.keys(v)) walk(v[k], `${p}.${k}`); return; }
    out.add(p);
  };
  for (const [k, v] of Object.entries(D)) walk(v, k);
  return [...out].sort();
}

const toRegex = pat => new RegExp('^' + pat.split('*').map(s => s.replace(/[.[\]]/g, '\\$&')).join('[^.\\[]+') + '$');

export function checkManifest(D) {
  const { fields } = JSON.parse(readFileSync(MANIFEST, 'utf8'));
  const rules = fields.map(f => ({ ...f, re: toRegex(f.path), hits: 0 }));
  const rows = [], unmapped = [];
  for (const p of leafPaths(D)) {
    const r = rules.find(r => r.re.test(p));
    if (!r) { unmapped.push(p); continue; }
    r.hits++;
    rows.push({ field: p, now: r.now, target: r.target, inc: r.inc, source: r.source });
  }
  return { rows, unmapped, stale: rules.filter(r => !r.hits).map(r => r.path) };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { rows, unmapped, stale } = checkManifest(loadVsData(join(REPO_ROOT, 'data', 'data.js')));
  if (process.argv.includes('--list')) {
    for (const r of rows) console.log(`${String(r.inc).padStart(2)}  ${r.now.padEnd(9)} -> ${r.target.padEnd(7)}  ${r.field}  (${r.source})`);
  }
  const byInc = {};
  for (const r of rows) {
    const b = (byInc[r.inc] ??= { fields: 0, done: 0, targets: {} });
    b.fields++;
    if (r.now === 'generated') b.done++;
    b.targets[r.target] = (b.targets[r.target] || 0) + 1;
  }
  console.log(`field-manifest: ${rows.length} fields mapped; ${rows.filter(r => r.now === 'generated').length} generated, ` +
    `${rows.filter(r => r.now === 'hybrid').length} hybrid, ${rows.filter(r => r.now === 'csv').length} hand-authored (csv).`);
  for (const inc of Object.keys(byInc).sort((a, b) => a - b)) {
    const b = byInc[inc];
    console.log(`  increment ${inc}: ${b.fields} fields, ${b.done} done  (target ${Object.entries(b.targets).map(([t, n]) => `${t} ${n}`).join(', ')})`);
  }
  if (stale.length) console.log(`  patterns matching nothing (remove or fix): ${stale.join(', ')}`);
  if (unmapped.length) {
    console.error(`field-manifest: FAIL — ${unmapped.length} field(s) with no manifest entry:\n  ${unmapped.join('\n  ')}`);
    process.exit(1);
  }
}
