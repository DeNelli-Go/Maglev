// Everything the screens take from the app itself: words, colours, fonts, icons, formatters and the tab bar.
// Node 22.18+ strips TypeScript types, so the app's .ts modules import as they are. Words that live inline
// in a .tsx file are read with `inline()`, which fails the render when the app no longer says them.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { registerHooks } from 'node:module';

// The app imports its own .ts files without an extension (Metro resolves them); Node needs it spelled out.
registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (e) {
      if (specifier.startsWith('.') && !path.extname(specifier)) return next(`${specifier}.ts`, context);
      throw e;
    }
  },
});

export const RENDER = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const ROOT = path.resolve(RENDER, '..', '..');

const load = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);

const [copy, theme, icons, format, rates, tabPrefs, tabGlyphs, subs, hardening, transfers, mark, boost, downloadOptions, downloadCopy, cardIcon, speedHold, fontStyles, appIcons, iconPreviews] = await Promise.all([
  load('constants/copy.ts'),
  load('constants/theme.ts'),
  load('components/icons.generated.ts'),
  load('constants/format.ts'),
  load('utils/rates.ts'),
  load('components/tabs/tabPrefs.ts'),
  load('components/tabs/tabGlyphs.ts'),
  load('utils/subtitles/copy.ts'),
  load('utils/browser/hardening.ts'),
  load('components/transfers/model.ts'),
  load('components/brand/markPaths.ts'),
  load('utils/boost.ts'),
  load('utils/downloadOptions.ts'),
  load('utils/downloadCopy.ts'),
  load('utils/cardIcon.ts'),
  load('components/transfers/speedHold.ts'),
  load('constants/fontStyles.ts'),
  load('constants/appIcons.ts'),
  load('assets/app-icons/previews.ts'),
]);

export { copy, format, rates, subs, hardening, transfers, boost, downloadOptions, downloadCopy, cardIcon, speedHold, fontStyles, appIcons, iconPreviews };

/**
 * The Maglev mark as the header draws it (components/brand/markPaths.ts). Its inks are page tokens: lime and
 * cyan on the dark modes, text and muted text in Light (components/brand/MaglevMark.tsx useMarkInk).
 */
export const markSvg = (cls = 'mark') =>
  `<svg class=${cls} viewBox="${mark.MARK_VIEWBOX}" xmlns="http://www.w3.org/2000/svg"><path d="${mark.MARK_LINES}" style="fill:var(--mark-lines)"/><path d="${mark.MARK_BODY}" style="fill:var(--mark-body)" fill-rule="evenodd"/><path d="${mark.MARK_RAILS}" style="fill:var(--mark-lines)"/></svg>`;
export const MARK_INK = { body: mark.MARK_LIME, lines: mark.MARK_CYAN };

/** The default look of a new install: OLED dark with the lime accent. */
export const colors = theme.buildColors(theme.DEFAULT_MODE, theme.DEFAULT_ACCENT);

/**
 * A look the user can pick in Settings > Appearance: a mode (constants/theme.ts palettes), an accent and a
 * font style (constants/fontStyles.ts). Returns the app's colours for it and the font file each slot uses.
 */
export function look({ mode = theme.DEFAULT_MODE, accent = theme.DEFAULT_ACCENT, font = fontStyles.DEFAULT_FONT_STYLE } = {}) {
  const N = fontStyles.FONT_NAMES;
  const css = { [N.silkscreen]: "400 Silkscreen", [N.spaceMono]: "400 'Space Mono'", [N.spaceMonoBold]: "700 'Space Mono'", [N.inter]: '400 Inter', [N.interMedium]: '500 Inter', [N.interSemiBold]: '600 Inter', [N.interBold]: '700 Inter' };
  const slots = Object.fromEntries(Object.entries(fontStyles.fontFamilies[fontStyles.resolveFontStyle(font)]).map(([slot, name]) => [slot, css[name]]));
  return { mode, accent, font, colors: theme.buildColors(mode, accent), dark: theme.isDarkMode(mode), fonts: slots };
}
/** What the app offers to pick, counted from its own code. */
export const choices = { modes: Object.keys(theme.palettes).length, accents: Object.keys(theme.accents).length, fonts: fontStyles.FONT_STYLES.length, appIcons: appIcons.APP_ICONS.length };
export const { radius, spacing, flowColors, accents } = theme;

