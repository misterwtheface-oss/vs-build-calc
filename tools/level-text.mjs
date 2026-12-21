/**
 * level-text.mjs — weapon level-up text, generated the way the game builds it (Increment 1).
 *
 * L3: WeaponData.GetLocalizedDescriptionForLevel @0x186d6e0c0 (_vs_decompile/code/ghidra_c/, PROCEDURAL_MAP.md
 * § Level-up text). Level 1 = the weapon's description; each later level = one template line per
 * changed field, in the code's fixed order, from loc `lang/weaponLevelUp_*` (English). Formatting:
 * GetDescription = float × factor → .NET float ToString (G7); GetDescriptionWithDecimalFormatting =
 * rounded to 1 decimal; GetDescriptionPercent = same with a trailing '%'. Constants read from the
 * binary: ×100 (percent), ×−100 (reductions), ×10 (base damage), ×0.001 / ×−0.001 (ms → seconds).
 *
 * The method runs on the level's own record (`this` = the level delta): the [All] prefix, the
 * projectile/charge plural and the trailing `desc` read that record; level 1 text = the loc
 * description (weaponLang/{ID}description, via weapon_loc_en / real_desc).
 *
 *   levelTexts(wid, weaponsAll, loc) -> [string per level] (lines of one level joined with ' ')
 *   loadLoc(i2Path) -> Map(term -> English text)
 */

import { readFileSync } from 'node:fs';

