/**
 * evo-from-game.mjs — weapon evolutions as the app stores them, derived from the game's own records
 * (MIGRATION_PLAN.md § PLAN v2, increment 1).
 *
 * The game keeps an evolution on the RESULT weapon (WEAPON_DATA level 1): `evolvesFrom` = the weapons it is
 * made from, `requires` = items that must be held, `requiresMax` = items that must be at max level (the same id
 * often sits in both). The app keeps it on the SOURCE (CLAUDE.md § Data Model): `trans_result` + `requirements`.
 * For every result R and every source S of R, S → R needs:
 *   - every other source of R (unions: Bloody Tear + Vento Sacro → Fuwalafuwaloo; R.requires may list only one);
 *   - R.requires ∪ R.requiresMax, minus S;
 *   - for an Emerald weapon, its glimmer tech of the tier it is on (_vs_decompile/code/glimmer_map.json, L3:
 *     EME_Weapon.GetWeaponTypeForGlimmerLevel + get_GlimmerTier; loc tooltip 'Requires: "<tech>" tech.').
 * A result with no `evolvesFrom` (Universitas) takes its sources from the weapons in `requires`.
 * The game enforces all of them as AND (L3: LevelUpFactory.HasEvolutionRequirements, PROCEDURAL_MAP § Evolutions).
 * (`evoInto` / `evoSynergy` on the source are the game's one-sided hints and miss unions; not used.)
 *
 * evolutionsByWid(weaponsAll, glimmer) → Map(sourceWid → [{ into, needs:[wid|tech name], flags? }]).
 */

const lv1 = w => (w && w.levels && w.levels[0]) || {};

export function evolutionsByWid(weaponsAll, glimmer = { weapons: {} }) {
  const out = new Map();
  const isWeapon = wid => weaponsAll[wid] && !lv1(weaponsAll[wid]).isPowerUp;
  for (const [rid, w] of Object.entries(weaponsAll)) {
    const r = lv1(w);
    if (!r.isEvolution) continue;
    const requires = r.requires || [], requiresMax = r.requiresMax || [];
    const from = (r.evolvesFrom && r.evolvesFrom.length) ? r.evolvesFrom : requires.filter(isWeapon);
    if (!from.length) continue;
    const flags = {};
    for (const k of ['hasUniqueRequirements', 'evolutionLine', 'addEvolvedWeapon']) if (r[k] !== undefined) flags[k] = r[k];
    for (const s of from) {
      const g = glimmer.weapons[s];
      const tech = g && (g.glimmers || []).find(t => t.tier === g.glimmer_tier && t.unlocked);
      const needs = [...new Set([...from, ...requires, ...requiresMax])].filter(x => x !== s);
      if (tech) needs.unshift(tech.name.replace(/\s*★+$/, ''));
      const e = { into: rid, needs, ...(Object.keys(flags).length ? { flags } : {}) };
      if (!out.has(s)) out.set(s, []);
      out.get(s).push(e);
    }
  }
  // Source-side links for weapons the result records do not reach: a level's `addEvolvedWeapon` puts that
  // weapon in LevelUpFactory's special pool (L3: Weapon.LevelUp → AddLateWeapon; PROCEDURAL_MAP § Evolutions).
  // Candybox → Super Candybox II Turbo, Alucard Swords → Alucard Shield, each Tonno form → Penshin Fatcha.
  for (const [sid, w] of Object.entries(weaponsAll)) {
    if (out.has(sid) || !isWeapon(sid)) continue;
    const lvl = (w.levels || []).findIndex(l => l && l.addEvolvedWeapon && l.addEvolvedWeapon !== sid);
    if (lvl < 0) continue;
    const rid = w.levels[lvl].addEvolvedWeapon, r = lv1(weaponsAll[rid]);
    const needs = [...new Set([...(r.requires || []), ...(r.requiresMax || [])])].filter(x => x !== sid);
    const flags = { addEvolvedWeapon: { level: lvl + 1 } };
    if (r.hasUniqueRequirements) flags.hasUniqueRequirements = true;
    out.set(sid, [{ into: rid, needs, flags }]);
  }
  return out;
}
