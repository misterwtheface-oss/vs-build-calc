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
 * Characters: the app's sprite_static + sprite_gif = the game's walk animation (L3 CharacterController.SetupAnimation,
 * PROCEDURAL_MAP § Character walk animation): frames = skin spriteName with "01.png" -> 01..walkingFrames on its
 * textureName sheet, fps = walkFrameRate ?? 8, looping; drawn on their pivots at CHAR_SCALE. The still is frame 01 on
 * the same canvas. App name -> CharacterData id via the game's character names (I2 characterLang prefix + charName +
 * surname, "(Variant)" stripped), name_aliases.json "character_aliases" where the names differ; the skin is the one
 * named by the app's "(Prefix)"/suffix (I2 skinLang) or, failing that, the one whose startingWeapon is the app
 * character's starting weapon.
 * Character select card (app `icon`) = CharacterItemUI.prefab (L2) + CharacterItemUI.Refresh/SetIconSizes (L3,
 * PROCEDURAL_MAP § Character select card), in prefab units (card 200x200, origin bottom-left) at CARD_PX_PER_UNIT:
 * Background UI/frame1_c2 9-sliced (border 6 px, pixelsPerUnitMultiplier 0.6 -> 1 frame px = 5/3 units); Shadow =
 * weapon sprite tinted black, box (129.7, 11.3) 50x50; WeaponIcon box (123.7, 17.3) 50x50; CharacterIcon box
 * (10, 8.5) 110x110; each icon sized sprite px x _iconUIScale (2 x 1.6 = 3.2 units/px) and centred in its box;
 * Name = GetCharFirstName in Courier_HintedSmooth (TMP: size 19 auto-sized down to 14, faceInfo scale 1.5, ascent
 * 70.76/85, line 96.29/85, face dilate 0.3), rect top-stretch inset 13.52 units each side, 5 units below the top,
 * 52.8 high, left/top aligned, word-wrapped.
 * Weapon full art (app `sprite`) = the game sprite the app file shows, bare (rule at WEAPON_ART). Stats = PowerUpData
 * icon on the power-up frame (PROCEDURAL_MAP § Power-up tile). Empty slots / UI marks: UI_MARKS.
 *
 *   node tools/icons-from-game.mjs --manifest [--write] every app weapon, passive, arcana -> data/generated/icon_manifest.json
 *                                                       (report only without --write; unresolved listed, nothing
 *                                                       guessed; run by tools/rebuild.mjs)
 *   node tools/icons-from-game.mjs --render [<dir>]     compose every manifest tile into <dir> (default .review/tiles)
 *   node tools/icons-from-game.mjs --apply [<dir>]      copy every rendered tile from <dir> onto its app icon path
 *   node tools/icons-from-game.mjs --unrouted           app images (data.js + index.html refs) the manifest does not make
 *
 * Composition runs in tools/datamine/sprite_tiles.py (kit); sheet rects in tools/datamine/unity_sprites.py.
 */

