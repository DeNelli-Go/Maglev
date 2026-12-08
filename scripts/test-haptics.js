#!/usr/bin/env node
// Haptics are a small vocabulary (constants/haptics.ts). Every call site uses a verb, nothing
// else touches expo-haptics, and nothing buzzes from an effect without a user action behind it.
// Grep-level checks over the TypeScript source. Needs no TS loader.

const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
let failed = 0;
function check(name, cond, extra) {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failed++;
    console.error(`  FAIL ${name}${extra ? ` (${extra})` : ''}`);
  }
}

const SKIP = new Set(['node_modules', '.git', 'android', 'ios', 'native', 'dist', '.expo']);
function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(e.name)) out.push(p);
  }
  return out;
}
const rel = (p) => path.relative(root, p).split(path.sep).join('/');

const hapticsSrc = fs.readFileSync(path.join(root, 'constants/haptics.ts'), 'utf8');
const m = /export const HAPTIC_VERBS = \[([^\]]*)\]/.exec(hapticsSrc);
const verbs = m ? [...m[1].matchAll(/'(\w+)'/g)].map((x) => x[1]) : [];
check('vocabulary is select, tap, commit, done, warn, fail', verbs.join(',') === 'select,tap,commit,done,warn,fail', verbs.join(','));
check('header documents every verb', verbs.every((v) => new RegExp(`\\b${v}\\b`).test(hapticsSrc.split('export')[0])));
check('raw triggerHaptic is gone from constants/haptics.ts', !/triggerHaptic/.test(hapticsSrc));

const files = [...walk(path.join(root, 'app')), ...walk(path.join(root, 'components')), ...walk(path.join(root, 'context')), ...walk(path.join(root, 'utils')), ...walk(path.join(root, 'modules/maglev-engine/src'))];

const rawImports = files.filter((f) => /from\s+['"]expo-haptics['"]|require\(['"]expo-haptics['"]\)/.test(fs.readFileSync(f, 'utf8'))).map(rel);
check('no expo-haptics import outside constants/haptics.ts', rawImports.length === 0, rawImports.join(', '));

const oldApi = files.filter((f) => /triggerHaptic/.test(fs.readFileSync(f, 'utf8'))).map(rel);
check('no triggerHaptic call sites remain', oldApi.length === 0, oldApi.join(', '));

/** Index of the paren that closes the one opened at `open`. */
function closeParen(src, open) {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '(') depth++;
    else if (src[i] === ')' && --depth === 0) return i;
  }
  return src.length;
}

let calls = 0;
const badVerb = [];
const inEffect = [];
for (const f of files) {
  const src = fs.readFileSync(f, 'utf8');
  if (!/constants\/haptics['"]/.test(src)) continue;
  for (const c of src.matchAll(/\bhaptic\(\s*([^)]*?)\s*\)/g)) {
    calls++;
    const arg = c[1];
    const lits = [...arg.matchAll(/'(\w+)'/g)].map((x) => x[1]);
    if (lits.length ? !lits.every((v) => verbs.includes(v)) : !/^[\w.\[\]]+$/.test(arg)) badVerb.push(`${rel(f)}: haptic(${arg})`);
  }
  for (const e of src.matchAll(/useEffect\(/g)) {
    const open = e.index + 'useEffect'.length;
    const body = src.slice(open, closeParen(src, open));
    if (/\bhaptic\(/.test(body)) inEffect.push(rel(f));
  }
}
check('haptic() is called with a vocabulary verb', badVerb.length === 0, badVerb.join('; '));
check('there are haptic call sites to check', calls > 10, String(calls));
check('no haptic inside useEffect', inEffect.length === 0, inEffect.join(', '));

// Components that take a haptic option take a verb or false, never a boolean true.
const press = fs.readFileSync(path.join(root, 'components/ui/PressableScale.tsx'), 'utf8');
check('PressableScale is silent by default', /haptic\?: HapticVerb \| false/.test(press) && /haptic = false/.test(press));

// The Vibration setting: UI only, on by default, and haptic() is silent when it is off.
const types = fs.readFileSync(path.join(root, 'modules/maglev-engine/src/MaglevSettings.types.ts'), 'utf8');
check('Vibration defaults to on', /appearance: \{[^}]*vibration: true/.test(types.slice(types.indexOf('DEFAULT_SETTINGS'))));
check('haptic() returns before any expo-haptics call when off', /if \(!hapticsEnabled\) return;\s*try \{/.test(hapticsSrc));
check('SettingsProvider feeds setHapticsEnabled', /setHapticsEnabled\(vibration\)/.test(fs.readFileSync(path.join(root, 'context/SettingsContext.tsx'), 'utf8')));
check('Interface has the Vibration switch', /title="Vibration"/.test(fs.readFileSync(path.join(root, 'app/settings/interface.tsx'), 'utf8')));
check('toNativeConfig never reads vibration', !/vibration/.test(fs.readFileSync(path.join(root, 'modules/maglev-engine/src/toNativeConfig.ts'), 'utf8')));
{
  // Run the real haptic() with expo-haptics stubbed, off and then on.
  const ts = (() => { try { return require('typescript'); } catch { return null; } })();
  if (!ts) check('haptic() is silent when off (needs typescript)', false, 'typescript not found');
  else {
    const js = ts.transpileModule(hapticsSrc, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019 } }).outputText;
    let calls = 0;
    const count = () => { calls++; return Promise.resolve(); };
    const stub = { selectionAsync: count, impactAsync: count, notificationAsync: count, ImpactFeedbackStyle: {}, NotificationFeedbackType: {} };
    const mod = { exports: {} };
    new Function('require', 'module', 'exports', js)((n) => (n === 'expo-haptics' ? stub : { AppState: { currentState: 'active' } }), mod, mod.exports);
    const h = mod.exports;
    h.setHapticsEnabled(false);
    for (const v of verbs) h.haptic(v);
    check('haptic() does nothing for any verb when Vibration is off', calls === 0, String(calls));
    h.setHapticsEnabled(true);
    for (const v of verbs) h.haptic(v);
    check('haptic() buzzes for every verb when Vibration is on', calls === verbs.length, String(calls));
  }
}

{
  // The real migrateSettings: a payload without vibration reads as on, a saved off stays off.
  const ts = (() => { try { return require('typescript'); } catch { return null; } })();
  if (!ts) check('migrateSettings keeps Vibration (needs typescript)', false, 'typescript not found');
  else {
    const cache = {};
    const load = (file) => {
      if (cache[file]) return cache[file].exports;
      const js = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019 } }).outputText;
      const m = (cache[file] = { exports: {} });
      new Function('require', 'module', 'exports', js)((n) => (n.startsWith('.') ? load(path.resolve(path.dirname(file), n.replace(/\.ts$/, '') + '.ts')) : {}), m, m.exports);
      return m.exports;
    };
    const { migrateSettings } = load(path.join(root, 'modules/maglev-engine/src/MaglevSettingsStore.ts'));
    check('a saved payload without vibration reads as on', migrateSettings({ appearance: { mode: 'oled' } }).appearance.vibration === true);
    check('a saved vibration: false stays off', migrateSettings({ appearance: { vibration: false } }).appearance.vibration === false);
  }
}

if (failed) {
  console.error(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log('\nAll haptics checks passed.');
