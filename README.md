<div align="center">

<img src="assets/brand/readme-header.svg" alt="Maglev, an open-source Android app that downloads videos, files and torrents" width="100%">

<p>
  <a href="#download"><strong>Download</strong></a> &middot;
  <a href="#screenshots"><strong>Screenshots</strong></a> &middot;
  <a href="#features"><strong>Features</strong></a> &middot;
  <a href="#comparison"><strong>Compare</strong></a> &middot;
  <a href="#sponsor"><strong>Sponsor</strong></a> &middot;
  <a href="#faq"><strong>FAQ</strong></a> &middot;
  <a href="#building-from-source"><strong>Build</strong></a>
</p>

<h3>Download YouTube, Instagram, and X videos, web files, magnets, and torrents on Android. Free, open source, no ads.</h3>

<p>
  <a href="https://github.com/Kaos599/Maglev/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/Kaos599/Maglev/ci.yml?style=flat-square&label=CI&labelColor=05070A"></a>
  <a href="https://github.com/Kaos599/Maglev/releases/latest"><img alt="Release" src="https://img.shields.io/github/v/release/Kaos599/Maglev?include_prereleases&style=flat-square&label=release&labelColor=05070A&color=CCFF00"></a>
  <a href="https://github.com/Kaos599/Maglev/releases"><img alt="Downloads" src="https://img.shields.io/github/downloads/Kaos599/Maglev/total?style=flat-square&label=downloads&labelColor=05070A&color=CCFF00"></a>
  <img alt="Android 7+" src="https://img.shields.io/badge/Android-7%2B-00E5FF?style=flat-square&labelColor=05070A">
  <img alt="Engine: Rust + librqbit" src="https://img.shields.io/badge/engine-Rust%20%C2%B7%20librqbit-E8ECEF?style=flat-square&labelColor=05070A">
  <a href="LICENSE"><img alt="Licence: GPL-3.0" src="https://img.shields.io/badge/license-GPL--3.0-E8ECEF?style=flat-square&labelColor=05070A"></a>
  <a href="https://github.com/sponsors/Kaos599"><img alt="Sponsor on GitHub" src="https://img.shields.io/badge/Sponsor-GitHub-CCFF00?style=flat-square&logo=githubsponsors&logoColor=CCFF00&labelColor=05070A"></a>
</p>

<p>
  <a href="https://github.com/Kaos599/Maglev/releases"><img src="https://raw.githubusercontent.com/machiav3lli/oandbackupx/034b226cea5c1b30eb4f6a6f313e4dadcbb0ece4/badge_github.png" alt="Download the Maglev APK from GitHub" height="68"></a>
  <a href="https://apps.obtainium.imranr.dev/redirect?r=obtainium://add/https://github.com/Kaos599/Maglev"><img src="https://raw.githubusercontent.com/ImranR98/Obtainium/main/assets/graphics/badge_obtainium.png" alt="Add Maglev to Obtainium for automatic updates" height="68"></a>
  <a href="https://rookieenough.github.io/Orion-Data/redirect.html?id=maglev"><img src="assets/readme/orion-badge.png" alt="Get Maglev on Orion Store" height="68"></a>
</p>

</div>

## Screenshots

<div align="center">
  <img src="store/images/canon/any-link.png" alt="The downloads list with a video, a torrent, a post photo, an APK and a PDF together" width="31%">
  <img src="store/images/canon/quality.png" alt="Picking a video quality or audio only, with each file size" width="31%">
  <img src="store/images/canon/search.png" alt="One torrent search across many sites" width="31%">
</div>
<div align="center">
  <img src="store/images/canon/browser.png" alt="The built-in browser saving a video from a page" width="31%">
  <img src="store/images/canon/subtitles.png" alt="Subtitles for a video, best match first" width="31%">
  <img src="store/images/canon/ad-blocker.png" alt="The browser blocking ads, with a switch for one site" width="31%">
</div>
<div align="center">
  <img src="store/images/canon/boost.png" alt="Boost mode using Wi-Fi and mobile data together" width="31%">
  <img src="store/images/canon/customize.png" alt="Make it yours: light or dark, accent colours, font styles, and settings like Wi-Fi only, schedules and auto-download" width="31%">
  <img src="store/images/canon/stats.png" alt="Stats: what you downloaded this week, drawn as a pixel city and a train" width="31%">
</div>

<p align="center"><sub>Film still: <em>Big Buck Bunny</em> © Blender Foundation, CC BY 3.0.</sub></p>

## Download

