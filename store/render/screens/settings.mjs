// Settings screens: Appearance's app icons and a feed auto-download rule.
// Layout numbers name the component they come from.
import { copy, appIcons, iconPreviews, icon, inline } from '../lib/app.mjs';
import { statusBar, gesture, header, esc } from '../lib/page.mjs';

// components/settings/SettingsParts.tsx SettingsPage (padding 16, gap 16) and Card (surface, 1px border, radius 14,
// paddingVertical 4); the label above each control is bodyStrong 14, the caption body 12/17 muted.
const SETTINGS_CSS = `.page{flex:1;overflow:hidden;position:relative}.pin{position:absolute;left:0;right:0;padding:16px;display:flex;flex-direction:column;gap:16px}
.scard{background:var(--surface);border:1px solid var(--border);border-radius:14px;padding:4px 0}
.block{padding:16px;display:flex;flex-direction:column;gap:8px}.lab{font-weight:600;font-size:14px}
.capt{font-size:12px;line-height:17px;color:var(--muted)}
/* components/ui/ListRow.tsx: minHeight 56, padding 8/16, gap 12; tile 32 raised radius 10, icon 16; title 15, subtitle 12 */
.lrow{min-height:56px;display:flex;align-items:center;gap:12px;padding:8px 16px;border-radius:10px}
.lrow .tile{width:32px;height:32px;border-radius:10px;background:var(--raised);display:flex;align-items:center;justify-content:center;color:var(--muted);flex-shrink:0}
.lrow .tx{flex:1;min-width:0}.lrow .t{font-size:15px}.lrow .s{font-size:12px;color:var(--muted);margin-top:2px}`;

const listRow = (title, { sub, ic, acc = '' } = {}) =>
  `<div class=lrow>${ic ? `<div class=tile>${icon(ic, 16)}</div>` : ''}<div class=tx><div class=t>${esc(title)}</div>${sub ? `<div class=s>${esc(sub)}</div>` : ''}</div>${acc}</div>`;

/**
 * Settings > Appearance scrolled to its last card, App icon (components/settings/AppIconSection.tsx): every
 * launcher icon in constants/appIcons.ts, drawn from assets/app-icons/previews.ts, the default one ringed.
 */
export function appIconScreen() {
  const { APP_ICONS, DEFAULT_APP_ICON } = appIcons;
  const { APP_ICON_PREVIEWS, APP_ICON_PREVIEW_VIEWBOX } = iconPreviews;
  const preview = (id) =>
    `<svg width=56 height=56 viewBox="${APP_ICON_PREVIEW_VIEWBOX}">${APP_ICON_PREVIEWS[id].map(([fill, d, evenOdd, transform]) => `<path d="${d}" fill="${fill}"${evenOdd ? ' fill-rule="evenodd"' : ''}${transform ? ` transform="${transform}"` : ''}/>`).join('')}</svg>`;
  return {
    css: `${SETTINGS_CSS}
/* AppIconSection.tsx: padding 16, gap 8; grid of four, rowGap 12; ring 66 (preview 56, ring 2, gap 3); name xs 11 muted */
.aisec{padding:16px;display:flex;flex-direction:column;gap:8px}
.aig{display:flex;flex-wrap:wrap;row-gap:12px}.aic{width:25%;min-height:44px;display:flex;flex-direction:column;align-items:center;gap:4px}
.air{width:66px;height:66px;border-radius:50%;border:2px solid transparent;display:flex;align-items:center;justify-content:center}.air.on{border-color:var(--accent)}
.aip{width:56px;height:56px;border-radius:50%;overflow:hidden;box-shadow:0 0 0 0.5px rgba(255,255,255,0.1)}.aip svg{display:block}
.ain{font-size:11px;line-height:14px;color:var(--muted);text-align:center;padding:0 2px}.ain.on{color:var(--text)}`,
    // The card above (Tabs) has scrolled away: the App icon card sits 4 dp under the header.
    body: `${statusBar()}${header(inline('app/settings/interface.tsx', 'Appearance'))}<div class=page><div class=pin style="top:-12px"><div class=scard><div class=aisec>
<div class=lab>${copy.appIconCopy.label}</div>
<div class=aig>${APP_ICONS.map(({ id, name }) => `<div class=aic><div class="air${id === DEFAULT_APP_ICON ? ' on' : ''}"><div class=aip>${preview(id)}</div></div><div class="ain${id === DEFAULT_APP_ICON ? ' on' : ''}">${esc(name)}</div></div>`).join('')}</div>
<div class=capt>${copy.appIconCopy.hint}</div></div></div></div></div>${gesture()}`,
  };
}