import { readFileSync, writeFileSync, existsSync, readdirSync, copyFileSync, mkdtempSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { locTerms } from './loc-terms.mjs';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DATAMINE_ROOT = process.env.VS_DATAMINE_ROOT || join(REPO_ROOT, '..');
const ASSETS = join(DATAMINE_ROOT, '_vs_extract/_export/ExportedProject/Assets');
const TILER = join(DATAMINE_ROOT, 'tools/datamine/sprite_tiles.py');
const MANIFEST = join(REPO_ROOT, 'data/generated/icon_manifest.json');
const UI_SHEET = 'UI';
const FRAME_UNITS = 84, ICON_UNITS_PER_PX = 2 * 1.6, PX_PER_UNIT = 2.5;   // prefab, SetIconSizes, our output
const FRAME_PX = FRAME_UNITS * PX_PER_UNIT, ICON_SCALE = Math.round(ICON_UNITS_PER_PX * PX_PER_UNIT);   // 210, 8
const CARD_SCALE = 4;   // arcana card 56x80 -> 224x320, the size of most existing card files
const CHAR_SCALE = 4;   // character sprites: the old sprite files were the game sprite at 4x
const CARD_PX_PER_UNIT = 1.25;   // select card 200 units -> 250 px; icon px = 3.2 units x 1.25 = 4 px exactly
const COURIER = join(ASSETS, 'Font/Courier_HintedSmooth.ttf');   // = TMP asset's face (Courier New Regular)
// TextMesh Pro's SDF layout/weight is not derivable from the data alone, so the name is fitted to in-game screenshots
// (6 wiki select cards, least pixel difference): baseline 8 units lower than the TMP metrics give, em x 0.94,
// glyphs thickened 0.66 units (face dilate 0.3). Geometry of every other layer is from the prefab/code as above.
const NAME_FIT = { down: 8, em: 0.94, dilate: 0.66 };
// Stage select item (StageItemUI.prefab, L2): LevelIcon box 272.7x168 units, PreserveAspect; the 156x96 picture is
// drawn at STAGE_SCALE = 4 (624x384, the size of most old files), so 1 unit = 624/272.7 px. Name: yellow
// (0.859, 0.871, 0.012), Courier TMP size 16 auto 11-16, no wrap, centred / Geometry-centred in a 252.66x48.29 box
// centred 0.97 units left of and 31.4 units below the picture's top (root-relative anchors resolved). Font size and
// weight reuse NAME_FIT (same font asset and material); Geometry alignment needs no baseline fit.
// Fitted to 12 in-game stage-select screenshots (old 624px files): font size agrees with NAME_FIT.em, name sits
// STAGE_NAME_DOWN units lower than the Geometry centre gives.
const STAGE_SCALE = 4, STAGE_NAME_DOWN = 1.75;
// Level-80 morphs (index.html EVOLVED_SPRITES; L3, PROCEDURAL_MAP § Character morphs at level 80), all on sheet anima.
// Single sprite: Yatta Cavallo walk yattaCowi01-04 at 8 fps; Bianca Ramba walk Kahrahmbah_i01-05 at 8 fps, pivot
// overridden to (0.5, 0) (her CartFront/CartBack layers are never spawned in 1.17: SpawnCart is an empty stub).
// Composites (layers bottom first; "at" = px at PPU 100, y up, from the character position; origin = setOrigin):
// Mortaccio body Gash_body_i01 (pivot overridden to 0.5, 0), head Gash_head_i01-05 at 24 fps, origin (0, 0), placed by
// OnUpdate at pos + localScale x (_headOffset.x - 0.31, 0.49 - _headOffset.y), _headOffset = (0.52, -0.21) facing
// right -> (21, 70) px, depth body + 1. O'Sole: body hidden; MakeSprites puts five "idle" sprites (8 fps) at the
// character position with origin (0.5, 1); UpdateSprites depth order core, pond, grass (still), splash, flower.
const range = (stem, n) => Array.from({ length: n }, (_, i) => stem + String(i + 1).padStart(2, '0'));
const evoFiles = stem => ({ file: `assets/icons/characters/${stem}_evolved_sprite.png`, gif: `assets/icons/characters/${stem}_evolved_sprite.gif` });
const flex = stem => ({ frames: range(stem, 8), fps: 8, at: [0, 0], origin: [0.5, 1] });
const EVOLVED = {
  'Yatta Cavallo': { texture: 'anima', frames: range('yattaCowi', 4), fps: 8, ...evoFiles('yatta_cavallo') },
  'Bianca Ramba': { texture: 'anima', frames: range('Kahrahmbah_i', 5), fps: 8, pivot: [0.5, 0], ...evoFiles('bianca_ramba') },
  'Mortaccio': { texture: 'anima', ...evoFiles('mortaccio'), layers: [
    { frames: ['Gash_body_i01'], fps: 1, at: [0, 0], pivot: [0.5, 0] },
    { frames: range('Gash_head_i', 5), fps: 24, at: [21, 70], origin: [0, 0] }] },
  "O'Sole Meeo": { texture: 'anima', ...evoFiles('osole_meeo'), layers: [
    flex('Flex_'), flex('FlexPond_'), { frames: ['FlexGrass_01'], fps: 8, at: [0, 0], origin: [0.5, 1] },
    flex('FlexSplash_'), flex('FlexFlower_')] },
};
// Placeholders and UI marks the app draws, each the game sprite with the same job. Empty tiles = the frame the game
// draws around that kind (CollectionItemUI.SetData default frameB; PowerUpItem prefab frameD) with no icon, at the tile
// size. Card backs: randomazzo "back" / "darkBack" (SpriteTextureDataHolderRandomazzo get_Back / get_Darkback; "deback"
// is the grey back of ArcanaCardUI.SetGreyBackOnly) at CARD_SCALE. Seal: the Seal
// power-up icon at the tile's icon scale. Lock: UI lock16 at the Collection LockedIcon ratio (x1.6 units/px against
// the frame's 3.5 = 0.457 of a frame pixel; PROCEDURAL_MAP § Collection tile frame) -> 4 px per sprite px.
// No game counterpart, so not routed: characters/empty, stages/empty (app grey/black boxes), ui/player_N (app badges).
const UI_MARKS = [
  { file: 'assets/icons/weapons/empty.png', texture: UI_SHEET, sprite: null, frame: 'frameB', frame_from: 'empty Collection tile' },
  { file: 'assets/icons/passives/empty.png', texture: UI_SHEET, sprite: null, frame: 'frameB', frame_from: 'empty Collection tile' },
  { file: 'assets/icons/weapons/arcana_treasure_chest.png', texture: 'tps_lossless_icons', sprite: 'BoxArcana', scale: 4,
    id: 'STATS_TREASURE_5', frame_from: 'ItemData sprite, bare (stage pickup)' },
  { file: 'assets/icons/stats/template_stats.png', texture: UI_SHEET, sprite: null, frame: 'frameD', frame_from: 'empty power-up tile' },
  { file: 'assets/icons/arcana/empty_arcana.png', texture: 'randomazzo', sprite: 'back', scale: CARD_SCALE, frame_from: 'arcana card back' },
  { file: 'assets/icons/arcana/empty_darkana.png', texture: 'randomazzo', sprite: 'darkBack', scale: CARD_SCALE, frame_from: 'darkana card back' },
  { file: 'assets/icons/ui/seal.png', texture: 'tps_lossless_icons', sprite: 'seal', scale: ICON_SCALE, frame_from: 'Seal power-up icon' },
  { file: 'assets/icons/ui/locked.png', texture: UI_SHEET, sprite: 'lock16', scale: 4, frame_from: 'Collection LockedIcon' },
];

const args = process.argv.slice(2);
if (!args.length) { console.error('usage: node tools/icons-from-game.mjs --manifest [--write] | --render [dir] | --apply [dir] | --unrouted'); process.exit(2); }

const readJson = p => JSON.parse(readFileSync(p, 'utf8'));
// ARCANA_DATA.txt is the game's lenient JSON: // comment lines and trailing commas
const readLenient = p => JSON.parse(readFileSync(p, 'utf8').replace(/^\s*\/\/.*$/gm, '').replace(/,(\s*[\]}])/g, '$1'));
const weaponsAll = readJson(join(DATAMINE_ROOT, '_vs_extract/OUTPUT/weapons_all.json'));
const datamine = readFileSync(join(DATAMINE_ROOT, '_vs_extract/_export/VERSION.txt'), 'utf8').trim();
const stripPng = s => s.replace(/\.png$/, '');
const rel = p => p.replace(/\\/g, '/');

