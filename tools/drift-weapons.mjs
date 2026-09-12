#!/usr/bin/env node
/**
 * drift-weapons.mjs — weapon-side of the full data drift audit (MIGRATION_PLAN.md).
 * Compares the app's hand-authored weapon fields against the datamine, field by field, for every
 * weapon that joins to a WID (via data/generated/wid_bridge.json). rarity is validated separately
 * (already merged in Phase 3); this covers: trans_result, requirements, description, limit_break.
 * Report-only — writes scratchpad/drift_weapons.md, never touches data.js.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO = join(__dirname, '..');
const DM = process.env.VS_DATAMINE_ROOT || join(REPO, '..');
const OUT = process.env.DRIFT_OUT || join(DM, 'vs-build-calc/../..', ''); // overridden below
const REPORT = 'C:\\Users\\miste\\AppData\\Local\\Temp\\claude\\C--Users-miste-claude-workspace\\5e957603-5e3c-41a3-88f6-6b5ebf90d01b\\scratchpad\\drift_weapons.md';

const J = p => JSON.parse(readFileSync(p, 'utf8'));
const weaponsAll = J(join(DM, '_vs_extract/OUTPUT/weapons_all.json'));
const limitbreak = J(join(DM, '_vs_extract/OUTPUT/limitbreak_all.json'));
const bridge = J(join(REPO, 'data/generated/wid_bridge.json')).map;
const itemData = J(join(DM, '_vs_extract/OUTPUT/base/ITEM_DATA.json'));

const sb = { window: {} };
new Function('window', readFileSync(join(REPO, 'data/data.js'), 'utf8'))(sb.window);
const appW = new Map(sb.window.VS_DATA.weapons.map(w => [w.name, w]));

// WID → display name resolver across weapons + items + the canonical stat→passive map.
const STAT_PASSIVE = { POWER:'Spinach', ARMOR:'Armor', MAXHEALTH:'Hollow Heart', REGEN:'Pummarola',
  COOLDOWN:'Empty Tome', AREA:'Candelabrador', SPEED:'Bracer', DURATION:'Spellbinder', AMOUNT:'Duplicator',
  MOVESPEED:'Wings', MAGNET:'Attractorb', LUCK:'Clover', GROWTH:'Crown', GREED:'Stone Mask',
  CURSE:"Skull O'Maniac", REVIVAL:'Tirajisú', REROLL:'Rerolls', SKIP:'Skips', BANISH:'Banishes' };
const itemNameByWid = wid => { const e = itemData[wid]; const v = Array.isArray(e) ? e[0] : e; return v && v.name; };
function resolveWid(wid) {
  if (!wid) return null;
  const w = weaponsAll[wid]; if (w && w.real_name) return w.real_name.trim();
  const inm = itemNameByWid(wid); if (inm) return inm;
  if (STAT_PASSIVE[wid]) return STAT_PASSIVE[wid];
  return `?${wid}`; // unresolved — surface it rather than hide
}
const normDesc = s => (s || '').replace(/\s+/g, ' ').trim().toLowerCase();
const setEq = (a, b) => { const A = new Set(a), B = new Set(b); return A.size === B.size && [...A].every(x => B.has(x)); };

const R = { trans: {m:0,d:0,rows:[]}, reqs: {m:0,d:0,rows:[]}, desc: {exact:0,appExtends:0,differ:0,rows:[]}, lb: {m:0,d:0,appOnly:0,dmOnly:0,rows:[]} };
let joined = 0;

for (const [name, b] of Object.entries(bridge)) {
  if (!b.wid) continue;
  const dm = weaponsAll[b.wid]; const app = appW.get(name);
  if (!dm || !app) continue;
  joined++;

  // trans_result vs evoInto (resolve WID → real_name). evoInto may be a string or list.
  const evoInto = Array.isArray(dm.evoInto) ? dm.evoInto : (dm.evoInto ? [dm.evoInto] : []);
  const dmTrans = evoInto.map(resolveWid).filter(Boolean);
  const appTrans = app.trans_result ? [app.trans_result] : [];
  if (evoInto.length || appTrans.length) {
    if (setEq(dmTrans, appTrans)) R.trans.m++;
    else { R.trans.d++; R.trans.rows.push({ name, app: appTrans.join(',')||'—', dm: dmTrans.join(',')||'—' }); }
  }

  // requirements vs evoSynergy (resolve). Set compare.
  const evoSyn = Array.isArray(dm.evoSynergy) ? dm.evoSynergy : (dm.evoSynergy ? [dm.evoSynergy] : []);
  const dmReq = evoSyn.map(resolveWid).filter(Boolean);
  const appReq = app.requirements || [];
  if (evoSyn.length || appReq.length) {
    if (setEq(dmReq, appReq)) R.reqs.m++;
    else { R.reqs.d++; R.reqs.rows.push({ name, app: appReq.join(',')||'—', dm: dmReq.join(',')||'—' }); }
  }

  // description: datamine base desc vs app desc (app often EXTENDS with clarifications).
  const dmDesc = normDesc(dm.real_desc || (dm.levels?.[0]?.description));
  const apDesc = normDesc(app.description);
  if (dmDesc || apDesc) {
    if (dmDesc === apDesc) R.desc.exact++;
    else if (apDesc.startsWith(dmDesc) && dmDesc) R.desc.appExtends++;
    else { R.desc.differ++; R.desc.rows.push({ name, app: apDesc.slice(0,70), dm: dmDesc.slice(0,70) }); }
  }

  // limit_break: compare the set of stats that can roll (app parsed vs datamine).
  const appLB = (app.limit_break || []).map(r => (r.stat||'').toLowerCase().replace(/[^a-z]/g,'')).filter(Boolean);
  const dmLBraw = limitbreak[b.wid] || [];
  const LB_KEY = { power:'might', chance:'critchance' };
  const dmLB = dmLBraw.flatMap(r => Object.keys(r).filter(k => k!=='rarity' && k!=='max')).map(k => (LB_KEY[k]||k).toLowerCase());
  if (appLB.length || dmLB.length) {
    if (setEq(appLB, dmLB)) R.lb.m++;
    else {
      R.lb.d++;
      if (appLB.length && !dmLB.length) R.lb.appOnly++;
      if (!appLB.length && dmLB.length) R.lb.dmOnly++;
      R.lb.rows.push({ name, app: [...new Set(appLB)].join(',')||'—', dm: [...new Set(dmLB)].join(',')||'—' });
    }
  }
}

const L = [];
const p = s => L.push(s);
const cap = (rows, n=50) => rows.slice(0, n).map(r => `| ${r.name} | ${r.app} | ${r.dm} |`).join('\n') + (rows.length>n?`\n| …(${rows.length-n} more) | | |`:'');
p(`# Weapon Drift Audit (app vs datamine)`);
p(``); p(`Joined weapons compared: **${joined}**. rarity handled in Phase 3 (14 Base fixes).`);
p(``);
p(`## trans_result (evolution target) — match ${R.trans.m} / differ ${R.trans.d}`);
p(`datamine evoInto WID → real_name, vs app trans_result.`);
if (R.trans.rows.length) { p(`\n| weapon | app | datamine |\n|---|---|---|`); p(cap(R.trans.rows)); }
p(``);
p(`## requirements (evolution synergy) — match ${R.reqs.m} / differ ${R.reqs.d}`);
p(`datamine evoSynergy (stat/item WID → passive name) vs app requirements. NOTE: evoSynergy often names the STAT (e.g. MAXHEALTH), resolved to its passive (Hollow Heart) via a fixed map; union-partner weapons resolve via real_name. Differences here are often the resolver, not real drift — inspect.`);
if (R.reqs.rows.length) { p(`\n| weapon | app | datamine |\n|---|---|---|`); p(cap(R.reqs.rows)); }
p(``);
p(`## description — exact ${R.desc.exact} / app-extends-datamine ${R.desc.appExtends} / genuinely differ ${R.desc.differ}`);
p(`"app-extends" = app text starts with the datamine text then adds clarifications (expected, not drift).`);
if (R.desc.rows.length) { p(`\n| weapon | app (start) | datamine (start) |\n|---|---|---|`); p(cap(R.desc.rows, 40)); }
p(``);
p(`## limit_break stat set — match ${R.lb.m} / differ ${R.lb.d} (app-only ${R.lb.appOnly}, datamine-only ${R.lb.dmOnly})`);
p(`Compares WHICH stats can roll in the limit-break (not values). power↔might, chance↔critchance normalized.`);
if (R.lb.rows.length) { p(`\n| weapon | app stats | datamine stats |\n|---|---|---|`); p(cap(R.lb.rows)); }

writeFileSync(REPORT, L.join('\n') + '\n');
console.log(`wrote ${REPORT}`);
console.log(`joined=${joined} | trans m/d=${R.trans.m}/${R.trans.d} | reqs m/d=${R.reqs.m}/${R.reqs.d} | desc exact/ext/diff=${R.desc.exact}/${R.desc.appExtends}/${R.desc.differ} | lb m/d=${R.lb.m}/${R.lb.d}`);
