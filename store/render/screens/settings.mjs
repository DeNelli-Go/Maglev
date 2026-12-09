// Pieces of real settings pages (panels): the controls the customisation frame shows beside its phone. Layout numbers name the component they come from.
import { copy, accents, icon, inline, look } from '../lib/app.mjs';
import { esc } from '../lib/page.mjs';

// components/settings/SettingsParts.tsx SettingsPage (padding 16, gap 16) and Card (surface, 1px border, radius 14,
// paddingVertical 4); the label above each control is bodyStrong 14, the caption body 12/17 muted.
export const SETTINGS_CSS = `.page{flex:1;overflow:hidden;position:relative}.pin{position:absolute;left:0;right:0;padding:16px;display:flex;flex-direction:column;gap:16px}
.scard{background:var(--surface);border:1px solid var(--border);border-radius:14px;padding:4px 0}
.block{padding:16px;display:flex;flex-direction:column;gap:8px}.lab{font-weight:600;font-size:14px}
.capt{font-size:12px;line-height:17px;color:var(--muted)}
/* components/ui/ListRow.tsx: minHeight 56, padding 8/16, gap 12; tile 32 raised radius 10, icon 16; title 15, subtitle 12; value 13 muted + chevron 16 faint */
.lrow{min-height:56px;display:flex;align-items:center;gap:12px;padding:8px 16px;border-radius:10px}
.lrow .tile{width:32px;height:32px;border-radius:10px;background:var(--raised);display:flex;align-items:center;justify-content:center;color:var(--muted);flex-shrink:0}
.lrow .tx{flex:1;min-width:0}.lrow .t{font-size:15px}.lrow .s{font-size:12px;color:var(--muted);margin-top:2px}
.lrow .v{font-size:13px;color:var(--muted);max-width:45%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.lrow .chev{color:var(--faint);display:flex}
/* components/ui/SectionHeader.tsx: minHeight 44, padding 0 16 8, bodyStrong 12 muted, bottom aligned */
.shead{min-height:44px;display:flex;align-items:flex-end;padding:0 16px 8px;font-weight:600;font-size:12px;color:var(--muted)}
.sect{display:flex;flex-direction:column;gap:8px}`;

const listRow = (title, { sub, ic, acc = '', value } = {}) =>
  `<div class=lrow>${ic ? `<div class=tile>${icon(ic, 16)}</div>` : ''}<div class=tx><div class=t>${esc(title)}</div>${sub ? `<div class=s>${esc(sub)}</div>` : ''}</div>${acc}${value != null ? `<div class=v>${esc(value)}</div><span class=chev>${icon('chevron-right', 16)}</span>` : ''}</div>`;
const toggle = (on) => `<div class="tg${on ? ' on' : ''}"></div>`;

/** A panel: one real settings card, drawn alone at `w` dp for a frame to place beside its phone. */
const panel = (inner, css = '') => ({ css: `${SETTINGS_CSS}${css}`, body: `<div class="scard panel">${inner}</div>` });

// ---------------------------------------------------------------- Appearance (app/settings/interface.tsx)
const AF = 'app/settings/interface.tsx';

/** Mode: components/ui/SegmentedControl.tsx, 44 high, padding 3, gap 3, radius 10; segment radius 7, bodyStrong 13. */
export function modePanel(L) {
  const modes = [['oled', 'OLED'], ['dim', 'Dim'], ['light', 'Light'], ['system', 'System']];
  return panel(
    `<div class=block><div class=lab>${inline(AF, 'Mode')}</div><div class=segc>${modes.map(([v, l]) => `<span class="${v === L.mode ? 'on' : ''}">${inline(AF, l)}</span>`).join('')}</div><div class=capt>${inline(AF, "System follows your phone's dark or light setting.")}</div></div>`,
    `.segc{display:flex;height:44px;padding:3px;gap:3px;border-radius:10px;background:var(--surface);border:1px solid var(--border)}
.segc span{flex:1;display:flex;align-items:center;justify-content:center;border-radius:7px;font-weight:600;font-size:13px;color:var(--muted)}.segc span.on{background:var(--accent);color:var(--on-accent)}`,
  );
}

