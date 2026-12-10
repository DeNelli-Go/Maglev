#!/usr/bin/env bash
# Replays the ways other apps hand a link to the share card, as each app really sends it, and checks what the card does.
# One row per known hand-off. When a report's "Copy details" shows a new shape, add it here as a row.
#
# Usage:
#   scripts/device/test-share-handoffs.sh [--serial SERIAL] [--package com.maglev|com.maglev.pr]
#
# Before running: Settings > "Add without asking" off, so a card row shows the card instead of adding a download.
# The script only starts the card and presses Back. It never taps Download, so nothing is added.
#
# Expected results:
#   link    the card is on screen and found the link (a file or page card)
#   nolink  the card is on screen saying "No link in what you shared", with Copy details: nothing usable was sent
#   closed  the card closed without showing anything; allowed only for a maglev:// route Maglev can't read
#   app     the card handed the link to Maglev itself (Open with on a page: it opens in Maglev's browser)
#
# Exit codes: 0 pass, 1 a row failed, 2 usage or adb problem.
set -euo pipefail

PKG="com.maglev"
SERIAL=""

while [ $# -gt 0 ]; do
  case "$1" in
    --serial) SERIAL="$2"; shift 2 ;;
    --package) PKG="$2"; shift 2 ;;
    -h|--help) sed -n '2,15p' "$0"; exit 0 ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done

command -v adb >/dev/null 2>&1 || { echo "adb not found on PATH" >&2; exit 2; }
ADB=(adb)
[ -n "$SERIAL" ] && ADB=(adb -s "$SERIAL")
"${ADB[@]}" get-state >/dev/null 2>&1 || { echo "No device found (adb get-state failed)" >&2; exit 2; }

CARD="$PKG/com.maglev.engine.share.QuickShareActivity"
FAILED=0

# adb shell joins its arguments and the phone's shell splits them again at spaces, so "Get it here https://…" arrived
# as "Get". Every command goes to the phone as one string with each argument quoted.
on_phone() {
  "${ADB[@]}" shell "$(printf '%q ' "$@")"
}

card_on_screen() {
  "${ADB[@]}" shell dumpsys activity activities | grep -E 'topResumedActivity|mResumedActivity' | grep -q 'QuickShareActivity'
}

app_on_screen() {
  "${ADB[@]}" shell dumpsys activity activities | grep -E 'topResumedActivity|mResumedActivity' | grep -qE "$PKG/[A-Za-z.]*MainActivity"
}

# row <name> <expected: link|nolink|closed|app> <am start arguments...>
# ROW_TARGET (default the card) names the component, so a row can go through the Open with alias.
row() {
  local name="$1" expect="$2"
  shift 2
  local since
  since="$(on_phone date '+%m-%d %H:%M:%S.000' | tr -d '\r')"
  on_phone am start -W -n "${ROW_TARGET:-$CARD}" "$@" >/dev/null 2>&1 || true
  sleep 2
  local log
  log="$("${ADB[@]}" logcat -d -T "$since" -s 'MaglevShare:*' 2>/dev/null | grep -v '^-' || true)"
  local got="closed"
  if card_on_screen; then
    # The card logs "No link in a hand-off" when it found nothing; otherwise it found the link.
    if echo "$log" | grep -q 'No link in a hand-off'; then got="nolink"; else got="link"; fi
  elif app_on_screen; then
    got="app"
  fi
  if [ "$got" = "$expect" ]; then
    echo "PASS  $name ($got)"
  else
    echo "FAIL  $name: expected $expect, got $got"
    [ -n "$log" ] && echo "$log" | tail -n 6 | sed 's/^/        /'
    FAILED=$((FAILED + 1))
  fi
  # Home and a force-stop between rows, so a card or a read left over from this row never answers the next one.
  on_phone input keyevent KEYCODE_HOME
  on_phone am force-stop "$PKG" >/dev/null 2>&1 || true
  sleep 1
}

APK_URL="https://github.com/Kaos599/Maglev/releases/download/v1.1.1/Maglev-v1.1.1-arm64-v8a.apk"

