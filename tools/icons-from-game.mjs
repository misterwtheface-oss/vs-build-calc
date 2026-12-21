#!/usr/bin/env node
/**
 * icons-from-game.mjs — weapon icons cut from the game's own sprite sheets (Increment 1, field weapons[].icon).
 *
 * For each WID: WEAPON_DATA[wid][0] texture + frameName → <ExportedProject>/Assets/Resources/spritesheets/<texture>.png
 * (else the one match under BundledAssets/) → cut by the sheet's importer rect (tools/datamine/unity_sprites.py
 * --sheet, native size, no upscale; the app draws icons pixelated) → assets/icons/weapons/<name>.png, name =
 * weapons_all real_name lowercased, spaces → '_' (the CSV icon convention). Each cut is recorded in
 * data/generated/icon_provenance.json {name: {wid, texture, frame, rect, datamine}} (A-provenance-guards).
 * A WID with no record, texture or frame fails the run; nothing is guessed.
 *
 *   node tools/icons-from-game.mjs <WID> [...]
 */

import { readFileSync, writeFileSync, existsSync, readdirSync, copyFileSync, mkdtempSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DATAMINE_ROOT = process.env.VS_DATAMINE_ROOT || join(REPO_ROOT, '..');
const ASSETS = join(DATAMINE_ROOT, '_vs_extract/_export/ExportedProject/Assets');
const CUTTER = join(DATAMINE_ROOT, 'tools/datamine/unity_sprites.py');
const PROV_FILE = join(REPO_ROOT, 'data/generated/icon_provenance.json');

const wids = process.argv.slice(2);
if (!wids.length) { console.error('usage: node tools/icons-from-game.mjs <WID> [...]'); process.exit(2); }

const weaponData = JSON.parse(readFileSync(join(DATAMINE_ROOT, '_vs_extract/OUTPUT/base/WEAPON_DATA.json'), 'utf8'));
const weaponsAll = JSON.parse(readFileSync(join(DATAMINE_ROOT, '_vs_extract/OUTPUT/weapons_all.json'), 'utf8'));
const datamine = readFileSync(join(DATAMINE_ROOT, '_vs_extract/_export/VERSION.txt'), 'utf8').trim();
const prov = existsSync(PROV_FILE) ? JSON.parse(readFileSync(PROV_FILE, 'utf8')) : {};

function findSheet(texture) {
  const base = join(ASSETS, 'Resources/spritesheets', texture + '.png');
  if (existsSync(base)) return base;
  const hits = readdirSync(join(ASSETS, 'BundledAssets'), { recursive: true })
    .filter(p => p.replace(/\\/g, '/').split('/').pop() === texture + '.png');
  if (hits.length !== 1) throw new Error(`sheet ${texture}.png: ${hits.length} matches`);
  return join(ASSETS, 'BundledAssets', hits[0]);
}

const tmp = mkdtempSync(join(tmpdir(), 'vs-icons-'));
for (const wid of wids) {
  const rec = weaponData[wid]?.[0];
  const all = [weaponsAll[wid]].flat()[0];
  if (!rec?.texture || !rec?.frameName || !all?.real_name) throw new Error(`${wid}: no texture/frameName/real_name in the datamine`);
  const frame = rec.frameName.replace(/\.png$/, '');
  execFileSync('python', [CUTTER, '--sheet', findSheet(rec.texture), tmp, frame], { stdio: 'pipe' });
  const cut = JSON.parse(readFileSync(join(tmp, '_sprites.json'), 'utf8'))[frame];
  const name = all.real_name;
  const file = `assets/icons/weapons/${name.toLowerCase().replace(/ /g, '_')}.png`;
  copyFileSync(join(tmp, cut.file), join(REPO_ROOT, file));
  prov[name] = { wid, texture: rec.texture, frame: rec.frameName, rect: cut.rect, datamine };
  console.log(`${wid} -> ${file} (${rec.texture}/${rec.frameName} ${cut.rect.slice(2).join('x')})`);
}
writeFileSync(PROV_FILE, JSON.stringify(Object.fromEntries(Object.entries(prov).sort()), null, 1) + '\n');
