// The store frames, in the order the contact sheet shows them. A frame is content only; the layout
// is the same for all (render.mjs). Headline: two short lines, the second in lime. One plain sub-line.
//
//   screen    the app screen (screens/*.mjs), filled from data.json
//   key       CSS selectors of the element the lime callout enlarges, `scale` its zoom, `pad` dp around it
//             (one number, or [top, right, bottom, left])
//   chips     instead of a callout: labelled chips over the phone's top
//   pinned    the screen's key control sits at the bottom: render a shorter screen so it lands in the canvas
//   site      also write the bare 1080x2400 screen for the website under this id
//   board     instead of one screen and a callout: { look, phone, panels } (render.mjs renderBoard)
import * as core from './screens/core.mjs';
import * as more from './screens/more.mjs';
import * as settings from './screens/settings.mjs';
import { choices } from './lib/app.mjs';

export const FRAMES = [
  { id: 'any-link', l1: 'One app for', l2: 'any link', sub: 'Videos, posts, torrents, APKs, PDFs and images.', screen: core.transfersScreen, fade: 110, site: 'transfers' },
  { id: 'quality', l1: 'Pick quality,', l2: 'then save', sub: 'Choose the size, or save just the sound.', screen: core.qualityScreen, key: ['.rc.on'], scale: 1.25, pad: -1, site: 'quality' },
  { id: 'search', l1: 'Search torrents', l2: 'across many sites', sub: 'One search, every source in one list.', screen: core.searchScreen, key: ['#list .row'], scale: 1.25, site: 'search' },
  { id: 'browser', l1: 'Save videos from', l2: 'any page', sub: 'Play it, then save it from the tray.', screen: core.browserScreen, key: ['.hint', '.overlay .btn'], scale: 2.0, pad: 10, bg: '#0F1012', r: 14, pinned: true },
  { id: 'subtitles', l1: 'Subtitles in', l2: 'one tap', sub: 'Results from several sources, best match first.', screen: core.subtitlesScreen, key: ['.srow.on'], scale: 1.25, pad: -1, pinned: true, lift: 22, site: 'subtitles' },
  { id: 'ad-blocker', l1: 'Browse without', l2: 'the ads', sub: 'Ads and trackers stop before they load.', screen: more.adblockScreen, key: ['.sect', '.adrow'], scale: 1.12, pad: [-8, 4, 4, 4], bg: '#0D1117', pinned: true, lift: 14, site: 'ad-blocker' },
  { id: 'boost', l1: 'Faster downloads', l2: 'with Boost mode', sub: 'Wi-Fi and mobile data together, with a daily limit.', screen: more.boostScreen, key: ['.boost'], scale: 1.15, site: 'boost' },
  // Board frames: a whole phone and, beside it, real settings cards in the same look (render.mjs renderBoard).
  {
    id: 'customize', l1: 'Make it', l2: 'yours',
    sub: `${choices.modes} themes, ${choices.accents} accents, ${choices.fonts} fonts, ${choices.appIcons} app icons.`,
    board: {
      look: { mode: 'light', accent: 'pink', font: 'retro' },
      phone: core.transfersScreen,
      panels: [settings.modePanel, settings.accentPanel, settings.fontPanel, (L) => settings.appIconPanel(L), (L) => settings.transfersLookPanel(L, { lines: 1 })],
    },
  },
  {
    id: 'rules', l1: 'Set it up', l2: 'your way',
    sub: 'Wi-Fi only, schedules, speed limits and more.',
    board: {
      phone: settings.settingsTabScreen,
      panels: [settings.networkPanel, (L) => settings.speedPanel(L), settings.schedulePanel, settings.powerPanel, settings.autoDownloadPanel, settings.sortByTypePanel],
    },
  },
];

/**
 * Screens the website still shows that are no longer store frames. A full run writes their bare screens
 * (store/render/out/screens/<site>.png) so site/build/content.json keeps finding them.
 */
export const SITE_ONLY = [
  { id: 'feeds', site: 'feeds', screen: core.feedsScreen },
  { id: 'photos', site: 'photos', screen: more.photosScreen },
  { id: 'share-download', site: 'share-download', screen: more.shareScreen },
];

/**
 * fastlane phoneScreenshots 1.png..8.png: the first impression first. Customise stays on the website and README.
 */
export const FASTLANE = ['any-link', 'quality', 'browser', 'ad-blocker', 'boost', 'search', 'subtitles', 'rules'];

/** Bare screens the website shows (store/render/out/screens/<id>.png). */
export const SITE = Object.fromEntries([...FRAMES, ...SITE_ONLY].filter((f) => f.site).map((f) => [f.id, f.site]));