# Soul Browser (issues #162, #309): addressed to the card by name, no action, the link as data, a mime type.
row "Soul Browser, APK"            link -d "$APK_URL" -t application/vnd.android.package-archive
row "Soul Browser, octet-stream"   link -d "https://example.com/download?id=5" -t application/octet-stream
# Firefox and android-components browsers (issue #171): a typed BROWSABLE VIEW.
row "Firefox, typed VIEW"          link -a android.intent.action.VIEW -c android.intent.category.BROWSABLE -d "https://example.com/file.zip" -t application/zip
# Kiwi and its forks (issue #89): a VIEW with no type, a file path.
row "Kiwi, untyped VIEW"           link -a android.intent.action.VIEW -d "https://example.com/files/file.rar"
# Chrome and most apps: Share as text.
row "Share, text"                  link -a android.intent.action.SEND -t text/plain --es android.intent.extra.TEXT "Get it here https://example.com/file.zip"
# Text-selection menu: Download with Maglev.
row "Text selection"               link -a android.intent.action.PROCESS_TEXT -t text/plain --es android.intent.extra.PROCESS_TEXT "https://example.com/file.zip"
# Nothing usable: the "No link" card with Copy details, never a silent close.
# Cloud share links: the card reads them to the file behind (a file card). A folder, a private or a deleted file shows the
# engine's words (as Add a link does) with Paste another link and Close, never "Couldn't check" or a video read.
row "Drive app, share link"         link -a android.intent.action.SEND -t text/plain --es android.intent.extra.TEXT "https://drive.google.com/file/d/1cKSdgtWrPgvEsBGmjWALOH33taGyVXKb/view?usp=sharing"
row "Drive, large file VIEW"        link -a android.intent.action.VIEW -d "https://drive.google.com/uc?id=1l_5RK28JRL19wpT22B-DY9We3TVXnnQQ"
row "Drive folder, share"           link -a android.intent.action.SEND -t text/plain --es android.intent.extra.TEXT "https://drive.google.com/drive/folders/15uNXeRBIhVvZJIhL4yTw4IsStMhUaaxl?usp=sharing"
row "MediaFire, share"              link -a android.intent.action.SEND -t text/plain --es android.intent.extra.TEXT "https://www.mediafire.com/file/k4makp2pk726bmb/Fonts.zip/file"
row "OneDrive app, 1drv.ms"         link -a android.intent.action.SEND -t text/plain --es android.intent.extra.TEXT "https://1drv.ms/u/s!AkSxI62eEcpbiHLweuem6riY6lVK"
row "OneDrive folder, 1drv.ms/f"    link -a android.intent.action.SEND -t text/plain --es android.intent.extra.TEXT "https://1drv.ms/f/s!AkSxI62eEcpbgQB3Zx9d4yXQnOqR"
row "OneDrive, onedrive.live.com"   link -a android.intent.action.SEND -t text/plain --es android.intent.extra.TEXT "https://onedrive.live.com/?cid=5BCA119EADB1A44B&resid=5BCA119EADB1A44B%21114&authkey=!AKy"
row "MediaFire folder, share"       link -a android.intent.action.SEND -t text/plain --es android.intent.extra.TEXT "https://www.mediafire.com/folder/abc123def4567/Fonts"
row "Drive folder, VIEW"            link -a android.intent.action.VIEW -d "https://drive.google.com/drive/folders/15uNXeRBIhVvZJIhL4yTw4IsStMhUaaxl"
row "SharePoint, share"             link -a android.intent.action.SEND -t text/plain --es android.intent.extra.TEXT "https://ucsdcloud-my.sharepoint.com/:u:/g/personal/h3dong_ucsd_edu/EZLHzG70AUlLrq3dOPLno3YBORq8ISaJf4UOCbdnKS_CgA?e=fxDPVK"
row "No action, no data"           nolink
# A page on a site that isn't on the video list: the card asks the server, then looks for a video with yt-dlp.
row "Share, page on an unlisted site" link -a android.intent.action.SEND -t text/plain --es android.intent.extra.TEXT "https://www.dailymotion.com/video/x8j3n0a"
# Music sites: the card opens on Audio; an album or set offers Choose videos.
row "Share, SoundCloud track"       link -a android.intent.action.SEND -t text/plain --es android.intent.extra.TEXT "https://soundcloud.com/ethmusic/lostin-powers-she-so-heavy?si=abc&utm_source=clipboard"
row "Share, SoundCloud short link"  link -a android.intent.action.SEND -t text/plain --es android.intent.extra.TEXT "https://on.soundcloud.com/AbCd123"
row "Share, YouTube Music song"     link -a android.intent.action.SEND -t text/plain --es android.intent.extra.TEXT "https://music.youtube.com/watch?v=MgNrAu2pzNs&si=x"
row "Share, YouTube Music album"    link -a android.intent.action.SEND -t text/plain --es android.intent.extra.TEXT "https://music.youtube.com/browse/MPREb_gTAcphH99wE"
# Open with (the browser alias): a song waits on the card for a tap; any other page opens in Maglev's browser, no card.
ROW_TARGET="$PKG/com.maglev.OpenWebLink" row "Open with, SoundCloud track" link -a android.intent.action.VIEW -d "https://soundcloud.com/ethmusic/lostin-powers-she-so-heavy"
ROW_TARGET="$PKG/com.maglev.OpenWebLink" row "Open with, unlisted page"    app -a android.intent.action.VIEW -d "https://www.dailymotion.com/video/x8j3n0a"
# A cloud share link through Open with (chat and mail apps): the card asks the engine (a file card or the host's words),
# never Maglev's browser. A tapped link from a web page (BROWSABLE) shows the page card and sends nothing until a tap.
ROW_TARGET="$PKG/com.maglev.OpenWebLink" row "Open with, Drive share link"  link -a android.intent.action.VIEW -d "https://drive.google.com/file/d/1cKSdgtWrPgvEsBGmjWALOH33taGyVXKb/view?usp=sharing"
ROW_TARGET="$PKG/com.maglev.OpenWebLink" row "Open with, MediaFire"         link -a android.intent.action.VIEW -d "https://www.mediafire.com/file/k4makp2pk726bmb/Fonts.zip/file"
ROW_TARGET="$PKG/com.maglev.OpenWebLink" row "Open with, OneDrive folder"   link -a android.intent.action.VIEW -d "https://1drv.ms/f/s!AkSxI62eEcpbgQB3Zx9d4yXQnOqR"
row "Drive share link, BROWSABLE VIEW" link -a android.intent.action.VIEW -c android.intent.category.BROWSABLE -d "https://drive.google.com/file/d/1cKSdgtWrPgvEsBGmjWALOH33taGyVXKb/view?usp=sharing"
row "OneDrive link, BROWSABLE VIEW"    link -a android.intent.action.VIEW -c android.intent.category.BROWSABLE -d "https://1drv.ms/u/s!AkSxI62eEcpbiHLweuem6riY6lVK"
# A maglev:// route Maglev can't read: the only hand-off allowed to close silently.
row "Unreadable maglev:// route"   closed -d "maglev://not-a-route"

if [ "$FAILED" -gt 0 ]; then
  echo "$FAILED row(s) failed"
  exit 1
fi
echo "every hand-off behaved"
