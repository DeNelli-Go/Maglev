#!/usr/bin/env node
// Admission vectors. The same fixture drives the Kotlin port.
// Needs Node 22.18+ (runs the TypeScript source directly via type stripping).

process.removeAllListeners('warning');

const fs = require('fs');
const path = require('path');

let failed = 0;
function check(name, cond, extra) {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failed++;
    console.error(`  FAIL ${name}${extra ? ` (${extra})` : ''}`);
  }
}

async function main() {
  const { admit, pendingNeedOf } = await import('../utils/admission.ts');
  const vectors = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'admission-vectors.json'), 'utf8'));
  check('at least 10 vectors', vectors.length >= 10, String(vectors.length));
  for (const v of vectors) {
    // A vector gives either a ready pendingNeed or the torrents and link downloads it is computed from.
    let pendingNeed = v.pendingNeed;
    if (pendingNeed === undefined) {
      const downloads = v.downloads.map((d) => ({
        state: d.state,
        pausedBy: d.pausedBy ?? null,
        size: d.size,
        downloaded: d.downloaded,
        error: d.errorCode ? { code: d.errorCode, httpStatus: d.httpStatus } : null,
        stream: d.stream ? {} : null,
      }));
      pendingNeed = pendingNeedOf(v.torrents, downloads);
      check(`${v.name}: pendingNeed is ${v.expectPendingNeed}`, pendingNeed === v.expectPendingNeed, String(pendingNeed));
    }
    const out = admit({
      freeBytes: v.freeBytes,
      pendingNeed,
      stagingFactor: v.stagingFactor,
      selectionBytes: v.selectionBytes,
    });
    check(`${v.name} -> ${v.expect}`, out.result === v.expect, `got ${out.result}, need ${out.need}, budget ${out.budget}`);
  }
  const one = admit({ freeBytes: 10 * 1024 ** 3, pendingNeed: 0, stagingFactor: 1, selectionBytes: 1024 ** 3 });
  check('budget is free - pending - 200 MB', one.budget === 10 * 1024 ** 3 - 200 * 1024 ** 2, String(one.budget));
  check('leftAfter is budget - need', one.leftAfter === one.budget - one.need, String(one.leftAfter));

  // Add-preview caption: the numbers must add up for a reader.
  const { admissionCaption } = await import('../utils/admissionCopy.ts');
  const MB = 1024 ** 2;
  const tight = admit({ freeBytes: 2252 * MB, pendingNeed: 1400 * MB, stagingFactor: 1, selectionBytes: 11 * MB });
  const cap = admissionCaption(tight, 1400 * MB, 1024 * MB);
  check('tight with pending downloads says "after your other downloads finish"', /free after your other downloads finish/.test(cap || ''), String(cap));
  check('tight caption names the pending need and the real reserve', /1\.4 GB still to come/.test(cap || '') && /1\.\d GB kept spare/.test(cap || ''), String(cap));
  const tightAlone = admit({ freeBytes: 1000 * MB, pendingNeed: 0, stagingFactor: 1, selectionBytes: 100 * MB });
  check('tight without pending downloads does not mention them', !/other downloads/.test(admissionCaption(tightAlone, 0, 500 * MB) || ''));
  // Doesn't fit: one number, the space to free, never a "free" figure (Maglev keeps part of the phone's free space,
  // so a "free" figure disagrees with Android's Settings). Seen on a phone: "Needs 123 MB, 242 MB free" refused a
  // 123 MB torrent, because the shown figure left out what the other downloads still needed.
  const no = admit({ freeBytes: 500 * MB, pendingNeed: 100 * MB, stagingFactor: 1, selectionBytes: 900 * MB });
  check('doesnt fit says how much to free and why', admissionCaption(no, 100 * MB, 500 * MB) === 'Free up 700 MB to download this. Your other downloads are using the rest.', String(admissionCaption(no, 100 * MB, 500 * MB)));
  const { noSpaceBody, shortfallBytes } = await import('../utils/admissionCopy.ts');
  const held = admit({ freeBytes: 2765 * MB, pendingNeed: 1400 * MB, stagingFactor: 1, selectionBytes: 1500 * MB });
  const heldBody = noSpaceBody(held, 1400 * MB);
  check('no-space body with other downloads: space to free, then the reason', heldBody === 'Free up 335 MB to download this. Your other downloads are using the rest.', heldBody);
  check('freeing the shortfall makes it fit', admit({ freeBytes: 2765 * MB + shortfallBytes(held), pendingNeed: 1400 * MB, stagingFactor: 1, selectionBytes: 1500 * MB }).result !== 'DoesntFit');
  const alone = admit({ freeBytes: 1000 * MB, pendingNeed: 0, stagingFactor: 1, selectionBytes: 900 * MB });
  const aloneBody = noSpaceBody(alone, 0);
  check('no-space body alone: only the space to free', aloneBody === 'Free up 100 MB to download this.', aloneBody);
  const hair = admit({ freeBytes: 1000 * MB, pendingNeed: 0, stagingFactor: 1, selectionBytes: 800 * MB + 1 });
  check('the shortfall rounds up to a whole MB', shortfallBytes(hair) === MB, String(shortfallBytes(hair)));
  check('no "free" figure in a no-space line', !/ free\b/.test(heldBody + aloneBody));
  // The app judges space with the storage rule's reserve, as the share card does (seen on a phone: the card asked
  // to free 4.4 GB and Add torrent 3.6 GB for the same torrent, 824 MiB apart).
  const { admissionFree } = await import('../utils/admission.ts');
  const GiB = 1024 * MB;
  check('admissionFree takes off the reserve admission does not keep (1 GiB cap less 200 MB)', admissionFree({ freeBytes: 3 * GiB, totalBytes: 231 * GiB }) === 3 * GiB - (GiB - 200 * MB));
  check('admissionFree on a small volume uses the 500 MiB floor', admissionFree({ freeBytes: 2 * GiB, totalBytes: 16 * GiB }) === 2 * GiB - 300 * MB);
  check('admissionFree never goes negative', admissionFree({ freeBytes: 500 * MB, totalBytes: 231 * GiB }) === 0);
  check('admissionFree uses the smaller of folder and SAF target', admissionFree({ freeBytes: 5 * GiB, targetFreeBytes: 2 * GiB, totalBytes: 16 * GiB }) === 2 * GiB - 300 * MB);
  for (const f of ['app/add-torrent.tsx', 'app/(tabs)/search.tsx', 'utils/useDownloadAdmission.ts', 'utils/assistant/toolRunner.ts']) {
    const src = fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
    check(`${f}: admission gets admissionFree, not the raw free space`, /admissionFree\(/.test(src) && !/admit\(\{\s*freeBytes: Math\.min\(/.test(src) && (!f.includes('toolRunner') || /admit\(\{ freeBytes: s\.usableBytes/.test(src)));
  }
  const feed = fs.readFileSync(path.join(__dirname, '..', 'modules/maglev-engine/android/src/main/java/com/maglev/engine/EngineHost.kt'), 'utf8');
  check('feed admission takes off the storage reserve too', /StorageGuard\.shareCardFree\(free, /.test(feed));
  const hook = fs.readFileSync(path.join(__dirname, '..', 'utils', 'useDownloadAdmission.ts'), 'utf8');
  check('the admission hook returns the no-space body', /noSpaceBody\(/.test(hook));
  for (const f of ['app/add-download.tsx', 'app/download-options.tsx', 'components/browser/FoundDownload.tsx', 'components/browser/StreamSheet.tsx', 'components/browser/BatchSheet.tsx']) {
    const src = fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
    check(`${f}: the space banner is NoSpaceBanner with the hook's answer, not the generic line`, /<NoSpaceBanner admission=\{space\}/.test(src) && !/notEnoughSpace\.body/.test(src));
  }
  // A browser sheet is a Modal: it closes before Free up space or the holding download opens, or they open under it.
  for (const f of ['components/browser/FoundDownload.tsx', 'components/browser/StreamSheet.tsx', 'components/browser/BatchSheet.tsx']) {
    const src = fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
    check(`${f}: the banner closes the sheet before it leaves`, /<NoSpaceBanner admission=\{space\} leave=\{\(go\) => \{ \w+\(\); afterSheetCloses\(go\); \}\}/.test(src));
  }
  const banner = fs.readFileSync(path.join(__dirname, '..', 'components', 'add', 'NoSpaceBanner.tsx'), 'utf8');
  check('the banner offers Check again, Free up space and the holding download', /spaceCheckCopy\.checkAgain/.test(banner) && /recheck\(\)/.test(banner) && /'\/free-space'/.test(banner) && /holder\.kind === 'torrent'/.test(banner));
  // Free space is read again: back in the app, back on the screen, and every few seconds while it doesn't fit.
  check('the hook reads free space again when the app comes back', /AppState\.addEventListener\('change'/.test(hook) && /s === 'active'/.test(hook));
  check('the hook reads free space again when the screen is focused', /useFocusEffect\(/.test(hook));
  check('the hook polls while the selection does not fit', /useSpaceRecheck\(active && doesntFit, recheck\)/.test(hook) && /SPACE_RECHECK_MS = 5000/.test(hook));
  const addTorrentSrc = fs.readFileSync(path.join(__dirname, '..', 'app', 'add-torrent.tsx'), 'utf8');
  check('Add torrent uses the same refresh', /useFreeSpace\(/.test(addTorrentSrc) && /useSpaceRecheck\(.*doesntFit, recheckSpace\)/.test(addTorrentSrc) && !/setFreeSpace/.test(addTorrentSrc));
  for (const f of ['components/browser/StreamSheet.tsx', 'app/download-options.tsx']) {
    const src = fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
    check(`${f}: a stream or site size is passed as an estimate`, /useDownloadAdmission\([^;]*\{ estimate: true \}\)/.test(src));
  }
  // An estimate larger than the whole volume is a bad playlist, not a file: unknown, never a refusal.
  const { usableEstimate, biggestPending } = await import('../utils/admission.ts');
  check('usableEstimate keeps a plausible estimate', usableEstimate(30 * MB, 221 * GiB) === 30 * MB);
  check('usableEstimate drops one larger than the volume', usableEstimate(400 * GiB, 221 * GiB) === null);
  check('usableEstimate drops zero, negative and NaN', usableEstimate(0, 221 * GiB) === null && usableEstimate(-1, 221 * GiB) === null && usableEstimate(NaN, 221 * GiB) === null);
  // The biggest holder is named, with what it still needs, by the same count as pendingNeedOf.
  const holders = biggestPending(
    [
      { id: 't1', name: 'Fedora ISO', finished: false, includedBytes: 2 * GiB, downloadedBytes: 100 * MB },
    ],
    [
      { id: 'd1', name: 'clip.mp4', state: 'downloading', size: 300 * MB, downloaded: 0 },
      { id: 'd2', name: 'Paused by me', state: 'paused', pausedBy: 'user', size: 50 * GiB, downloaded: 0 },
    ],
  );
  check('biggestPending names the largest holder, skipping a user-paused link', holders?.id === 't1' && holders.remaining === 2 * GiB - 100 * MB && holders.count === 2, JSON.stringify(holders));
  // A torrent the user paused holds nothing: the engine checks its resume for space and holds it as Storage full.
  const pausedTorrent = biggestPending([{ id: 't9', name: 'Paused torrent', finished: false, pausedBy: 'user', state: 'PAUSED', includedBytes: 3 * GiB, downloadedBytes: 0 }], []);
  check('a torrent the user paused holds no space', pausedTorrent === null, JSON.stringify(pausedTorrent));
  // Held by a rule it goes on by itself, so it still holds its room, and a Pause is not offered (it is not running).
  const ruleHeld = biggestPending([{ id: 't8', name: 'Held torrent', finished: false, pausedBy: 'storage_full', state: 'PAUSED', includedBytes: 3 * GiB, downloadedBytes: 0 }], []);
  check('a torrent held by a rule still holds its room and is not offered as "Pause it"', ruleHeld?.id === 't8' && ruleHeld.pausable === false, JSON.stringify(ruleHeld));
  // A running torrent can be paused, and pausing it gives its room back.
  const runningTorrent = biggestPending([{ id: 't7', name: 'Running torrent', finished: false, state: 'DOWNLOADING', includedBytes: 3 * GiB, downloadedBytes: 0 }], []);
  check('a running torrent holder can be paused', runningTorrent?.id === 't7' && runningTorrent.pausable === true, JSON.stringify(runningTorrent));
  check('biggestPending is null with nothing pending', biggestPending([], [{ id: 'd', name: 'x', state: 'finished', size: 5, downloaded: 5 }]) === null);
  const pend = 2 * GiB - 100 * MB + 300 * MB;
  const blocked = admit({ freeBytes: 2 * GiB, pendingNeed: pend, stagingFactor: 1, selectionBytes: 100 * MB });
  const named = noSpaceBody(blocked, pend, holders);
  check('no-space body names the holder and the others', /Fedora ISO needs 1\.9 GB more, and 1 other download needs 300 MB\./.test(named), named);
  check('no "Pause it" for a holder whose state does not say a Pause would stop it', !/Pause it/.test(named), named);
  const runningLink = { ...holders, kind: 'download', pausable: true };
  const namedLink = noSpaceBody(blocked, pend, runningLink);
  check('no-space body says pausing the holder makes room when it can be paused and that is enough', /Pause it to download this first\./.test(namedLink), namedLink);
  const tooBig = admit({ freeBytes: 2 * GiB, pendingNeed: pend, stagingFactor: 1, selectionBytes: 5 * GiB });
  check('no pause hint when pausing it would not be enough', !/Pause it/.test(noSpaceBody(tooBig, pend, runningLink)), noSpaceBody(tooBig, pend, runningLink));
  // The report this came from: 221 GB phone, 2.8 GB free, nothing pending, a 1-minute video (~30 MB) fits.
  const phone = admit({ freeBytes: admissionFree({ freeBytes: 2.8 * 1000 ** 3, totalBytes: 221 * 1000 ** 3 }), pendingNeed: 0, stagingFactor: 1, selectionBytes: 30 * MB });
  check('2.8 GB free on a 221 GB phone lets a 30 MB video in', phone.result !== 'DoesntFit', JSON.stringify(phone));
  check('the budget there is free less the 1 GiB guard reserve, once', phone.budget === Math.round(2.8 * 1000 ** 3) - GiB, String(phone.budget));
  // Admission counts link downloads: every caller must hand pendingNeedOf the downloads as well as the torrents.
  for (const f of ['app/add-torrent.tsx', 'app/(tabs)/search.tsx', 'components/transfers/lowSpace.ts', 'utils/useDownloadAdmission.ts', 'utils/assistant/toolRunner.ts']) {
    const src = fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
    const calls = [...src.matchAll(/pendingNeedOf\(([\s\S]*?)\)\s*;?\s*$/gm)];
    const real = src.split('\n').filter((l) => /pendingNeedOf\(/.test(l) && !/^\s*(import|\/\/|\*)/.test(l));
    check(`${f}: calls pendingNeedOf`, real.length > 0 && calls.length > 0);
    check(`${f}: pendingNeedOf gets the downloads`, /pendingNeedOf\([^;]*downloads[^;]*\)/.test(src.replace(/\n/g, ' ')), f);
  }
  const lowSpaceSrc = fs.readFileSync(path.join(__dirname, '..', 'components', 'transfers', 'lowSpace.ts'), 'utf8');
  check('lowSpaceWarning takes the downloads', /lowSpaceWarning\([^)]*downloads/.test(lowSpaceSrc.replace(/\n/g, ' ')));
  const idxSrc = fs.readFileSync(path.join(__dirname, '..', 'app', '(tabs)', 'index.tsx'), 'utf8');
  check('Transfers tab passes the downloads to lowSpaceWarning', /lowSpaceWarning\([^;]*downloads[^;]*\)/.test(idxSrc.replace(/\n/g, ' ')));
  check('fits has no caption', admissionCaption(admit({ freeBytes: 50 * 1024 ** 3, pendingNeed: 0, stagingFactor: 1, selectionBytes: MB }), 0, 500 * MB) === null);

  if (failed) {
    console.error(`\n${failed} failed`);
    process.exit(1);
  }
  console.log('\nadmission tests passed');
}
main();
