#!/usr/bin/env node
/**
 * icons-from-game.mjs — app weapon/passive icons from the game's own sprite sheets (MIGRATION_PLAN NEXT 1b).
 *
 * Tile = the item's icon sprite (record texture + frameName on Resources/spritesheets/<texture>.png, else the one
 * match under BundledAssets/) on its Collection frame from UI.png, in the game's Collection geometry (L3/L2,
 * _vs_decompile/code/PROCEDURAL_MAP.md § Collection tile frame): CollectionItem.prefab Frame = 84x84 units, centred;
 * SetIconSizes sets the icon to native px x 2 x UIHelper.JS_MAGIC_SCALE_NUMBER (1.6) = 3.2 units/px, centred.
 * Rendered at PX_PER_UNIT 2.5: frame 210 px (nearest), icon pixels exactly 8x8, centring exact (210 - 8n is even).
 * The app draws images pixelated at many sizes. Frame choice:
 *   WeaponData (weapons + passives)  CollectionItemUI.SetData: collectionFrame, else "frameB"
 *   ItemData   (pickups, relics)     CollectionItemUI.SetItem: isRelic ? "frameF" : "frameC", collectionFrame overrides
 * Arcana: the app shows the card, not the Collection tile (SetArcana draws a tps_props numeral on frameG/frameH,
 * PROCEDURAL_MAP § Collection tile frame), so an arcana tile is the bare ArcanaData texture + frameName card
 * (randomazzo, 56x80) at CARD_SCALE, matched by name (game "<numeral> - <name>", app "<name> (<numeral>)").
 *
 *   node tools/icons-from-game.mjs --manifest [--write] every app weapon, passive, arcana -> data/generated/icon_manifest.json
 *                                                       (report only without --write; unresolved listed, nothing
 *                                                       guessed; run by tools/rebuild.mjs)
 *   node tools/icons-from-game.mjs --render [<dir>]     compose every manifest tile into <dir> (default .review/tiles)
 *   node tools/icons-from-game.mjs --apply [<dir>]      copy every rendered tile from <dir> onto its app icon path
 *
 * Composition runs in tools/datamine/sprite_tiles.py (kit); sheet rects in tools/datamine/unity_sprites.py.
 */

import { readFileSync, writeFileSync, existsSync, readdirSync, copyFileSync, mkdtempSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DATAMINE_ROOT = process.env.VS_DATAMINE_ROOT || join(REPO_ROOT, '..');
const ASSETS = join(DATAMINE_ROOT, '_vs_extract/_export/ExportedProject/Assets');
const TILER = join(DATAMINE_ROOT, 'tools/datamine/sprite_tiles.py');
const MANIFEST = join(REPO_ROOT, 'data/generated/icon_manifest.json');
const UI_SHEET = 'UI';
const FRAME_UNITS = 84, ICON_UNITS_PER_PX = 2 * 1.6, PX_PER_UNIT = 2.5;   // prefab, SetIconSizes, our output
const FRAME_PX = FRAME_UNITS * PX_PER_UNIT, ICON_SCALE = Math.round(ICON_UNITS_PER_PX * PX_PER_UNIT);   // 210, 8
const CARD_SCALE = 4;   // arcana card 56x80 -> 224x320, the size of most existing card files

const args = process.argv.slice(2);
if (!args.length) { console.error('usage: node tools/icons-from-game.mjs --manifest [--write] | --render [dir] | --apply [dir]'); process.exit(2); }

const readJson = p => JSON.parse(readFileSync(p, 'utf8'));
// ARCANA_DATA.txt is the game's lenient JSON: // comment lines and trailing commas
const readLenient = p => JSON.parse(readFileSync(p, 'utf8').replace(/^\s*\/\/.*$/gm, '').replace(/,(\s*[\]}])/g, '$1'));
const weaponsAll = readJson(join(DATAMINE_ROOT, '_vs_extract/OUTPUT/weapons_all.json'));
const datamine = readFileSync(join(DATAMINE_ROOT, '_vs_extract/_export/VERSION.txt'), 'utf8').trim();
const stripPng = s => s.replace(/\.png$/, '');
const rel = p => p.replace(/\\/g, '/');

function findSheet(texture) {
  const base = join(ASSETS, 'Resources/spritesheets', texture + '.png');
  if (existsSync(base)) return base;
  const hits = readdirSync(join(ASSETS, 'BundledAssets'), { recursive: true })
    .filter(p => p.replace(/\\/g, '/').split('/').pop() === texture + '.png');
  if (hits.length !== 1) throw new Error(`sheet ${texture}.png: ${hits.length} matches`);
  return join(ASSETS, 'BundledAssets', hits[0]);
}

function appData() {
  const w = {};
  new Function('window', readFileSync(join(REPO_ROOT, 'data/data.js'), 'utf8'))(w);
  return w.VS_DATA;
}

// WeaponData record (level 1 of weapons_all) -> tile spec; ItemData record -> tile spec. Frame rule cited above.
const weaponTile = r => ({ texture: r.texture, sprite: stripPng(r.frameName),
  frame: r.collectionFrame ? stripPng(r.collectionFrame) : 'frameB',
  frame_from: r.collectionFrame ? 'collectionFrame' : 'default (SetData)' });
