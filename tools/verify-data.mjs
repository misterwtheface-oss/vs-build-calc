#!/usr/bin/env node
/**
 * verify-data.mjs — the golden-diff oracle for the data pipeline.
 *
 * Rebuilds data.js into a temp file (via build-data.mjs with VS_DATA_OUT set, so the committed
 * data/data.js is NEVER touched) and compares the result to the committed data/data.js.
 *
 * This is the regression safety net for the CSV→datamine migration (see MIGRATION_PLAN.md):
 * every migration step must keep the emitted VS_DATA byte-identical (or produce only a reviewed,
 * intended delta). If ANY byte of data.js would change — including an editorial field like a trait
 * association or clarification blurb — this fails loudly BEFORE anything ships.
 *
 * Usage:
 *   node tools/verify-data.mjs            # PASS iff a fresh build == committed data/data.js
 *   node tools/verify-data.mjs --summary  # on mismatch, also print a per-entity JSON deep-diff
 *
 * Exit code: 0 = identical, 1 = differs (or build failed). Safe to use as a pre-push gate.
 */

import { readFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { checkManifest } from './field-manifest.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(__dirname, '..');
const COMMITTED = join(REPO_ROOT, 'data', 'data.js');
const BUILD     = join(__dirname, 'build-data.mjs');
const wantSummary = process.argv.includes('--summary');

function loadVsData(file) {
  const src = readFileSync(file, 'utf8');
  const sandbox = { window: {} };
  // data.js is a single `window.VS_DATA = {…};` assignment — eval in a tiny sandbox.
  new Function('window', src)(sandbox.window);
  return sandbox.window.VS_DATA;
}

if (!existsSync(COMMITTED)) {
  console.error(`verify-data: committed ${COMMITTED} not found — nothing to compare against.`);
  process.exit(1);
}

// Rebuild into a throwaway temp file.
const tmp = mkdtempSync(join(tmpdir(), 'vsbc-verify-'));
const freshFile = join(tmp, 'data.fresh.js');
try {
  try {
    execFileSync('node', [BUILD, '--strict'], { env: { ...process.env, VS_DATA_OUT: freshFile }, stdio: 'pipe' });
  } catch (err) {
    console.error('verify-data: build-data.mjs FAILED to run:\n' + (err.stderr?.toString() || err.message));
    process.exit(1);
  }

  const fresh     = readFileSync(freshFile, 'utf8');
  const committed = readFileSync(COMMITTED, 'utf8');

  // Every emitted field must have a declared source/target (data/overlays/field_manifest.json).
  const { unmapped } = checkManifest(loadVsData(freshFile));
  if (unmapped.length) {
    console.error(`verify-data: FAIL — ${unmapped.length} field(s) missing from field_manifest.json ` +
      `(run tools/field-manifest.mjs):\n  ${unmapped.slice(0, 20).join('\n  ')}`);
    process.exit(1);
  }

  if (fresh === committed) {
    console.log('verify-data: PASS — fresh build is byte-identical to committed data/data.js; every field in the manifest.');
    process.exit(0);
  }

  console.error('verify-data: FAIL — fresh build DIFFERS from committed data/data.js.');
  console.error(`  fresh:     ${fresh.length} bytes`);
  console.error(`  committed: ${committed.length} bytes`);

  if (wantSummary) {
    const a = loadVsData(freshFile);
    const b = loadVsData(COMMITTED);
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])];
    console.error('\n  per-entity diff (fresh vs committed):');
    for (const k of keys) {
      const av = a[k], bv = b[k];
      const sa = JSON.stringify(av), sb = JSON.stringify(bv);
      if (sa === sb) continue;
      const la = Array.isArray(av) ? av.length : '?';
      const lb = Array.isArray(bv) ? bv.length : '?';
      console.error(`   • ${k}: fresh[${la}] vs committed[${lb}] — content differs`);
      // Surface the first few changed member names for arrays of {name}.
      if (Array.isArray(av) && Array.isArray(bv)) {
        const byName = arr => new Map(arr.map(x => [x?.name ?? x?.evo_path ?? JSON.stringify(x), x]));
        const ma = byName(av), mb = byName(bv);
        let shown = 0;
        for (const [name, xa] of ma) {
          const xb = mb.get(name);
          if (JSON.stringify(xa) !== JSON.stringify(xb)) {
            console.error(`       - "${name}"${xb === undefined ? ' (only in fresh)' : ' changed'}`);
            if (++shown >= 8) { console.error('       … (more)'); break; }
          }
        }
        for (const [name] of mb) if (!ma.has(name)) { console.error(`       - "${name}" (only in committed)`); if (++shown >= 12) break; }
      }
    }
  } else {
    console.error('\n  Re-run with --summary for a per-entity breakdown.');
  }
  process.exit(1);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
