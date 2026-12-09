// Settings screens and pieces of them: the Settings tab, and the real controls the customise and rules
// frames show beside a phone (panels). Layout numbers name the component they come from.
import { copy, accents, appIcons, iconPreviews, icon, inline, inlineKey, look } from '../lib/app.mjs';
import { statusBar, gesture, header, tabs, esc } from '../lib/page.mjs';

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

/** App icon: components/settings/AppIconSection.tsx, its first row; ring 66 in the accent when picked, preview 56. */
export function appIconPanel(L, { pick = appIcons.DEFAULT_APP_ICON, ids } = {}) {
  const { APP_ICONS } = appIcons;
  const { APP_ICON_PREVIEWS, APP_ICON_PREVIEW_VIEWBOX } = iconPreviews;
  const shown = (ids ?? APP_ICONS.slice(0, 4).map((a) => a.id)).map((id) => APP_ICONS.find((a) => a.id === id));
  const preview = (id) =>
    `<svg width=56 height=56 viewBox="${APP_ICON_PREVIEW_VIEWBOX}">${APP_ICON_PREVIEWS[id].map(([fill, d, evenOdd, transform]) => `<path d="${d}" fill="${fill}"${evenOdd ? ' fill-rule="evenodd"' : ''}${transform ? ` transform="${transform}"` : ''}/>`).join('')}</svg>`;
  return panel(
    `<div class=block><div class=lab>${copy.appIconCopy.label}</div><div class=aig>${shown.map(({ id, name }) => `<div class=aic><div class="air${id === pick ? ' on' : ''}"><div class=aip>${preview(id)}</div></div><div class="ain${id === pick ? ' on' : ''}">${esc(name)}</div></div>`).join('')}</div></div>`,
    `.aig{display:flex;flex-wrap:wrap;row-gap:12px}.aic{width:25%;display:flex;flex-direction:column;align-items:center;gap:4px}
.air{width:66px;height:66px;border-radius:50%;border:2px solid transparent;display:flex;align-items:center;justify-content:center}.air.on{border-color:var(--accent)}
.aip{width:56px;height:56px;border-radius:50%;overflow:hidden;box-shadow:0 0 0 0.5px ${L.colors.outline}}.aip svg{display:block}
.ain{font-size:11px;line-height:14px;color:var(--muted);text-align:center}.ain.on{color:var(--text)}`,
  );
}

/** Transfer name lines: a ChipGroup (label bodyStrong 14, chips gap 8, 44 dp floor) and the swipe and vibration rows. */
export function transfersLookPanel(L, { lines = 2 } = {}) {
  const opts = [[1, '1'], [2, '2'], [3, '3'], [0, 'Full name']];
  return panel(
    `<div class=block><div class=lab>${inline(AF, 'Transfer name lines')}</div><div class=chips>${opts.map(([v, l]) => `<div class="chip${v === lines ? ' on' : ''}">${inline(AF, l)}</div>`).join('')}</div></div>
${listRow(inline(AF, 'Vibration'), { sub: inline(AF, 'Short buzzes when you tap, start a download or finish one. Notification vibration is set in Android.'), acc: toggle(true) })}`,
    `.chips{display:flex;flex-wrap:wrap;gap:8px}.chips .chip{min-width:44px;justify-content:center}`,
  );
}

// ---------------------------------------------------------------- rules and limits
/**
 * Settings > Speed and sharing, its Download and Upload limit sliders (components/settings/SpeedSection.tsx,
 * SliderSetting.tsx, ui/StepSlider.tsx): label bodyStrong 14 and the value in a raised 44 dp pill; a 44 dp
 * slider whose 4 dp track is inset 22 dp, filled in the accent to a 20 dp thumb with a page-colour ring.
 */
export function speedPanel(L, { down = 5, up = 1 } = {}) {
  const F = 'components/settings/SpeedSection.tsx';
  const src = inline(F, 'const SPEED_STOPS = [0.25, 0.5, 1, 2, 3, 5, 7.5, 10, 15, 20, 30, 50, 75, 100, Infinity];');
  const STOPS = JSON.parse(src.slice(src.indexOf('['), src.indexOf(']') + 1).replace('Infinity', 'null')).map((v) => v ?? Infinity);
  const slider = (label, mb) => {
    const f = STOPS.indexOf(mb) / (STOPS.length - 1);
    return `<div class=sld><div class=sh><span class=lab>${inline(F, label)}</span><span class=pill>${mb === Infinity ? 'No limit' : `${mb} MB/s`}</span></div><div class=trk><i></i><b style="width:calc((100% - 44px) * ${f})"></b><u style="left:calc(22px + (100% - 44px) * ${f} - 10px)"></u></div></div>`;
  };
  return panel(slider('Download limit', down) + slider('Upload limit', up),
    `.sld{padding:16px;display:flex;flex-direction:column;gap:4px}.sh{display:flex;align-items:center;justify-content:space-between;gap:12px}
.pill{min-height:44px;min-width:44px;padding:0 12px;border-radius:10px;background:var(--raised);display:flex;align-items:center;font-weight:500;font-size:14px;font-variant-numeric:tabular-nums}
.trk{position:relative;height:44px}.trk i,.trk b{position:absolute;left:22px;top:20px;height:4px;border-radius:2px}.trk i{right:22px;background:var(--border)}.trk b{background:var(--accent)}
.trk u{position:absolute;top:12px;width:20px;height:20px;border-radius:50%;background:var(--accent);border:2px solid var(--bg)}`);
}