// I2Languages.asset (YAML): `- Term: <t>` then `Languages:` then the first `- ` entry is English.
export function loadLoc(i2Path) {
  const lines = readFileSync(i2Path, 'utf8').split(/\r?\n/);
  const loc = new Map();
  for (let i = 0; i < lines.length; i++) {
    const m = /^\s*- Term: (.+)$/.exec(lines[i]);
    if (!m) continue;
    for (let j = i + 1; j < i + 6 && j < lines.length; j++) {
      const v = /^\s{6}- (.*)$/.exec(lines[j]);
      if (v) { loc.set(m[1].trim(), unyaml(v[1])); break; }
    }
  }
  return loc;
}
const unyaml = s => {
  if (/^'.*'$/.test(s)) return s.slice(1, -1).replace(/''/g, "'");
  if (/^".*"$/.test(s)) return s.slice(1, -1).replace(/\\"/g, '"');
  return s;
};

// .NET (Mono BCL) Single.ToString(): 7 significant digits, trailing zeros dropped.
const f32 = Math.fround;
const g7 = v => { const s = Number(f32(v).toPrecision(7)); return String(Object.is(s, -0) ? 0 : s); };
const r1 = v => String(Math.round(f32(v) * 10) / 10);

const WT_CHANCE = { PENTAGRAM: 'weaponLevelUp_desc_pentagram', CHERRY: 'weaponLevelUp_desc_cherrybomb', FLOWER: 'weaponLevelUp_desc_celestialdusting' };
const WT_CUSTOM_APPEND = new Set(['LEM_FIBONACCI1', 'PEARLMAGATAMA', 'BMN_DODECAHEDRON', 'DESCENT_MISERY']);

export function levelTexts(wid, weaponsAll, loc) {
  const w = weaponsAll[wid];
  if (!w) return null;
  const base = w.levels[0] || {};
  const T = term => {
    const t = loc.get('lang/' + term);
    if (t == null) throw new Error(`level-text: loc term missing: lang/${term}`);
    return t;
  };
  const fill = (term, v) => T(term).replace('%0', v);
  let L = base;
  const all = () => L.isPowerUp ? (loc.get('lang/weaponLevelUp_all') ?? '[All]') + ' ' : '';
  const out = [clean(w.real_desc ?? base.description ?? '')];

  for (let i = 1; i < w.levels.length; i++) {
    L = w.levels[i]; const n = k => Number(L[k] ?? 0), parts = [];
    const push = s => parts.push(s);

    if (base.useLevelDescriptions) {
      const t = loc.get(`weaponLang/{${wid}}description${i + 1}`) ?? L.description;
      if (t) { out.push(clean(t)); continue; }
    }
    if (n('amount') > 0) push(all() + fill(n('amount') > 1 ? 'weaponLevelUp_projectiles' : 'weaponLevelUp_projectile', g7(n('amount'))));
    if (n('area') > 0) push(all() + fill('weaponLevelUp_area', g7(n('area') * 100)));
    if (n('armor') > 0) push(fill('weaponLevelUp_reduceDamage', g7(n('armor'))));
    if (n('chance') > 0 && WT_CHANCE[wid]) push(fill(WT_CHANCE[wid], g7(n('chance') * 100) + '%'));
    if (n('charges') > 0) push(fill(n('charges') > 1 ? 'weaponLevelUp_charges' : 'weaponLevelUp_charge', g7(n('charges'))));
    if (n('cooldown') < 0) push(all() + fill('weaponLevelUp_cooldownPerc', r1(n('cooldown') * -100)));
    if (L.duration !== undefined && L.duration !== null) push(L.isPowerUp
      ? fill('weaponLevelUp_effectPerc', g7(n('duration') * 100))
      : fill('weaponLevelUp_effect', r1(n('duration') * 0.001)));
    if (n('greed') > 0) push(fill('weaponLevelUp_value', g7(n('greed') * 100)));
    if (n('greed') < 0) push(fill('weaponLevelUp_greedReduction', g7(n('greed') * -100)));
    if (n('growth') < 0) push(fill('weaponLevelUp_xpDecreased', g7(n('growth') * 100)));
    if (n('growth') > 0) push(fill('weaponLevelUp_xp', g7(n('growth') * 100)));
    if (n('interval') < 0) push(all() + fill('weaponLevelUp_cooldown', r1(n('interval') * -0.001)));
    if (n('interval') > 0) push(all() + fill('weaponLevelUp_cooldownIncreased', r1(n('interval') * 0.001)));
    if (n('luck') > 0) push(fill('weaponLevelUp_luck', g7(n('luck') * 100)));
    if (n('magnet') > 0) push(fill('weaponLevelUp_range', g7(n('magnet') * 100)));
    if (n('penetrating') > 0) push(all() + fill(n('penetrating') > 1 ? 'weaponLevelUp_enemies' : 'weaponLevelUp_enemy', g7(n('penetrating'))));
    if (n('bounces') > 0) push(fill('weaponLevelUp_bounces', g7(n('bounces'))));
    if (n('power') > 0) push(L.isPowerUp ? fill('weaponLevelUp_damageAll', g7(n('power') * 100)) : fill('weaponLevelUp_damage', g7(n('power') * 10)));
    if (n('regen') > 0) push(fill('weaponLevelUp_recovery', r1(n('regen'))));
    if (n('revivals') > 0) push(fill('weaponLevelUp_revivals', g7(n('revivals'))));
    if (n('speed') > 0) push(all() + fill('weaponLevelUp_speed', g7(n('speed') * 100)));
    if (n('maxHp') > 0) push(fill('weaponLevelUp_health', g7(n('maxHp') * 100)));
    if (n('maxHp') < 0) push(fill('weaponLevelUp_healthReduction', g7(n('maxHp') * -100)));
    if (n('moveSpeed') > 0) push(fill('weaponLevelUp_movement', g7(n('moveSpeed') * 100)));
    if (n('critMul') > 0) push(fill('weaponLevelUp_critMul', g7(n('critMul') * 100)));
    if (n('critChance') > 0) push(fill('weaponLevelUp_critChance', g7(n('critChance') * 100)));
    if (n('charm') > 0) push(fill('weaponLevelUp_charm', g7(n('charm'))));
    if (n('fever') > 0) push(fill('weaponLevelUp_fever', g7(n('fever') * 100)));
    if (n('invulTimeBonus') > 0) push(fill('weaponLevelUp_invulTimeBonus', g7(n('invulTimeBonus'))));
    if (n('shieldInvulTime') > 0) push(fill('weaponLevelUp_shield', r1(n('shieldInvulTime') * 0.001)));
    if (n('curse') > 0) push(fill('weaponLevelUp_curse', g7(n('curse') * 100)));
    if (n('curse') < 0) push(fill('weaponLevelUp_curseReduction', g7(n('curse') * -100)));
    let text = parts.map(clean).join(' ');
    if (L.desc) text = [text, clean(L.desc)].filter(Boolean).join(' ');
    if (L.customDesc !== undefined && L.customDesc !== null) {
      const c = loc.get(`weaponLang/{${wid}}customDescValue`);
      if (c != null) {
        const s = clean(c.replace('%0', g7(L.customDesc)));
        text = WT_CUSTOM_APPEND.has(wid) ? [text, s].filter(Boolean).join(' ') : s;
      }
    }
    if (wid === 'PANDORA' && n('curse') === 0) text = clean(fill('weaponLevelUp_override_torronasbox2', g7(n('power') * 100)));
    out.push(text);
  }
  return out;
}

const clean = s => s.replace(/\\n/g, '\n').split('\n').map(x => x.trim()).filter(Boolean).join(' ');
