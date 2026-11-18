import { readFileSync, existsSync } from 'fs';
import { createRequire } from 'module';

const src = readFileSync('./data/data.js', 'utf8');
const global_window = {};
const fn = new Function('window', src);
fn(global_window);
const { characters, weapons, passives } = global_window.VS_DATA;

function check(items, label) {
  const missing = items.filter(item => {
    if (!item.icon) return false;
    const icon = item.icon.split('?')[0];   // build-data appends ?v=<hash> (cache-bust)
    return !existsSync('.' + (icon.startsWith('/') ? icon : '/' + icon));
  });
  console.log(`\n=== ${label}: ${missing.length} missing / ${items.length} total ===`);
  for (const m of missing) console.log(`  [${m.name}] -> ${m.icon}`);
}

check(characters, 'Characters');
check(weapons,    'Weapons');
check(passives,   'Passives');