/** Accent: two rows of four; ring 44 (2 px, text colour when picked), swatch 34 radius 8, bright on dark, deep on Light. */
export function accentPanel(L) {
  const names = Object.keys(accents);
  const label = (k) => inline(AF, k[0].toUpperCase() + k.slice(1));
  return panel(
    `<div class=block><div class=lab>${inline(AF, 'Accent')}</div><div class=swatches>${names.map((k) => `<div class=sw><div class="ring${k === L.accent ? ' on' : ''}"><b style="background:${L.dark ? accents[k].bright : accents[k].deep}">${k === L.accent ? icon('check', 16) : ''}</b></div><div class="n${k === L.accent ? ' on' : ''}">${label(k)}</div></div>`).join('')}</div></div>`,
    `.swatches{display:flex;flex-wrap:wrap;row-gap:12px}.sw{width:25%;display:flex;flex-direction:column;align-items:center;gap:4px}
.ring{width:44px;height:44px;border-radius:12px;border:2px solid transparent;display:flex;align-items:center;justify-content:center}.ring.on{border-color:var(--text)}
.ring b{width:34px;height:34px;border-radius:8px;display:flex;align-items:center;justify-content:center;color:var(--on-accent)}
.sw .n{font-size:12px;color:var(--muted)}.sw .n.on{color:var(--text)}`,
  );
}

/** Font: a RadioCard per style (constants/copy.ts fontStyleCopy), each with its sample line in that style's mono font. */
export function fontPanel(L) {
  const fonts = (v) => look({ font: v }).fonts;
  const FC = copy.fontStyleCopy;
  inline(AF, "{ clean: 'interface', retro: 'grid', mono: 'file' }");
  const FONT_ICONS = { clean: 'interface', retro: 'grid', mono: 'file' };
  return panel(
    `<div class=block><div class=lab>${FC.label}</div>${FC.options.map((o) => `<div class="rc${o.value === L.font ? ' on' : ''}"><div class=ibox>${icon(FONT_ICONS[o.value], 20)}</div><div class=main><div class=rt>${o.title}</div><div class=rd>${esc(o.description)}
<span class=smp style="font:${fonts(o.value).mono.replace(' ', ' 12px/17px ')}">${FC.sampleName} · ${FC.sampleSize}</span></div></div><div class=radio></div></div>`).join('')}</div>`,
    `.rc{margin-top:0}.rc .rd{white-space:pre-line}.rc .smp{color:var(--text)}.block .rc+.rc{margin-top:0}`,
  );
}

// ---------------------------------------------------------------- rules and limits
/** Settings > Network (app/settings/network.tsx), its first row. */
export function wifiOnlyPanel() {
  const F = 'app/settings/network.tsx';
  return panel(listRow(inline(F, 'Wi-Fi only'), { sub: inline(F, 'Pause downloads on mobile data.'), acc: toggle(true) }));
}

/** Settings > Scheduling (app/settings/scheduling.tsx), its first card, with the night rule on. */
export function schedulePanel() {
  const S = 'app/settings/scheduling.tsx';
  return panel(listRow(inline(S, 'Use a schedule'), { sub: inline(S, 'Pause or slow downloads at set times.'), ic: 'schedule', acc: toggle(true) }));
}

/** Settings > Auto-download (app/settings/feeds.tsx), its first row. */
export function autoDownloadPanel() {
  const F = 'app/settings/feeds.tsx';
  return panel(listRow(inline(F, 'Download new items automatically'), { sub: inline(F, 'Checks your feeds in the background and adds matching torrents.'), ic: 'feeds', acc: toggle(true) }));
}