/**
 * A string that sits inline in a component. Returns it unchanged when `file` still contains it
 * (as a quoted literal, JSX text or template text), and throws otherwise, so a renamed button
 * cannot linger in the store set.
 */
const cache = new Map();
export function inline(file, text) {
  if (!cache.has(file)) cache.set(file, fs.readFileSync(path.join(ROOT, file), 'utf8'));
  const src = cache.get(file);
  const forms = [`'${text}'`, `"${text}"`, `>${text}<`, `\`${text}`, `${text}\``, `>${text}\n`, ` ${text}<`];
  if (!forms.some((f) => src.includes(f)) && !src.includes(text)) {
    throw new Error(`${file} no longer contains "${text}". Update the screen template.`);
  }
  return text;
}

/** Same as `inline`, for the value of a `key: 'value'` entry, so the template names the key, not the words. */
export function inlineKey(file, key, pattern = `${key}:\\s*'([^']+)'`) {
  if (!cache.has(file)) cache.set(file, fs.readFileSync(path.join(ROOT, file), 'utf8'));
  const m = new RegExp(pattern).exec(cache.get(file));
  if (!m) throw new Error(`${file} has no ${key}. Update the screen template.`);
  return m[1];
}

/** Pixelarticons path data, as the app draws it (components/icons.generated.ts, plus the tab glyphs at rest). */
export function iconPath(name) {
  const d = icons.ICON_PATHS[name];
  if (d) return d;
  const g = tabGlyphs.TAB_GLYPHS?.[name];
  if (g) return g.parts.map((p) => p.d).join('');
  throw new Error(`no icon "${name}" in components/icons.generated.ts`);
}

/** An inline SVG icon, `size` dp square, in the current text colour. */
export const icon = (name, size = 24, extra = '') =>
  `<i class="px" style="width:${size}px;height:${size}px"${extra}><svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><path fill-rule="evenodd" d="${iconPath(name)}" fill="currentColor"/></svg></i>`;

/** The tab bar a new install shows (components/tabs/tabPrefs.ts), with labels and icons from app/(tabs)/_layout.tsx. */
const layout = fs.readFileSync(path.join(ROOT, 'app/(tabs)/_layout.tsx'), 'utf8');
const TABS = Object.fromEntries([...layout.matchAll(/(\w+): tab\('(\w+)', '([^']+)', '([^']+)'/g)].map((m) => [m[2], { title: m[3], icon: m[4] }]));
export function tabBar(active, { show = [] } = {}) {
  const prefs = tabPrefs.defaultTabPrefs();
  prefs.hidden = prefs.hidden.filter((id) => !show.includes(id));
  const ids = tabPrefs.visibleTabs(prefs, { assistantEnabled: false });
  return ids.map((id) => {
    const t = TABS[id];
    if (!t) throw new Error(`no tab ${id} in app/(tabs)/_layout.tsx`);
    return { id, ...t, on: id === active };
  });
}

/** App font files: Inter and Silkscreen (the Clean font style), Space Mono (Retro and Mono). */
const FONT_DIR = path.join(ROOT, 'node_modules', '@expo-google-fonts');
export const fontFaces = () =>
  [
    ['Inter', 400, 'inter/400Regular/Inter_400Regular.ttf'],
    ['Inter', 500, 'inter/500Medium/Inter_500Medium.ttf'],
    ['Inter', 600, 'inter/600SemiBold/Inter_600SemiBold.ttf'],
    ['Inter', 700, 'inter/700Bold/Inter_700Bold.ttf'],
    ['Silkscreen', 400, 'silkscreen/400Regular/Silkscreen_400Regular.ttf'],
    // The Retro and Mono font styles (constants/fontStyles.ts).
    ['Space Mono', 400, 'space-mono/400Regular/SpaceMono_400Regular.ttf'],
    ['Space Mono', 700, 'space-mono/700Bold/SpaceMono_700Bold.ttf'],
  ]
    .map(([f, w, p]) => {
      const file = path.join(FONT_DIR, p);
      if (!fs.existsSync(file)) throw new Error(`missing font ${file}: run npm install in the repo first`);
      return `@font-face{font-family:${f};font-weight:${w};src:url(${pathToFileURL(file).href})}`;
    })
    .join('\n');

export const asset = (name) => pathToFileURL(path.join(RENDER, 'assets', name)).href;