/** Feeds > Auto-download rules (app/settings/feeds.tsx) with one rule open in components/feeds/RuleEditorSheet.tsx. */
export function rulesScreen(D) {
  const r = D.rules;
  const PF = 'app/settings/feeds.tsx';
  const F = 'components/feeds/RuleEditorSheet.tsx';
  const field = (cls, label, value, mono, help) =>
    `<div class="fld ${cls}"><div class=flab>${label}</div><div class=fbox><span class="${mono ? 'fm' : 'fb'}">${esc(value)}</span></div>${help ? `<div class=fhelp>${help}</div>` : ''}</div>`;
  const tg = (on) => `<div class="tg${on ? ' on' : ''}"></div>`;
  return {
    css: `${SETTINGS_CSS}
/* components/ui/Sheet.tsx: at most 85% of the screen; title bodyStrong 17, then 16 to the content */
.sheet{top:${Math.round(964 * 0.15)}px;padding-top:8px}.sheet .st{margin-bottom:20px}
/* components/ui/TextField.tsx: label bodyStrong 12, gap 4, size lg 48 high, on a sheet the box is the page colour; help 12 muted */
.fld{margin-top:12px;display:flex;flex-direction:column;gap:4px}.flab{font-weight:600;font-size:12px}
.fbox{height:48px;display:flex;align-items:center;padding:0 4px 0 12px;background:var(--bg);border:1px solid var(--border-strong);border-radius:10px;font-size:15px}
.fm{font-weight:500;font-variant-numeric:tabular-nums}.fhelp{font-size:12px;color:var(--muted)}
.rlab{font-size:13px;color:var(--muted);margin:12px 0 8px}.wrap{display:flex;flex-wrap:wrap;gap:8px}.tgl{margin-top:12px}`,
    body: `${statusBar()}${header(inline(PF, 'Auto-download'))}<div class=page><div class=pin style="top:0"><div class=scard>${listRow(inline(PF, 'Download new items automatically'), { sub: inline(PF, 'Checks your feeds in the background and adds matching torrents.'), ic: 'feeds', acc: tg(true) })}</div></div></div>
<div class=dim></div><div class=sheet><div class=grab></div><div class=st>${inline(F, 'Edit rule')}</div>
${field('f-name', inline(F, 'Name'), r.name, false)}
<div class=rlab>${inline(F, 'Feeds to watch')}</div><div class=wrap><div class=chip>${inline(F, 'All feeds')}</div>${r.feeds.map((f) => `<div class="chip${f === r.picked ? ' on' : ''}">${esc(f)}</div>`).join('')}</div>
${field('f-inc', inline(F, 'Title must include'), r.include, true, inline(F, 'Every word must appear. Advanced: use /pattern/ for a pattern.'))}
${field('f-skip', inline(F, 'Skip titles with'), r.exclude, true, inline(F, 'Any one word is enough to skip.'))}
<div class=tgl>${listRow(inline(F, 'Skip episodes I already have'), { sub: inline(F, 'Get each episode once, even when other qualities appear.'), acc: tg(r.episodesNewOnly) })}${listRow(inline(F, 'Start paused'), { sub: inline(F, 'Added torrents wait until you resume them.'), acc: tg(false) })}${listRow(inline(F, 'Rule is on'), { acc: tg(true) })}</div>
</div>${gesture()}`,
  };
}
