#!/usr/bin/env node
/**
 * datamine-version.mjs — which game build the datamine (and every file generated from it) came from
 * (MIGRATION_PLAN.md § PLAN v2, Increment 0d).
 *
 * Reads the extracted Unity project under VS_DATAMINE_ROOT (default: the workspace, ../):
 *   _vs_extract/_export/ExportedProject/ProjectSettings/ProjectSettings.asset  → bundleVersion (e.g. 1.16.107)
 *   _vs_extract/_export/ExportedProject/Assets/MonoBehaviour/VersionData.asset → _BuildId, _BuildTime
 *
 * Generators stamp their output with `datamine: readDatamineVersion()`; data/generated/datamine_version.json
 * records the build the committed generated files were made from. "Drift" found against the live game is
 * patch skew until the extract is shown to match the live version (DRIFT_REPORT § display-name rule).
 *
 * Usage:
 *   node tools/datamine-version.mjs                  # show datamine build; FAIL if it differs from the recorded stamp
 *                                                    #   or from any generated file's own stamp
 *   node tools/datamine-version.mjs --write          # record the current datamine build as the stamp
 *   node tools/datamine-version.mjs --live 1.17.0    # compare against a given live version instead of the installed game
 * Without --live, the installed Steam copy (app 1794680; VS_STEAM_ROOT overrides the Steam path) is the live
 * version; the check FAILS when the extract is older.
 */

import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(__dirname, '..');
const DM = process.env.VS_DATAMINE_ROOT || join(REPO_ROOT, '..');
const GEN_DIR = join(REPO_ROOT, 'data', 'generated');
const STAMP = join(GEN_DIR, 'datamine_version.json');

export function readDatamineVersion(root = DM) {
  const proj = join(root, '_vs_extract/_export/ExportedProject');
  const field = (file, key) => {
    const m = readFileSync(join(proj, file), 'utf8').match(new RegExp(`^\\s*${key}:\\s*(.+?)\\s*$`, 'm'));
    if (!m) throw new Error(`datamine-version: ${key} not found in ${file}`);
    return m[1];
  };
  // From Unity 6000.3 (VS 1.17) AssetRipper cannot export ProjectSettings.asset; refresh.py then records the
  // version it read from the ripped game's globalgamemanagers in _export/VERSION.txt.
  const settings = join(proj, 'ProjectSettings/ProjectSettings.asset');
  return {
    bundleVersion: existsSync(settings) ? field('ProjectSettings/ProjectSettings.asset', 'bundleVersion')
      : readFileSync(join(proj, '../VERSION.txt'), 'utf8').trim(),
    buildId: field('Assets/MonoBehaviour/VersionData.asset', '_BuildId'),
    buildTime: field('Assets/MonoBehaviour/VersionData.asset', '_BuildTime'),
  };
}

// The installed game's version: bundleVersion is stored as plain text in globalgamemanagers. Steam's own
// buildid is a different counter, so it's reported alongside but never compared.
export function readLiveVersion() {
  const steam = process.env.VS_STEAM_ROOT || 'C:/Program Files (x86)/Steam';
  const libs = [steam];
  try {
    for (const m of readFileSync(join(steam, 'steamapps/libraryfolders.vdf'), 'utf8').matchAll(/"path"\s+"([^"]+)"/g))
      libs.push(m[1].replace(/\\\\/g, '/'));
  } catch { /* no library list: default library only */ }
  for (const lib of new Set(libs)) {
    const acf = join(lib, 'steamapps/appmanifest_1794680.acf');
    if (!existsSync(acf)) continue;
    const ggm = join(lib, 'steamapps/common/Vampire Survivors/VampireSurvivors_Data/globalgamemanagers');
    const m = readFileSync(ggm).toString('latin1').match(/\b1\.\d{1,2}\.\d{1,4}\b/);
    if (!m) throw new Error(`datamine-version: no version string in ${ggm}`);
    return { bundleVersion: m[0], steamBuildId: readFileSync(acf, 'utf8').match(/"buildid"\s+"(\d+)"/)?.[1] };
  }
  return null;
}

const cmpVersion = (a, b) => {
  const pa = a.split('.').map(Number), pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  return 0;
};
const same = (a, b) => a && b && a.bundleVersion === b.bundleVersion && a.buildId === b.buildId;
const show = v => `${v.bundleVersion} (build ${v.buildId}, ${v.buildTime})`;

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cur = readDatamineVersion();
  console.log(`datamine: game ${show(cur)}`);
  if (process.argv.includes('--write')) {
    writeFileSync(STAMP, JSON.stringify(cur, null, 2) + '\n');
    console.log(`recorded → ${STAMP}`);
    process.exit(0);
  }
  let fail = 0;
  const rec = existsSync(STAMP) ? JSON.parse(readFileSync(STAMP, 'utf8')) : null;
  if (!rec) { console.error('  ✗ no recorded stamp — run with --write'); fail++; }
  else if (!same(rec, cur)) { console.error(`  ✗ generated data was made from ${show(rec)} — regenerate (datamine changed)`); fail++; }
  for (const f of readdirSync(GEN_DIR).filter(f => f.endsWith('.json') && f !== 'datamine_version.json')) {
    const stamp = JSON.parse(readFileSync(join(GEN_DIR, f), 'utf8')).datamine;
    if (!stamp) console.log(`  · ${f}: not stamped yet (stamped when its increment regenerates it)`);
    else if (!same(stamp, cur)) { console.error(`  ✗ ${f}: made from ${show(stamp)}`); fail++; }
  }
  const li = process.argv.indexOf('--live');
  const inst = li > 0 ? null : readLiveVersion();
  const live = li > 0 ? process.argv[li + 1] : inst?.bundleVersion;
  if (!live) console.log('  · game not installed and no --live given: patch skew unchecked');
  else {
    const from = inst ? `installed game (Steam build ${inst.steamBuildId})` : 'given';
    if (cmpVersion(cur.bundleVersion, live) < 0) { console.error(`  ✗ extract ${cur.bundleVersion} is older than live ${live} (${from}): re-extract before calling drift a bug`); fail++; }
    else console.log(`  ✓ extract is current with live ${live} (${from})`);
  }
  process.exit(fail ? 1 : 0);
}
