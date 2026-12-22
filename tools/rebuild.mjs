#!/usr/bin/env node
/**
 * rebuild.mjs — one command that rebuilds the app's game-backed data from the datamine
 * (MIGRATION_PLAN.md § PLAN v2, increment 8 "one refresh command"; grows as increments land).
 *
 * Steps, in order; each prints its own report and the run ends with a summary in REBUILD_REPORT.md
 * (local-only, gitignored):
 *   1. freshness  — extract vs the installed game (datamine-version.mjs) and the decompile's
 *                   GameAssembly.dll vs the installed one. A stale source stops the run unless
 *                   --allow-stale: drift found against an old extract is patch skew, not a bug.
 *   2. generate   — gen-bridge → validate-loc-names → gen-factual → gen-char-factual → icon manifest (dry-run report;
 *                   --write regenerates data/generated/* and records the datamine stamp).
 *   3. diff       — verify-data --summary: strict build into a temp file, diffed against the committed
 *                   data/data.js. Never writes data.js; shipping a delta stays a signed-off step
 *                   (node tools/build-data.mjs --strict, then local preview, then push).
 *   4. burn-down  — field manifest: how many VS_DATA fields still come from the hand CSVs.
 *
 * The heavy re-sources run in Task Scheduler, never from here (G-remote-heavy):
 *   re-extract  : tools/sys/task.ps1 -Name VS-reextract -Exe _vs_extract/refresh_job.cmd -Arguments all
 *   re-anchor   : _vs_decompile/refresh_decomp.py --old <decompiled version>   (log refresh_decomp.log)
 *
 * Usage: node tools/rebuild.mjs [--write] [--allow-stale]
 * Exit: 0 = sources fresh, generators ok, data.js unchanged; 1 = anything else (see the report).
 */

import { readFileSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(__dirname, '..');
const DM = process.env.VS_DATAMINE_ROOT || join(REPO_ROOT, '..');
const STEAM_GAME = join(process.env.VS_STEAM_ROOT || 'C:/Program Files (x86)/Steam', 'steamapps/common/Vampire Survivors');
const REPORT = join(REPO_ROOT, 'REBUILD_REPORT.md');
const doWrite = process.argv.includes('--write');
const allowStale = process.argv.includes('--allow-stale');

const rows = [];
const node = (script, ...args) => {
  const r = spawnSync(process.execPath, [join(__dirname, script), ...args], { cwd: REPO_ROOT, encoding: 'utf8' });
  const out = (r.stdout || '') + (r.stderr || '');
  process.stdout.write(`\n== ${script} ${args.join(' ')}\n${out}`);
  return { ok: r.status === 0, out };
};
const step = (name, ok, note) => { rows.push({ name, ok, note }); return ok; };
const lastLine = s => s.trim().split('\n').filter(Boolean).pop() || '';

// 1. freshness
const ver = node('datamine-version.mjs');
const extractStale = /older than live/.test(ver.out);
step('extract matches installed game', !extractStale, ver.out.split('\n').find(l => /live/.test(l))?.trim() || lastLine(ver.out));

const md5 = p => createHash('md5').update(readFileSync(p)).digest('hex');
const dllOurs = join(DM, '_vs_decompile/GameAssembly.dll'), dllGame = join(STEAM_GAME, 'GameAssembly.dll');
let decompStale = false, decompNote = 'game not installed: unchecked';
if (existsSync(dllGame) && existsSync(dllOurs)) {
  decompStale = statSync(dllOurs).size !== statSync(dllGame).size || md5(dllOurs) !== md5(dllGame);
  decompNote = decompStale ? 'GameAssembly.dll differs from the installed game: schedule refresh_decomp.py (L3 citations are stale)'
                           : 'GameAssembly.dll = installed game';
}
step('decompile matches installed game', !decompStale, decompNote);

const stale = extractStale || decompStale;
if (stale && !allowStale) {
  step('generate / diff', false, 'skipped: sources stale (re-extract / re-anchor first, or --allow-stale for a skew preview)');
} else {
  // 2. generate (each generator reports; --write emits its file)
  const w = doWrite ? ['--write'] : [];
  let genOk = true;
  for (const g of ['gen-bridge.mjs', 'validate-loc-names.mjs', 'gen-factual.mjs', 'gen-char-factual.mjs']) {
    const r = node(g, ...w);
    genOk = step(g, r.ok, lastLine(r.out)) && genOk;
  }
  { const r = node('icons-from-game.mjs', '--manifest', ...w); genOk = step('icon manifest', r.ok, lastLine(r.out)) && genOk; }
  if (doWrite && genOk && !stale) { const r = node('datamine-version.mjs', '--write'); step('datamine stamp recorded', r.ok, lastLine(r.out)); }
  // 3. diff against the shipped data.js
  const v = node('verify-data.mjs', '--summary');
  step('data.js unchanged by a strict rebuild', v.ok, v.ok ? 'identical' : 'differs: deltas above need sign-off before build-data --strict');
}

// 4. burn-down
const fields = JSON.parse(readFileSync(join(REPO_ROOT, 'data/overlays/field_manifest.json'), 'utf8')).fields;
const by = {};
for (const f of fields) by[`${f.now} → ${f.target}`] = (by[`${f.now} → ${f.target}`] || 0) + 1;
const hand = fields.filter(f => f.now === 'csv').length;
step('fields still from hand CSVs (info)', true,`${hand} of ${fields.length} (${Object.entries(by).map(([k, n]) => `${k}: ${n}`).join(', ')})`);

const ok = rows.every(r => r.ok);
const md = [`# Rebuild report — ${new Date().toISOString().slice(0, 16).replace('T', ' ')}${doWrite ? ' (--write)' : ''}`, '',
  '| Step | | Note |', '|---|---|---|',
  ...rows.map(r => `| ${r.name} | ${r.ok ? 'ok' : '✗'} | ${String(r.note).replace(/\|/g, '/')} |`), ''].join('\n');
writeFileSync(REPORT, md);
console.log(`\n${md}\nreport → ${REPORT}`);
process.exit(ok ? 0 : 1);
