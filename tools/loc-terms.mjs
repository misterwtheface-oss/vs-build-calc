/**
 * loc-terms.mjs — parse the game's I2Languages.asset into terms[ns][id][field] = English text.
 * For each `- Term: <ns>Lang/{ID}<field>` the FIRST Languages entry (English) is kept.
 * Used by validate-loc-names.mjs (name corpus) and icons-from-game.mjs (character id -> display name).
 */
import { readFileSync } from 'node:fs';

export function locTerms(path) {
  const lines = readFileSync(path, 'utf8').split('\n');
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
  return terms;
}