const itemTile = r => ({ texture: r.texture, sprite: stripPng(r.frameName),
  frame: r.collectionFrame ? stripPng(r.collectionFrame) : (r.isRelic ? 'frameF' : 'frameC'),
  frame_from: r.collectionFrame ? 'collectionFrame' : `default (SetItem, ${r.isRelic ? 'relic' : 'item'})` });

function buildManifest() {
  const D = appData();
  const bridge = readJson(join(REPO_ROOT, 'data/generated/wid_bridge.json')).map;
  const aliases = readJson(join(REPO_ROOT, 'data/overlays/name_aliases.json')).aliases ?? {};
  const base = join(DATAMINE_ROOT, '_vs_extract/OUTPUT/base');
  const items = Object.assign({}, ...['ITEM_DATA.json', ...readdirSync(base).filter(f => /^itemData_.*\.json$/.test(f))]
    .map(f => readJson(join(base, f))));
  const byRealName = {};
  for (const [wid, v] of Object.entries(weaponsAll)) (byRealName[v.real_name] ??= []).push(wid);
  const itemByName = {};
  for (const [iid, v] of Object.entries(items)) (itemByName[v.name] ??= []).push(iid);

  const out = {}, unresolved = [];
  const add = (kind, entry, resolve) => {
    const file = entry.icon.split('?')[0];
    const r = resolve();
    if (r.error) { unresolved.push({ kind, name: entry.name, why: r.error }); return; }
    if (!r.texture || !r.sprite) { unresolved.push({ kind, name: entry.name, why: `${r.id}: no texture/frameName` }); return; }
    out[`${kind}:${entry.name}`] = { kind, name: entry.name, file, ...r };
  };
  const fromWid = wid => ({ id: wid, source: 'WeaponData', ...weaponTile(weaponsAll[wid].levels[0]) });
  const fromItemName = name => {
    const hit = itemByName[name] ?? [];
    if (hit.length !== 1) return { error: `no WeaponData; ItemData name match ${hit.length}` };
    return { id: hit[0], source: 'ItemData', ...itemTile(items[hit[0]]) };
  };
  for (const w of D.weapons) add('weapon', w, () => {
    const wid = bridge[w.name]?.wid;
    return wid && weaponsAll[wid] ? fromWid(wid) : fromItemName(w.name);
  });
  for (const p of D.passives) add('passive', p, () => {
    const hit = aliases[p.name] ? [aliases[p.name]] : byRealName[p.name] ?? [];
    return hit.length === 1 ? fromWid(hit[0]) : { error: `real_name match ${hit.length}` };
  });
  const arcana = readLenient(join(base, 'ARCANA_DATA.txt'));
  const arcanaKey = s => s.replace(/^[IVXL]+ - /, '').replace(/ \([0IVXL]+\)$/, '').toLowerCase();
  const arcanaByName = {};
  for (const [id, v] of Object.entries(arcana)) (arcanaByName[arcanaKey(v.name)] ??= []).push(id);
  for (const a of D.arcana) add('arcana', a, () => {
    const hit = arcanaByName[arcanaKey(a.name)] ?? [];
    if (hit.length !== 1) return { error: `ArcanaData name match ${hit.length}` };
    const r = arcana[hit[0]];
    return { id: hit[0], source: 'ArcanaData', texture: r.texture, sprite: stripPng(r.frameName),
      frame: null, frame_from: 'card (no frame)', scale: CARD_SCALE };
  });
  const doc = { _comment: 'GENERATED by tools/icons-from-game.mjs --manifest — do not edit. App icon -> game sprite + '
    + 'Collection frame (L3 CollectionItemUI.SetData/SetItem). Render: --render.', datamine,
    _unresolved: unresolved, tiles: out };
  const write = args.includes('--write');
  if (write) writeFileSync(MANIFEST, JSON.stringify(doc, null, 1) + '\n');
  const frames = {};
  for (const t of Object.values(out)) frames[t.frame ?? 'none'] = (frames[t.frame ?? 'none'] ?? 0) + 1;
  for (const u of unresolved) console.log(`  unresolved ${u.kind} ${u.name}: ${u.why}`);
  console.log('frames:', JSON.stringify(frames));
  console.log(`icon manifest: ${Object.keys(out).length} tiles, ${unresolved.length} unresolved`
    + (write ? ` -> ${rel(MANIFEST)}` : ' (dry run)'));
}