/** Settings > Network (app/settings/network.tsx), its first rows. */
export function networkPanel() {
  const F = 'app/settings/network.tsx';
  return panel(
    listRow(inline(F, 'Wi-Fi only'), { sub: inline(F, 'Pause downloads on mobile data.'), acc: toggle(true) }) +
      listRow(inline(F, 'Only download over a VPN'), { sub: inline(F, 'Pauses when no VPN is connected.'), acc: toggle(false) }),
  );
}

/** Settings > Scheduling (app/settings/scheduling.tsx), its first card, with the night rule on. */
export function schedulePanel() {
  const S = 'app/settings/scheduling.tsx';
  return panel(listRow(inline(S, 'Use a schedule'), { sub: inline(S, 'Pause or slow downloads at set times.'), ic: 'schedule', acc: toggle(true) }));
}

/** Settings > Power (app/settings/power.tsx), its first card. */
export function powerPanel() {
  const W = 'app/settings/power.tsx';
  return panel(listRow(inline(W, 'Charging only'), { sub: inline(W, 'Download only while plugged in.'), acc: toggle(true) }));
}

/** Settings > Storage (app/settings/storage.tsx), the Sort by type card. */
export function sortByTypePanel() {
  const T = copy.sortByTypeCopy.toggle;
  return panel(listRow(T.title, { sub: T.subtitle, acc: toggle(true) }));
}

/** Settings > Auto-download (app/settings/feeds.tsx), its first row. */
export function autoDownloadPanel() {
  const F = 'app/settings/feeds.tsx';
  return panel(listRow(inline(F, 'Download new items automatically'), { sub: inline(F, 'Checks your feeds in the background and adds matching torrents.'), ic: 'feeds', acc: toggle(true) }));
}

/**
 * The Settings tab (app/(tabs)/settings.tsx) scrolled to "Finding things": the rows a person sets up once, with
 * the values the list shows for the state the panels draw (Wi-Fi only, the night schedule, charging only, limits).
 */
export function settingsTabScreen(D) {
  const F = 'app/(tabs)/settings.tsx';
  const s = D.settingsTab;
  const row = (ic, title, value) => listRow(inline(F, title), { ic, value });
  // Values, built the way the tab builds them (each template checked against the app's source).
  inline(F, "\`\${limits} · \${queue}\`");
  const limits = `↓ ${s.down} · ↑ ${s.up}`;
  inline('utils/prefs/schedule.ts', "\`\${r.action === 'pause' ? 'Pause' : 'Limit'} \${r.start}–\${r.end}\`");
  inline('utils/prefs/feedAutomation.ts', "\`Every \${p.intervalMins} min · \${n} \${n === 1 ? 'rule' : 'rules'}\`");
  const sect = (title, rows) => `<div class=sect><div class=shead>${inline(F, title)}</div><div class=scard>${rows.join('')}</div></div>`;
  return {
    css: SETTINGS_CSS,
    body: `${statusBar()}${header(inline(F, 'SETTINGS'), { back: false })}<div class=page><div class=pin style="top:-12px">
${sect('Finding things', [row('search', 'Search sources', `${s.sources} on`), row('feeds', 'Auto-download', `Every ${s.feedMins} min · ${s.feedRules} rules`), row('subtitles', 'Subtitles', 'On')])}
${sect('Transfers', [row('arrow-down', 'Adding and finishing', `${s.parts} parts`), row('file-video', 'Video sites', `Video · ${s.quality}p`), listRow(inlineKey('constants/debridSettingsCopy.ts', 'rowTitle'), { ic: 'cloud', value: inlineKey('constants/debridSettingsCopy.ts', 'hubOff') }), row('bandwidth', 'Speed and sharing', `${limits} · ${s.active} at a time`), row('folder', 'Storage', 'Download/Maglev'), row('schedule', 'Scheduling', `Pause ${s.night}`), listRow(copy.watchCopy.rowTitle, { ic: 'alarm', value: copy.watchCopy.rowValue(s.watches) })])}
${sect('Network and power', [row('network', 'Network', 'Wi-Fi only'), row('power', 'Power', 'Charging only')])}
</div></div>${tabs('settings')}${gesture()}`,
  };
}
