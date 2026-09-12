#!/usr/bin/env node
/**
 * validate-loc-names.mjs — validate EVERY UI-facing name the app surfaces against the game's
 * authoritative localization (I2Languages.asset). Answers: "does every name instance in the app
 * match a real in-game UI name?" (MIGRATION_PLAN.md / DRIFT_REPORT.md follow-up.)
 *
 * I2Languages term namespaces (English = first language entry, as loc_extract.py established):
 *   weaponLang/{ID}name   — weapons + some items      itemLang/{ID}name    — items/passives/pickups
 *   arcanaLang/{N}name     — arcana (by number)         powerUpLang/{ID}name — power-up stats
 *   characterLang/{ID}{charName|surname|prefix}         — character display name = prefix+charName+surname
 *
 * The internal `name` field in *_DATA.json is a LEGACY identifier (e.g. "Tiragisú") and is NOT the
 * UI name — the loc term is (e.g. "Tirajisú"). We validate against the loc, never the internal field.
 *
 * Emits data/generated/loc_names.json (the corpus) + a report of any app name absent from it.
 * Usage: node tools/validate-loc-names.mjs [--write]
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO = join(__dirname, '..');
const DM = process.env.VS_DATAMINE_ROOT || join(REPO, '..');
const I2 = join(DM, '_vs_extract/OUTPUT/I2Languages.asset');
const OUT_CORPUS = join(REPO, 'data/generated/loc_names.json');
const OUT_REPORT = 'C:\\Users\\miste\\AppData\\Local\\Temp\\claude\\C--Users-miste-claude-workspace\\5e957603-5e3c-41a3-88f6-6b5ebf90d01b\\scratchpad\\loc_name_validation.md';
const doWrite = process.argv.includes('--write');

// ── Parse I2Languages: for each `- Term: <ns>/{ID}<field>` grab the FIRST Languages entry (English).
const lines = readFileSync(I2, 'utf8').split('\n');
const termRe = /^\s*- Term:\s*([a-zA-Z]+)Lang\/\{([^}]+)\}([a-zA-Z]+)\s*$/;
function unquote(v) {
  v = v.trim();
  if (v.length >= 2 && v[0] === v[v.length - 1] && (v[0] === "'" || v[0] === '"')) {
    const q = v[0]; v = v.slice(1, -1);
    if (q === "'") v = v.replace(/''/g, "'");
  }
  return v;
}
// terms[ns][id][field] = english
const terms = {};
for (let i = 0; i < lines.length; i++) {
  const m = termRe.exec(lines[i]);
  if (!m) continue;
  const [, ns, id, field] = m;
  let j = i + 1;
  while (j < lines.length && !lines[j].includes('Languages:') && !termRe.test(lines[j])) j++;
  if (j < lines.length && lines[j].includes('Languages:')) {
    let k = j + 1;
    while (k < lines.length && !lines[k].trimStart().startsWith('- ')) k++;
    if (k < lines.length) {
      (terms[ns] ??= {})[id] ??= {};
      terms[ns][id][field] = unquote(lines[k].trimStart().slice(2));
    }
  }
}
const nameSet = ns => new Set(Object.values(terms[ns] || {}).map(o => o.name).filter(Boolean));
// Loc arcana names carry a numeral PREFIX ("I - Gemini"); the app uses a suffix ("Gemini (I)").
// Strip the leading "<numeral> - " so both reduce to the bare name.
const stripArcanaLoc = s => (s || '').replace(/^\s*(?:[IVXLCDM]+|\d+)\s*-\s*/i, '').trim();
const chars = Object.values(terms.character || {});
const corpus = {
  weapons: [...nameSet('weapon')],
  items: [...nameSet('item')],
  arcana: [...nameSet('arcana')].map(stripArcanaLoc),
  powerups: [...nameSet('powerUp')],
  // full display name = prefix + charName + surname
  characters: chars.map(o => [o.prefix, o.charName, o.surname].map(s => (s || '').trim()).filter(Boolean).join(' ')).filter(Boolean),
  // base name (no prefix) — the app appends its own "(Variant)"/"(Skin)" descriptors for skins,
  // Glimmer attacks, and reborn forms; those validate on the BASE charName+surname.
  characterBases: chars.map(o => [o.charName, o.surname].map(s => (s || '').trim()).filter(Boolean).join(' ')).filter(Boolean),
};

// ── Normalization + membership. Case-insensitive; NFC; strip the app's arcana " (numeral)" suffix.
const nfc = s => (s || '').normalize('NFC').trim();
// Normalize for comparison: lowercase + drop the decorative " ★" the loc appends to Glimmer Tech
// attack names (e.g. loc "Dual Whirlwind ★" vs app "Dual Whirlwind").
const norm = s => nfc(s).toLowerCase().replace(/\s*★\s*/g, '').trim();
const stripNumeral = s => nfc(s).replace(/\s*\((?:[IVXLCDM]+|\d+)\)\s*$/i, '').trim(); // "Gemini (I)" → "Gemini"
const mk = arr => new Set(arr.map(norm));
// App char variant naming: strip a leading "(Prefix) " and/or a trailing " (Variant)" to the base.
const charBase = s => nfc(s).replace(/^\([^)]*\)\s*/, '').replace(/\s*\([^)]*\)$/, '').trim();
const SETS = {
  weapons: mk(corpus.weapons),
  items: mk(corpus.items),
  arcana: mk(corpus.arcana),
  powerups: mk(corpus.powerups),
  characters: mk(corpus.characters),
  characterBases: mk(corpus.characterBases),
};
// Master union — for cross-reference validation (a referenced name may be any entity type).
const MASTER = new Set([...SETS.weapons, ...SETS.items, ...SETS.arcana, ...SETS.powerups, ...SETS.characters, ...SETS.characterBases]);

