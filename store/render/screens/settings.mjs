// Settings screens: Appearance (font style, accent) and a feed auto-download rule.
// Layout numbers name the component they come from.
import { copy, accents, fontStyles, icon, inline } from '../lib/app.mjs';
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

/** Settings > Appearance (app/settings/interface.tsx), scrolled `scroll` dp down: Mode, Accent, Font. */
export function appearanceScreen(D) {
  const F = 'app/settings/interface.tsx';
  const A = D.appearance;
  const modes = ['OLED', 'Dim', 'Light', 'System'].map((m) => inline(F, m));
  const ACCENTS = [['lime', 'Lime'], ['cyan', 'Cyan'], ['pink', 'Pink'], ['orange', 'Orange'], ['violet', 'Violet'], ['blue', 'Blue'], ['amber', 'Amber'], ['mint', 'Mint']];
  // The icon beside each font style (interface.tsx FONT_ICONS).
  inline(F, "{ clean: 'interface', retro: 'grid', mono: 'file' }");
  const FONT_ICONS = { clean: 'interface', retro: 'grid', mono: 'file' };
  // A font style's sample line is drawn in that style's own mono font (constants/fontStyles.ts).
  const sampleFont = (v) => (fontStyles.fontFamilies[v].mono === fontStyles.FONT_NAMES.spaceMono ? "400 12px/17px 'Space Mono'" : '500 12px/17px Inter');
  const FC = copy.fontStyleCopy;
  return {
    css: `${SETTINGS_CSS}
/* components/ui/SegmentedControl.tsx: 44 high, padding 3, gap 3, radius 10; segment radius 7, label bodyStrong 13 */
.segc{display:flex;height:44px;padding:3px;gap:3px;border-radius:10px;background:var(--surface);border:1px solid var(--border)}
.segc span{flex:1;display:flex;align-items:center;justify-content:center;border-radius:7px;font-weight:600;font-size:13px;color:var(--muted)}
.segc span.on{background:var(--accent);color:var(--on-accent)}
/* interface.tsx swatches: two rows of four, rowGap 12; ring 44, border 2, radius 12; swatch 34, radius 8; label 12 */
.swatches{display:flex;flex-wrap:wrap;row-gap:12px}.sw{width:25%;display:flex;flex-direction:column;align-items:center;gap:4px}
.ring{width:44px;height:44px;border-radius:12px;border:2px solid transparent;display:flex;align-items:center;justify-content:center}.ring.on{border-color:var(--text)}
.ring b{width:34px;height:34px;border-radius:8px;display:flex;align-items:center;justify-content:center;color:var(--on-accent)}
.sw .n{font-size:12px;color:var(--muted)}.sw .n.on{color:var(--text)}
.fonts{display:flex;flex-direction:column;gap:8px}.rc .rd{white-space:pre-line}.rc .smp{color:var(--text)}`,
    body: `${statusBar()}${header(inline(F, 'Appearance'))}<div class=page><div class=pin style="top:-${A.scroll}px"><div class=scard>
<div class=block><div class=lab>${inline(F, 'Mode')}</div><div class=segc>${modes.map((m, i) => `<span class="${i === 0 ? 'on' : ''}">${m}</span>`).join('')}</div><div class=capt>${inline(F, "System follows your phone's dark or light setting.")}</div></div>
<div class="block ablock"><div class=lab>${inline(F, 'Accent')}</div><div class=swatches>${ACCENTS.map(([k, l]) => `<div class=sw><div class="ring${k === A.accent ? ' on' : ''}"><b style="background:${accents[k].bright}">${k === A.accent ? icon('check', 16) : ''}</b></div><div class="n${k === A.accent ? ' on' : ''}">${inline(F, l)}</div></div>`).join('')}</div></div>
<div class=block><div class=lab>${FC.label}</div><div class=fonts>${FC.options.map((o) => `<div class="rc${o.value === A.font ? ' on' : ''}"><div class=ibox>${icon(FONT_ICONS[o.value], 20)}</div><div class=main><div class=rt>${o.title}</div><div class=rd>${esc(o.description)}
<span class=smp style="font:${sampleFont(o.value)}">${FC.sampleName} · ${FC.sampleSize}</span></div></div><div class=radio></div></div>`).join('')}</div><div class=capt>${FC.hint}</div></div>
</div></div></div>${gesture()}`,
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