function render(dir) {
  const doc = readJson(MANIFEST);
  const ui = findSheet(UI_SHEET);
  const tmp = mkdtempSync(join(tmpdir(), 'vs-tiles-'));
  const run = jobs => {
    const jobFile = join(tmp, 'jobs.json');
    writeFileSync(jobFile, JSON.stringify(jobs));
    return execFileSync('python', [TILER, jobFile], { encoding: 'utf8', maxBuffer: 64 << 20 })
      .trim().split('\n').map(l => JSON.parse(l));
  };
  const tiles = Object.values(doc.tiles);
  const base = t => ({ icon: { sheet: findSheet(t.texture), sprite: t.sprite },
    frame: t.frame ? { sheet: ui, sprite: t.frame } : null });
  const size = t => t.frame ? { frame_size: FRAME_PX, icon_scale: ICON_SCALE } : { icon_scale: t.scale ?? 1 };
  // review only: a native-size pass scored against the current file separates new art from the geometry change
  const cmp = run(tiles.map((t, i) => ({ ...base(t), out: join(tmp, `${i}.png`),
    compare: existsSync(join(REPO_ROOT, t.file)) ? join(REPO_ROOT, t.file) : undefined })));
  tiles.forEach((t, i) => { t.diff = cmp[i].diff; });
  const res = run(tiles.map(t => ({ ...base(t), out: join(dir, t.file), ...size(t) })));
  console.log(`rendered ${res.length} tiles -> ${rel(dir)}`);
  reviewPage(dir, doc);
}

// Phone review page (feedback_visual_review_rounds): current app icon vs game tile, grouped by what changes
// (diff from sprite_tiles compare), then by frame; identical tiles start folded. Images are inlined (data URIs) so
// the one file opens anywhere, e.g. sent to the phone.
function reviewPage(dir, doc) {
  const uri = p => existsSync(p) ? `data:image/png;base64,${readFileSync(p).toString('base64')}` : '';
  const esc = s => String(s).replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`);
  const STATUS = [['art', 'Picture changes (game art differs from the current file)'],
    ['size', 'Old file had a different size or crop'], ['same', 'Same picture (only the game geometry changes)']];
  const status = t => t.diff === 0 ? 'same' : t.diff == null ? 'size' : 'art';
  const card = t => `<figure><div class="pair"><img src="${uri(join(REPO_ROOT, t.file))}" alt=""><img src="${uri(join(dir, t.file))}" alt=""></div>`
    + `<figcaption>${esc(t.name)}<small>${esc(t.frame ?? t.kind)} · ${esc(t.frame_from)}</small></figcaption></figure>`;
  const section = ([key, label]) => {
    const list = Object.values(doc.tiles).filter(t => status(t) === key)
      .sort((a, b) => a.kind.localeCompare(b.kind) || (a.frame ?? '').localeCompare(b.frame ?? '') || a.name.localeCompare(b.name));
    return `<details${key === 'same' ? '' : ' open'}><summary>${label} <span>${list.length}</span></summary>`
      + `<div class="g">${list.map(card).join('')}</div></details>`;
  };
  const unres = doc._unresolved.map(u => `<li>${esc(u.name)} <small>(${esc(u.kind)}: ${esc(u.why)})</small></li>`).join('');
  writeFileSync(join(dir, 'index.html'), `<!doctype html><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>Icon tiles: current vs game</title>
<style>
body{margin:0;padding:12px;background:#3a1414;color:#f3e6c4;font:14px/1.35 system-ui,sans-serif}
h1{font-size:17px;margin:0 0 4px}p{margin:0 0 10px;color:#d9c79a}
details{border:1px solid #b8943c;border-radius:6px;margin:0 0 10px;background:#2a0e0e}
summary{padding:8px 10px;font-weight:600;cursor:pointer}summary span{color:#d9c79a;font-weight:400}
.g{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:8px;padding:0 8px 8px}
figure{margin:0;padding:6px;background:#1c0909;border-radius:4px}
.pair{display:flex;gap:8px;align-items:center;justify-content:center}
.pair img{width:48px;height:48px;object-fit:contain;image-rendering:pixelated}
figcaption{font-size:12px;text-align:center;margin-top:4px}small{display:block;color:#a99772;font-size:10px}
</style>
<h1>Icon tiles: current (left) vs game tile (right)</h1>
<p>Datamine ${esc(doc.datamine)} · ${Object.keys(doc.tiles).length} tiles. Frame, icon size and position follow the game's Collection screen (icon pixel = 0.91 frame pixel).</p>
${STATUS.map(section).join('\n')}
<details><summary>Not matched to game data <span>${doc._unresolved.length}</span></summary><ul>${unres}</ul></details>
`);
  console.log(`review page -> ${rel(join(dir, 'index.html'))}`);
}

function apply(dir) {
  const doc = readJson(MANIFEST);
  let n = 0;
  for (const t of Object.values(doc.tiles)) {
    const src = join(dir, t.file);
    if (!existsSync(src)) throw new Error(`${t.name}: no rendered tile at ${rel(src)} (run --render first)`);
    copyFileSync(src, join(REPO_ROOT, t.file));
    n++;
  }
  console.log(`applied ${n} tiles from ${rel(dir)}`);
}

if (args[0] === '--manifest') buildManifest();
else if (args[0] === '--render') render(join(REPO_ROOT, args[1] ?? '.review/tiles'));
else if (args[0] === '--apply') apply(join(REPO_ROOT, args[1] ?? '.review/tiles'));
else { console.error(`unknown mode ${args[0]}`); process.exit(2); }