Needs Android 7.0 or later. Not sure which one? Take the first. You can also see [all releases](https://github.com/Kaos599/Maglev/releases) or let [harshdayal.dev/maglev](https://harshdayal.dev/maglev) pick for your phone.

| APK | For | Link |
| --- | --- | --- |
| `Maglev-v1.6-arm64-v8a.apk` | Most phones (recommended) | [Download](https://github.com/Kaos599/Maglev/releases/download/v1.6/Maglev-v1.6-arm64-v8a.apk) |
| `Maglev-v1.6-armeabi-v7a.apk` | Older 32-bit phones | [Download](https://github.com/Kaos599/Maglev/releases/download/v1.6/Maglev-v1.6-armeabi-v7a.apk) |
| `Maglev-v1.6-x86_64.apk` | Emulators and Chromebooks | [Download](https://github.com/Kaos599/Maglev/releases/download/v1.6/Maglev-v1.6-x86_64.apk) |
| `Maglev-v1.6-universal.apk` | Any device | [Download](https://github.com/Kaos599/Maglev/releases/download/v1.6/Maglev-v1.6-universal.apk) |

<details>
<summary>Verify APK signature and SHA-256 checksums</summary>

Every release APK is built by GitHub Actions and signed with the same key. Its SHA-256 certificate fingerprint is:

```
c8e15bd47fb39fb2248d8b501a677e61be564d52ba535e31a1608564e35df3c4
```

Run `apksigner verify --print-certs <file.apk>` and match the `SHA-256 digest` line against that fingerprint. Each release also includes a [`SHA256SUMS`](https://github.com/Kaos599/Maglev/releases/download/v1.6/SHA256SUMS) file:

```bash
sha256sum -c --ignore-missing SHA256SUMS
```

On Windows, compare `Get-FileHash <file> -Algorithm SHA256` against `SHA256SUMS`.

</details>

## Features

**Videos and photos**
- Share or paste a link from YouTube, Instagram, X, TikTok and many more sites.
- Pick a quality, or save the sound only as MP3, M4A or Opus.
- Save the photos of a post from Instagram, X, Bluesky, Pinterest, Tumblr or Flickr.
- Maglev shows up under **Open with** for any web link.

**Torrents**
- Open magnet links and torrent files, and pick only the files you want.
- Watch a video while it is still downloading.
- Search many public torrent sites from one box.
- Follow RSS feeds and get new episodes on their own.

**Files and streams**
- Download any file link in parts at the same time, and pause or resume whenever you like.
- When a link runs out, swap in a new one and carry on.
- Save a video stream from a web page as one file, usually MP4.

**Browser**
- A built-in browser that blocks ads, trackers and pop-ups. Turn blocking off for one site if it breaks.
- Play a video on any page, then save it.

**Everything else**
- Find subtitles for your videos in one tap, from many free sources.
- Boost mode uses Wi-Fi and mobile data together, with a mobile data limit. Off until you turn it on.
- Download only on Wi-Fi or while charging, set speed limits and schedules.
- Keeps downloading with the screen off.
- Back up your settings and downloads to one file.
- Optional: send torrents to your own debrid account (experimental), or ask the assistant with your own AI key.
- Dark, dim and light themes, with three font styles.

Want the details? Read [How Maglev works](handbook/README.md).

## Comparison

All 10 apps, with sources, are on the [comparison page](https://harshdayal.dev/maglev/compare).

| | Maglev | Seal / YTDLnis | 1DM+ / ADM | LibreTorrent / Flud |
| --- | --- | --- | --- | --- |
| Torrents and magnets | Yes | No | Yes | Yes |
| File links | Yes | No | Yes | No |
| Video sites | Yes | Yes | No | No |
| Ad-blocking browser that saves streams | Yes | No | Partly (1DM+) | No |
| Torrent search across many sites | Yes | No | No | No |
| Subtitle search for saved videos | Yes | Site subtitles only | No | No |
| Open source | Yes | Yes | No | LibreTorrent only |
| No ads | Yes | Yes | 1DM+ only | LibreTorrent only |

Pick **Seal or YTDLnis** if you only want video sites and their editing tools. Pick **LibreTorrent** if you only want torrents. Pick **Maglev** if you want videos, files and torrents in one app. Side by side: [Seal](https://harshdayal.dev/maglev/seal-alternative) · [YTDLnis](https://harshdayal.dev/maglev/ytdlnis-alternative) · [1DM+](https://harshdayal.dev/maglev/1dm-alternative) · [ADM](https://harshdayal.dev/maglev/adm-alternative) · [LibreTorrent](https://harshdayal.dev/maglev/libretorrent-alternative) · [Flud](https://harshdayal.dev/maglev/flud-alternative).

## Sponsor

Hi, I'm Harsh. I try to make apps my 12-year-old self would use and love. Maglev is free, open source and has no ads. If it has earned a spot on your phone, you can chip in here:

<p align="center">
  <a href="https://github.com/sponsors/Kaos599"><img src="assets/readme/support-btn-github.svg" alt="Sponsor on GitHub: monthly or one-time" width="312"></a><br>
  <a href="https://ko-fi.com/kaos599"><img src="assets/readme/support-kofi.svg" alt="Scan to tip on Ko-fi, or open ko-fi.com/kaos599" width="312"></a><img src="assets/readme/support-upi.svg" alt="Pay with any UPI app: scan the code or use dayal.28@superyes" width="312">
</p>
<p align="center">Ko-fi: <a href="https://ko-fi.com/kaos599">ko-fi.com/kaos599</a><br>UPI ID: <code>dayal.28@superyes</code></p>

## FAQ

<details>
<summary><strong>Can Maglev download YouTube, Instagram and X videos?</strong></summary>

Yes. Share or paste the link and pick a quality. Maglev keeps its video site support up to date on its own. Videos behind a sign-in may ask you to sign in, and live streams or copy-protected videos can't be saved.

</details>

<details>
<summary><strong>Can Maglev save photos?</strong></summary>

Yes, from Instagram, X, Bluesky, Pinterest, Tumblr and Flickr posts. Share the post and pick **Photo**. If Instagram asks for an account, sign in to Instagram in Maglev's browser and try again.

</details>

<details>
<summary><strong>Can Maglev download torrents and magnet links?</strong></summary>

Yes. Open a magnet link or a torrent file, pick the files, and it downloads in the background.

</details>

<details>
<summary><strong>Can Maglev find subtitles?</strong></summary>

Yes. Tap **Find subtitles** on a finished video. Maglev saves the subtitle file next to the video.

</details>

<details>
<summary><strong>How is Maglev different from Seal, YTDLnis or 1DM?</strong></summary>

Seal and YTDLnis are for video sites only. 1DM+ is closed source. Maglev does videos, files and torrents in one free, open-source app. See the [comparison](#comparison).

</details>

<details>
<summary><strong>Does Maglev have ads or tracking?</strong></summary>

No. No ads, no analytics, no account.

</details>

<details>
<summary><strong>Can I move to a new phone?</strong></summary>

Yes. Make a backup in **Settings → Backup and restore**, then restore it on the new phone. API keys are never put in the backup.

</details>

<details>
<summary><strong>Which Android versions work?</strong></summary>

Android 7.0 and later.

</details>

## Building from source

You need Node 22, the Android SDK and a phone or emulator. Rust is not needed: CI builds the engine on every push.

```bash
git clone https://github.com/Kaos599/Maglev.git && cd Maglev
npm install --legacy-peer-deps
npx expo run:android
```

<details>
<summary>Real engine and tests</summary>

Debug builds use a stand-in engine until the native library is there. For the real one, unpack a `jniLibs-<abi>` artifact from CI into `modules/maglev-engine/android/src/main/jniLibs/`. Maglev has its own native module, so it needs a development build (`expo run:android`), not Expo Go.

```bash
npm run check            # every check, one line each
```

</details>

## Community

Questions, tips and show-and-tell live on Reddit at [r/MaglevDownloader](https://www.reddit.com/r/MaglevDownloader/), also in **Settings → About → Reddit community**.

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md), the [handbook](handbook/README.md) and [DESIGN.md](DESIGN.md) before opening a pull request. Report bugs from **About → Report a bug** or the [bug form](https://github.com/Kaos599/Maglev/issues/new?template=bug.yml), and security issues through [Security Advisories](https://github.com/Kaos599/Maglev/security/advisories/new) ([SECURITY.md](SECURITY.md)). Everyone follows the [Code of Conduct](CODE_OF_CONDUCT.md).

## Disclaimer

Maglev does not host, store or share any content. Search asks public torrent sites. The browser talks only to the sites you open and to the sites its filter lists come from (for example easylist.to, ublockorigin.github.io, filters.adtidy.org, malware-filter.gitlab.io, GitHub and cdn.jsdelivr.net), and it sends the Global Privacy Control signal. The assistant sends your messages only to the AI provider you pick, and only when you use it. A custom search engine gets your search words when you use it. If you set up OpenSubtitles.com, it gets the file names and a 64 KB fingerprint of finished videos, your API key, and your username only if you sign in (the password is never saved).

## Credits

- [librqbit](https://github.com/ikatson/rqbit) (Apache-2.0) for the Rust torrent engine ([`MAGLEV_PATCH.md`](native/maglev-core/vendor/librqbit/MAGLEV_PATCH.md))
- [yt-dlp](https://github.com/yt-dlp/yt-dlp) for video site extraction
- [Bazarr+](https://github.com/LavX/bazarr-provider-catalog) (MIT) for subtitle provider ports
- [Pixelarticons](https://github.com/halfmage/pixelarticons) (MIT) for icons
- [adblock-rust](https://github.com/brave/adblock-rust) (MPL-2.0) for the browser's filter engine
- [EasyList and EasyPrivacy](https://easylist.to/) (GPL-3.0) and [uBlock Origin's lists](https://github.com/uBlockOrigin/uAssets) (GPL-3.0), bundled by `node scripts/build-filter-lists.js`
- [HaGeZi's DNS blocklists](https://github.com/hagezi/dns-blocklists) (GPL-3.0), the Multi Pro list, bundled by the same script
- [StevenBlack/hosts](https://github.com/StevenBlack/hosts) (MIT), an optional filter list, off by default

## Licence

GPL-3.0 ([LICENSE](LICENSE)).

## Star History

<a href="https://www.star-history.com/?repos=kaos599%2Fmaglev&type=date&legend=bottom-right">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=kaos599/maglev&type=date&theme=dark&legend=bottom-right" />
   <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=kaos599/maglev&type=date&legend=bottom-right" />
   <img alt="Star History Chart" src="https://api.star-history.com/chart?repos=kaos599/maglev&type=date&legend=bottom-right" />
 </picture>
</a>

<div align="right">
  <a href="#top">Back to top &uarr;</a>
</div>