// ── Load app data.
const sb = { window: {} };
new Function('window', readFileSync(join(REPO, 'data/data.js'), 'utf8'))(sb.window);
const D = sb.window.VS_DATA;

const miss = { weapons: [], passives: [], characters: [], arcana: [], stats: [], refs: [] };
const inSet = (set, name) => set.has(norm(name));
const inMaster = name => MASTER.has(norm(name)) || MASTER.has(norm(stripNumeral(name)));

// Entity names against their own namespace (passives check items ∪ weapons — passives live in both).
for (const w of D.weapons) if (!inSet(SETS.weapons, w.name) && !inSet(SETS.items, w.name)) miss.weapons.push(`${w.name} [${w.category}]`);
for (const p of D.passives) if (!inSet(SETS.items, p.name) && !inSet(SETS.weapons, p.name)) miss.passives.push(p.name);
for (const c of D.characters) {
  if (inSet(SETS.characters, c.name)) continue;              // exact composed match
  if (inSet(SETS.characterBases, charBase(c.name))) continue; // app "Base (Variant)" → base validates
  miss.characters.push(c.name);
}
for (const a of D.arcana) if (!inSet(SETS.arcana, stripNumeral(a.name))) miss.arcana.push(a.name);
for (const s of D.stats) if (!inSet(SETS.powerups, s.name) && !inSet(SETS.weapons, s.name)) miss.stats.push(s.name);

// Cross-references: every NAME the app points at elsewhere should resolve to a real UI name.
const refSeen = new Set();
const checkRef = (raw, where) => {
  // Some fields hold a pipe-list (e.g. Chaos.starting_arcana lists all 21) — validate each member.
  for (const name of String(raw).split('|').map(s => s.trim()).filter(Boolean)) {
    if (refSeen.has(name + '|' + where)) continue;
    refSeen.add(name + '|' + where);
    if (!inMaster(name) && !inMaster(stripNumeral(name))) miss.refs.push(`${name}  (in ${where})`);
  }
};
for (const w of D.weapons) {
  if (w.trans_result) checkRef(w.trans_result, `${w.name}.trans_result`);
  (w.requirements || []).forEach(r => checkRef(r, `${w.name}.requirements`));
  (w.arcana || []).forEach(a => checkRef(stripNumeral(a), `${w.name}.arcana`));
}
for (const c of D.characters) {
  (c.starting_weapons || []).forEach(n => checkRef(n, `${c.name}.starting_loadout`));
  if (c.starting_arcana) checkRef(stripNumeral(c.starting_arcana), `${c.name}.starting_arcana`);
}
for (const a of D.arcana) (a.affects_explicit || []).forEach(n => checkRef(n, `${a.name}.affects`));

// ── Report
const L = [];
const p = s => L.push(s);
p(`# UI-facing Name Validation — app names vs I2Languages localization`);
p(``);
p(`Corpus (canonical UI names): weapons ${corpus.weapons.length}, items ${corpus.items.length}, arcana ${corpus.arcana.length}, powerups ${corpus.powerups.length}, characters ${corpus.characters.length}.`);
p(`Match = case-insensitive + NFC; arcana strip the " (numeral)" suffix the app adds. A "miss" = an app name absent from the loc corpus (candidate stale/typo/app-invented — or a legit app-only entry like Chaos artifacts).`);
p(``);
const section = (title, arr, denom) => {
  p(`## ${title}: ${arr.length} not in loc${denom != null ? ` (of ${denom})` : ''}`);
  if (arr.length) arr.slice(0, 80).forEach(x => p(`- ${x}`));
  if (arr.length > 80) p(`- …(${arr.length - 80} more)`);
  p(``);
};
section('Weapons', miss.weapons, D.weapons.length);
section('Passives', miss.passives, D.passives.length);
section('Characters', miss.characters, D.characters.length);
section('Arcana', miss.arcana, D.arcana.length);
section('Stats', miss.stats, D.stats.length);
section('Cross-references (evo reqs / trans / arcana / starting loadout / affects)', miss.refs);

writeFileSync(OUT_REPORT, L.join('\n') + '\n');
console.log(`wrote ${OUT_REPORT}`);
console.log(`misses — weapons:${miss.weapons.length} passives:${miss.passives.length} characters:${miss.characters.length} arcana:${miss.arcana.length} stats:${miss.stats.length} refs:${miss.refs.length}`);
if (doWrite) {
  mkdirSync(dirname(OUT_CORPUS), { recursive: true });
  writeFileSync(OUT_CORPUS, JSON.stringify({ _comment: 'GENERATED by tools/validate-loc-names.mjs — canonical UI names from I2Languages.asset (weapon/item/arcana/powerUp/character Lang namespaces).', corpus }, null, 2) + '\n');
  console.log(`wrote ${OUT_CORPUS}`);
}