// Sheets: Resources/spritesheets first, else the one <texture>.png (with its .meta) under BundledAssets or
// App/Art/Sprites (character sheets live there; Texture2D/ holds meta-less duplicates and is not searched).
let sheetIndex;
function findSheet(texture) {
  const base = join(ASSETS, 'Resources/spritesheets', texture + '.png');
  if (existsSync(base)) return base;
  sheetIndex ??= ['BundledAssets', 'App/Art/Sprites'].flatMap(d => readdirSync(join(ASSETS, d), { recursive: true })
    .filter(p => p.endsWith('.png.meta')).map(p => join(ASSETS, d, p.slice(0, -5))));
  const hits = sheetIndex.filter(p => rel(p).split('/').pop() === texture + '.png');
  if (hits.length !== 1) throw new Error(`sheet ${texture}.png: ${hits.length} matches`);
  return hits[0];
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
  const spriteFromChar = readJson(join(REPO_ROOT, 'data/overlays/name_aliases.json')).sprite_from_character ?? {};
  const deferred = [];
  const add = (kind, entry, resolve) => {
    const file = entry.icon.split('?')[0];
    const r = resolve();
    if (r.error) { unresolved.push({ kind, name: entry.name, why: r.error }); return; }
    if (r.deferred) { deferred.push({ kind, entry, from: r.deferred }); return; }
    if (!r.texture || !r.sprite) { unresolved.push({ kind, name: entry.name, why: `${r.id}: no texture/frameName` }); return; }
    out[`${kind}:${entry.name}`] = { kind, name: entry.name, file, ...r };
  };
  const fromWid = wid => ({ id: wid, source: 'WeaponData', ...weaponTile(weaponsAll[wid].levels[0]) });
  const itemAliases = readJson(join(REPO_ROOT, 'data/overlays/name_aliases.json')).item_aliases ?? {};
  const fromItemName = name => {
    const hit = itemAliases[name] ? [itemAliases[name]] : itemByName[name] ?? [];
    if (hit.length !== 1) return { error: `no WeaponData; ItemData name match ${hit.length}` };
    return { id: hit[0], source: 'ItemData', ...itemTile(items[hit[0]]) };
  };
  for (const w of D.weapons) add('weapon', w, () => {
    const wid = bridge[w.name]?.wid;
    if (spriteFromChar[w.name]) return { deferred: spriteFromChar[w.name] };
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
  // Characters (rule in the header): app name -> CharacterData id + skin -> walk frames.
  const OUT_DIR = join(DATAMINE_ROOT, '_vs_extract/OUTPUT');
  const charFiles = [join(base, 'CHARACTER_DATA.json'),
    ...readdirSync(base).filter(f => /^characterData_.*\.json$/.test(f)).map(f => join(base, f)),
    ...readdirSync(join(OUT_DIR, 'dlc')).flatMap(d => readdirSync(join(OUT_DIR, 'dlc', d))
      .filter(f => /^characterData_.*\.json$/.test(f)).map(f => join(OUT_DIR, 'dlc', d, f)))];
  const chars = {};
  for (const f of charFiles) for (const [id, v] of Object.entries(readJson(f))) {
    const e = Array.isArray(v) ? v[0] : v;
    if (e && !chars[id]) chars[id] = e;
  }
  const loc = locTerms(join(OUT_DIR, 'I2Languages.asset'));
  const norm = s => (s ?? '').normalize('NFC').toLowerCase().replace(/[’]/g, "'").replace(/["()]/g, '').replace(/\s+/g, ' ').trim();
  const byFull = {}, byBase = {};
  for (const [id, e] of Object.entries(chars)) {
    const L = loc.character?.[id] ?? {};
    const [p, c, s] = [L.prefix ?? e.prefix, L.charName ?? e.charName, L.surname ?? e.surname];
    (byFull[norm([p, c, s].filter(Boolean).join(' '))] ??= new Set()).add(id);
    (byBase[norm([c, s].filter(Boolean).join(' '))] ??= new Set()).add(id);
  }
  const charAliases = readJson(join(REPO_ROOT, 'data/overlays/name_aliases.json')).character_aliases ?? {};
  const pad2 = n => String(n).padStart(2, '0');
  for (const c of D.characters) add('character', { ...c, icon: c.sprite_static }, () => {
    const pre = c.name.match(/^\(([^)]*)\)\s*/)?.[1], suf = c.name.match(/\s\(([^)]*)\)$/)?.[1];
    const solo = / - Solo\b/.test(c.name) ? 'solo' : null;   // app "X - Solo (W)" = the skin I2 suffixes "(solo)"
    const bare = c.name.replace(/^\([^)]*\)\s*/, '').replace(/\s\([^)]*\)$/, '').replace(/ - Solo$/, '');
    let [id, skinType] = (charAliases[c.name] ?? '').split('/');
    if (!id) {
      const hit = [...(byFull[norm(c.name)] ?? byFull[norm(bare)] ?? byBase[norm(bare)] ?? [])];
      if (hit.length !== 1) return { error: `CharacterData name match ${hit.length}${hit.length ? ` (${hit.join(', ')})` : ''}` };
      id = hit[0];
    }
    const rec = chars[id];
    if (!rec) return { error: `alias ${id}: no CharacterData` };
    const skins = rec.skins ?? [];
    if (!skinType) {
      // 1) skins the app name tags (skin name / suffix / I2 prefix+suffix), narrowed by starting weapon if several;
      // 2) else the skin with the app's starting weapon, among skins whose visible tags the app name carries.
      const tags = [pre, suf, solo].filter(Boolean).map(norm);
      const shown = s => [s.suffix, loc.skin?.[s.skinType]?.prefix, loc.skin?.[s.skinType]?.suffix].map(norm).filter(Boolean);
      // A skin's weapon may be the "(Solo)" copy of the app's weapon (Para Kooleo forms: EX_PENSHIN_STATICn).
      const wname = c.starting_weapons?.[0], wid = bridge[wname]?.wid;
      const sameWeapon = s => !!s.startingWeapon && (s.startingWeapon === wid
        || weaponsAll[s.startingWeapon]?.real_name?.replace(/ \(Solo\)$/, '') === wname);
      const visible = s => shown(s).every(n => tags.includes(n));
      const alt = skins.filter(s => s.skinType !== 'DEFAULT' && visible(s));
      let hit = alt.filter(s => [norm(s.name), ...shown(s)].some(n => n && tags.includes(n)));
      if (hit.length > 1) hit = hit.filter(sameWeapon);
      if (!hit.length && wname) hit = alt.filter(sameWeapon);
      if (hit.length > 1) return { error: `${id}: skins ${hit.map(s => s.skinType).join(', ')}` };
      skinType = hit[0]?.skinType;
    }
    const skin = skinType ? skins.find(s => s.skinType === skinType) : null;
    if (skinType && !skin) return { error: `${id}: no skin ${skinType}` };
    const sd = skin ?? rec;
    const texture = sd.textureName ?? rec.textureName, spriteName = sd.spriteName ?? rec.spriteName;
    const n = sd.walkingFrames ?? rec.walkingFrames ?? 0;
    const frames = n > 0 ? Array.from({ length: n }, (_, i) => stripPng(spriteName.replace('01.png', '')) + pad2(i + 1))
      : [stripPng(spriteName)];
    // no walk frame on the sheet (spriteName without "01.png") -> the game keeps the static spriteName sprite
    return { id, skin: skin?.skinType ?? 'DEFAULT', source: 'CharacterData', texture, sprite: frames[0], frames, still: stripPng(spriteName),
      fps: sd.walkFrameRate ?? 8, scale: CHAR_SCALE, frame: null, frame_from: `walk ${frames.length}f`,
      gif: c.sprite_gif?.split('?')[0],
      // select card (CharacterItemUI): localized first name + starting weapon icon (WeaponData texture/frameName)
      card: { file: c.icon?.split('?')[0], name: loc.character?.[id]?.charName ?? rec.charName,
        weapon: weaponsAll[sd.startingWeapon ?? rec.startingWeapon]
          ? weaponTile(weaponsAll[sd.startingWeapon ?? rec.startingWeapon].levels[0]) : null } };
  });
  // app-only entries drawn with a character's game sprite (name_aliases.json sprite_from_character): bare still at 4x
  for (const d of deferred) {
    const c = out[`character:${d.from}`];
    if (!c) { unresolved.push({ kind: d.kind, name: d.entry.name, why: `no character tile ${d.from}` }); continue; }
    out[`${d.kind}:${d.entry.name}`] = { kind: d.kind, name: d.entry.name, id: c.id, source: 'CharacterData (sprite_from_character)',
      texture: c.texture, sprite: c.still, frame: null, frame_from: `${d.from} sprite`, scale: CHAR_SCALE,
      file: d.entry.icon.split('?')[0] };
  }
  for (const [name, e] of Object.entries(EVOLVED)) {
    const base = out[`character:${name}`];
    if (!base) { unresolved.push({ kind: 'evolved', name, why: 'no character tile' }); continue; }
    const frames = e.frames ?? e.layers[0].frames;
    out[`evolved:${name}`] = { kind: 'evolved', name, id: base.id, source: 'CharacterController morph (L3)',
      texture: e.texture, sprite: frames[0], frames, still: frames[0], fps: e.fps ?? Math.max(...e.layers.map(l => l.fps)),
      ...(e.pivot && { pivot: e.pivot }), ...(e.layers && { layers: e.layers }), scale: CHAR_SCALE, frame: null,
      frame_from: e.layers ? `level-80 morph ${e.layers.length} layers` : `level-80 morph ${frames.length}f`, file: e.file, gif: e.gif };
  }
  // Stages: app name = I2 stageLang stageName (else the record's) of a StageData record; picture uiTexture/uiFrame.
  const stageRecs = {};
  for (const f of [join(base, 'STAGE_DATA.json'), ...readdirSync(base).filter(f => /^stageData_.*\.json$/.test(f)).map(f => join(base, f))])
    for (const [id, v] of Object.entries(readJson(f))) { const e = Array.isArray(v) ? v[0] : v; if (e && !stageRecs[id]) stageRecs[id] = e; }
  const stageByName = {};
  for (const [id, e] of Object.entries(stageRecs)) (stageByName[norm(loc.stage?.[id]?.stageName ?? e.stageName)] ??= []).push(id);
  for (const st of D.stages) add('stage', st, () => {
    const alias = readJson(join(REPO_ROOT, 'data/overlays/name_aliases.json')).stage_aliases?.[st.name];
    const hit = alias ? [alias] : stageByName[norm(st.name)] ?? [];
    if (hit.length !== 1) return { error: `StageData name match ${hit.length}${hit.length ? ` (${hit.join(', ')})` : ''}` };
    const e = stageRecs[hit[0]];
    return { id: hit[0], source: 'StageData', texture: e.uiTexture, sprite: e.uiFrame && stripPng(e.uiFrame), frame: null,
      frame_from: 'stage select (StageItemUI)', stage: { name: loc.stage?.[hit[0]]?.stageName ?? e.stageName } };
  });
  // WEAPON_ART: weapon full art (app `sprite`, detail pages) = the same icon sprite as the tile, bare, at the tile's
  // icon scale; data/overlays/weapon_art.json names the weapons whose art is another game sprite (familiars = follower).
  const weaponArt = readJson(join(REPO_ROOT, 'data/overlays/weapon_art.json')).art;
  for (const w of D.weapons) {
    const t = out[`weapon:${w.name}`], file = w.sprite?.split('?')[0];
    if (!t || !file || file === t.file) continue;
    const a = weaponArt[w.name];
    out[`weapon_sprite:${w.name}`] = { kind: 'weapon_sprite', name: w.name, file, id: t.id, source: t.source,
      ...(a ? { texture: a.texture, sprite: a.sprite, scale: a.scale, frame_from: 'weapon_art.json' }
        : { texture: t.texture, sprite: t.sprite, scale: ICON_SCALE, frame_from: 'bare icon' }), frame: null };
  }
  for (const n of Object.keys(weaponArt)) if (!out[`weapon_sprite:${n}`]) unresolved.push({ kind: 'weapon_sprite', name: n, why: 'weapon_art.json entry unused' });
  // Stats = PowerUpData by name (name_aliases.json powerup_aliases where the app's name differs). PowerUpItemUI.SetData
  // (L3, PROCEDURAL_MAP § Power-up tile): icon at the Collection scale on the prefab Frame (84 units) = frameD, or
  // frameE when the record's isSpecial is set (no 1.17 record sets it; specialBG is a different field).
  const powerups = readJson(join(base, 'POWERUP_DATA.json'));
  const puAliases = readJson(join(REPO_ROOT, 'data/overlays/name_aliases.json')).powerup_aliases ?? {};
  const puByName = {};
  for (const [id, v] of Object.entries(powerups)) (puByName[norm(v[0].name)] ??= []).push(id);
  for (const s of D.stats) add('stat', s, () => {
    const hit = puAliases[s.name] ? [puAliases[s.name]] : puByName[norm(s.name)] ?? [];
    if (hit.length !== 1) return { error: `PowerUpData name match ${hit.length}` };
    const r = powerups[hit[0]][0];
    return { id: hit[0], source: 'PowerUpData', texture: r.texture, sprite: stripPng(r.frameName),
      frame: r.isSpecial ? 'frameE' : 'frameD', frame_from: r.isSpecial ? 'isSpecial (SetData)' : 'prefab Frame (PowerUpItem)' };
  });
  // Empty slots and UI marks: the game's own sprite for the same job (sprite null = the frame alone, an empty tile).
  for (const u of UI_MARKS) out[`ui:${u.file}`] = { kind: 'ui', name: u.file.replace(/^assets\/icons\//, ''), source: 'UI sprite',
    frame: null, scale: 1, ...u };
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

// CharacterItemUI card in prefab units (header) -> layered sprite_tiles job, pixels from the top-left.
function cardJob(t, dir, ui) {
  const K = CARD_PX_PER_UNIT, SIZE = 200, px = u => u * K, top = u => (SIZE - u) * K;
  const ICON = Math.round(2 * 1.6 * K);                       // _iconUIScale x K = 4
  const centre = (x, y, w, h) => [px(x + w / 2), top(y + h / 2)];
  const sheet = findSheet(t.texture);
  const layers = [{ slice: { sheet: ui, sprite: 'frame1_c2' }, border: [6, 6, 6, 6], native: [SIZE * 0.6, SIZE * 0.6],
    rect: [0, 0, px(SIZE), px(SIZE)] }];
  const w = t.card.weapon;
  if (w) {
    const wsheet = findSheet(w.texture);
    layers.push({ sprite: { sheet: wsheet, sprite: w.sprite }, scale: ICON, center: centre(129.7, 11.3, 50, 50), tint: [0, 0, 0] },
      { sprite: { sheet: wsheet, sprite: w.sprite }, scale: ICON, center: centre(123.7, 17.3, 50, 50) });
  }
  layers.push({ sprite: { sheet, sprite: t.still }, scale: ICON, center: centre(10, 8.5, 110, 110) });
  const inset = 27.040005 / 2, em = size => size * 1.5 * NAME_FIT.em * K;
  layers.push({ text: t.card.name, font: COURIER, rect: [px(inset), px(5 + NAME_FIT.down), px(SIZE - 2 * inset), px(52.8)],
    em: [em(19), em(14)], ascent: 70.76416 / 85, line: 96.28906 / 85, color: [255, 255, 255], dilate: px(NAME_FIT.dilate) });
  return { out: join(dir, t.card.file), size: [px(SIZE), px(SIZE)], layers, ignore_case: true,
    compare: existsSync(join(REPO_ROOT, t.card.file)) ? join(REPO_ROOT, t.card.file) : undefined };
}

function stageJob(t, dir) {
  const sheet = findSheet(t.texture);
  const W = 156 * STAGE_SCALE, H = 96 * STAGE_SCALE, K = W / 272.7;
  const em = size => size * 1.5 * NAME_FIT.em * K, bw = 252.6575 * K, bh = 48.2905 * K;
  const cx = W / 2 - 0.97 * K, cy = (31.4 + STAGE_NAME_DOWN - (168 - 96 * 272.7 / 156) / 2) * K;
  return { out: join(dir, t.file), size: [W, H], ignore_case: true,
    compare: existsSync(join(REPO_ROOT, t.file)) ? join(REPO_ROOT, t.file) : undefined,
    layers: [{ sprite: { sheet, sprite: t.sprite }, scale: STAGE_SCALE, center: [W / 2, H / 2] },
      { text: t.stage.name, font: COURIER, rect: [cx - bw / 2, cy - bh / 2, bw, bh], em: [em(16), em(11)],
        ascent: 70.76416 / 85, line: 96.28906 / 85, color: [219, 222, 3], dilate: NAME_FIT.dilate * K,
        align: 'center', valign: 'geometry', wrap: false }] };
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
  const size = t => t.frame ? { frame_size: FRAME_PX, icon_scale: ICON_SCALE } : { icon_scale: t.scale ?? 1 };
  // each tile is scored against the current app file (review page: same / changed / new)
  const compare = t => existsSync(join(REPO_ROOT, t.file)) ? join(REPO_ROOT, t.file) : undefined;
  const job = t => t.stage ? stageJob(t, dir) : t.layers
    ? { anim_layers: t.layers.map(l => ({ ...l, frames: l.frames.map(sprite => ({ sheet: findSheet(t.texture), sprite })) })),
        icon_scale: t.scale, ignore_case: true, out: join(dir, t.gif), still: join(dir, t.file), compare: compare(t) }
    : t.frames
    ? { frames: t.frames.map(sprite => ({ sheet: findSheet(t.texture), sprite })), fps: t.fps, icon_scale: t.scale, pivot: t.pivot,
        skip_missing: true, ignore_case: true, fallback: { sheet: findSheet(t.texture), sprite: t.still },
        out: join(dir, t.gif), still: join(dir, t.file), compare: compare(t) }
    : { icon: t.sprite ? { sheet: findSheet(t.texture), sprite: t.sprite } : null, frame: t.frame ? { sheet: ui, sprite: t.frame } : null,
        out: join(dir, t.file), ...size(t), compare: compare(t) };
  const res = run(tiles.map(job));
  tiles.forEach((t, i) => { t.diff = res[i].diff; });
  const cards = tiles.filter(t => t.card?.file);
  const cardRes = run(cards.map(t => cardJob(t, dir, ui)));
  cards.forEach((t, i) => { t.card.diff = cardRes[i].diff; });
  console.log(`rendered ${cards.length} character select cards`);
  // SpriteManager.GetAnimationFrames skips a frame name the sheet lacks (LogWarning), so the walk does too
  for (const r of res) if (r.skipped?.length) console.log(`  skipped missing frames ${r.skipped.join(', ')} (${rel(r.out)})`);
  console.log(`rendered ${res.length} tiles -> ${rel(dir)}`);
  reviewPage(dir, doc);
}

// Phone review page (feedback_visual_review_rounds): current app icon vs game tile, grouped by what changes
// (diff from sprite_tiles compare), then by frame; identical tiles start folded. Images are inlined (data URIs) so
// the one file opens anywhere, e.g. sent to the phone.
function reviewPage(dir, doc) {
  const uri = p => existsSync(p) ? `data:image/png;base64,${readFileSync(p).toString('base64')}` : '';
  const esc = s => String(s).replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`);
  const STATUS = [['art', 'Changes (differs from the current app file)'], ['new', 'New (no current app file)'],
    ['same', 'Unchanged (identical to the current app file)']];
  const status = t => t.diff === 0 ? 'same' : t.diff == null ? 'new' : 'art';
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
    for (const f of [t.file, t.gif, t.card?.file].filter(Boolean)) {
      const src = join(dir, f);
      if (!existsSync(src)) throw new Error(`${t.name}: no rendered tile at ${rel(src)} (run --render first)`);
      copyFileSync(src, join(REPO_ROOT, f));
      n++;
    }
  }
  console.log(`applied ${n} files from ${rel(dir)}`);
}

// Asset-route burn-down (ASSET_ROUTE.md § Open): every image path data.js / index.html reference that no manifest tile
// writes (file, gif, card), grouped by folder.
function unrouted() {
  const made = new Set(Object.values(readJson(MANIFEST).tiles).flatMap(t => [t.file, t.gif, t.card?.file]).filter(Boolean));
  const src = ['data/data.js', 'index.html'].map(f => readFileSync(join(REPO_ROOT, f), 'utf8')).join('\n');
  const used = new Set([...src.matchAll(/assets\/[^"'?\s)]+\.(?:png|gif|jpg|webp|svg)/g)].map(m => m[0]));
  const left = [...used].filter(f => !made.has(f)), byDir = {};
  for (const f of left) (byDir[f.slice(0, f.lastIndexOf('/'))] ??= []).push(f.slice(f.lastIndexOf('/') + 1));
  console.log(`app images: ${used.size}, from the game route: ${used.size - left.length}, not yet: ${left.length}`);
  for (const [d, l] of Object.entries(byDir)) console.log(`  ${d} (${l.length}): ${l.slice(0, 8).join(', ')}${l.length > 8 ? ', …' : ''}`);
}

if (args[0] === '--manifest') buildManifest();
else if (args[0] === '--render') render(join(REPO_ROOT, args[1] ?? '.review/tiles'));
else if (args[0] === '--apply') apply(join(REPO_ROOT, args[1] ?? '.review/tiles'));
else if (args[0] === '--unrouted') unrouted();
else { console.error(`unknown mode ${args[0]}`); process.exit(2); }
