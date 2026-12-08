package com.maglev.engine.browser

import android.webkit.JavascriptInterface
import org.json.JSONObject

/** One thing the injected page script found. [type] is `video`, `audio`, `image`, `meta-image`, `meta-video` or `link`. */
data class ScanEntry(val url: String, val type: String, val width: Int, val height: Int)

/** What one report from the page holds. */
data class ScanReport(val entries: List<ScanEntry>, val eme: Boolean, val blob: Boolean, val userAgent: String? = null)

/**
 * The page scan: the script we inject and the parser for what it sends back.
 * Everything the page sends is untrusted: [parse] checks the nonce, the size and every field.
 */
object PageScan {
    /** The only name the page sees. The bridge has one method. */
    const val BRIDGE_NAME = "MaglevScan"
    const val MAX_REPORT_CHARS = 256 * 1024
    const val MAX_ENTRIES = 300
    const val MAX_URL_CHARS = 2048
    const val MAX_UA_CHARS = 512
    private val types = setOf("video", "audio", "image", "meta-image", "meta-video", "link")

    /**
     * Installs the scan: finds media, large images, og tags and file links; reports on DOM changes at most once a
     * second; wraps `navigator.requestMediaKeySystemAccess` to report DRM once. Placeholder `%NONCE%` is replaced per
     * page load. Running it again with the same nonce only triggers a rescan. Injected into the main frame only
     * (`evaluateJavascript` runs there).
     */
    private val SCAN_JS = """
(function(){
  var B = window.MaglevScan, N = "%NONCE%";
  if (!B) return;
  if (window.__maglevN === N) { if (window.__maglevScanNow) window.__maglevScanNow(false); return; }
  window.__maglevN = N;
  var sent = {}, count = 0, MAX = 500, timer = 0, last = 0, emeSent = false, blobSeen = false, blobSent = false;
  var FILE = /\.(pdf|epub|mobi|djvu|docx?|xlsx?|pptx?|od[tsp]|txt|rtf|csv|md|zip|rar|7z|tar|gz|bz2|xz|iso|apk|exe|msi|dmg|bat|cmd|scr|torrent|srt|vtt|ass|mp4|m4v|webm|mkv|mov|avi|mp3|m4a|aac|flac|ogg|opus|wav|m3u8|mpd)([?#]|${'$'})/i;
  function post(o){ try { o.n = N; B.report(JSON.stringify(o)); } catch (e) {} }
  function abs(u){ try { return new URL(u, document.baseURI).href; } catch (e) { return ''; } }
  // The UA this page was served to, reported once per page load. Frames of the page share it.
  setTimeout(function(){ try { post({ items: [], ua: navigator.userAgent }); } catch (e) {} }, 0);
  function eme(){ if (emeSent) return; emeSent = true; post({ items: [], eme: true }); }
  function push(list, u, t, w, h){
    if (!u || typeof u !== 'string') return;
    if (/^blob:/i.test(u)) { if (t === 'video' || t === 'audio') blobSeen = true; return; }
    if (/^data:/i.test(u)) return;
    u = abs(u);
    if (!/^https?:/i.test(u)) return;
    var k = t + ' ' + u;
    if (sent[k]) return;
    sent[k] = 1;
    if (++count > MAX) return;
    list.push({ u: u, t: t, w: w | 0, h: h | 0 });
  }
  function best(s){
    var out = '', bw = 0;
    String(s || '').split(',').forEach(function(p){
      var a = p.trim().split(/\s+/); if (!a[0]) return;
      var v = parseFloat(a[1] || '1') || 1;
      if (v >= bw) { bw = v; out = a[0]; }
    });
    return out;
  }
  function scan(){
    last = Date.now(); timer = 0;
    var list = [], i, j, els, m, t, ss;
    els = document.querySelectorAll('video,audio');
    for (i = 0; i < els.length; i++) {
      m = els[i]; t = m.tagName.toLowerCase();
      push(list, m.currentSrc, t); push(list, m.getAttribute('src'), t);
      ss = m.querySelectorAll('source');
      for (j = 0; j < ss.length; j++) push(list, ss[j].getAttribute('src'), t);
      if (m.mediaKeys) eme();
    }
    els = document.images;
    for (i = 0; i < els.length && i < 1000; i++) {
      m = els[i];
      if (m.naturalWidth >= 200 && m.naturalHeight >= 200) push(list, best(m.srcset) || m.currentSrc || m.src, 'image', m.naturalWidth, m.naturalHeight);
    }
    els = document.querySelectorAll('meta[property="og:image"],meta[property="og:image:url"],meta[property="og:image:secure_url"]');
    for (i = 0; i < els.length; i++) push(list, els[i].getAttribute('content'), 'meta-image');
    els = document.querySelectorAll('meta[property="og:video"],meta[property="og:video:url"],meta[property="og:video:secure_url"]');
    for (i = 0; i < els.length; i++) push(list, els[i].getAttribute('content'), 'meta-video');
    els = document.querySelectorAll('a[href]');
    for (i = 0; i < els.length && i < 3000; i++) {
      var href = els[i].getAttribute('href');
      if (href && FILE.test(href)) push(list, href, 'link');
    }
    var blob = blobSeen && !blobSent;
    if (blob) blobSent = true;
    if (list.length || blob) post({ items: list, blob: blob });
  }
  function schedule(){
    if (timer) return;
    timer = setTimeout(scan, Math.max(0, 1000 - (Date.now() - last)));
  }
  window.__maglevScanNow = function(reset){ if (reset) { sent = {}; count = 0; } if (timer) { clearTimeout(timer); timer = 0; } scan(); };
  try {
    var nav = navigator, orig = nav.requestMediaKeySystemAccess;
    if (orig && !orig.__mg) {
      var w = function(){ eme(); return orig.apply(this, arguments); };
      w.__mg = 1;
      nav.requestMediaKeySystemAccess = w;
    }
  } catch (e) {}
  try {
    document.addEventListener('encrypted', eme, true);
    document.addEventListener('loadedmetadata', schedule, true);
    window.addEventListener('load', schedule);
    if (document.documentElement) new MutationObserver(schedule).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['src', 'href', 'srcset'] });
  } catch (e) {}
  scan();
})();
"""

    fun scanScript(nonce: String): String = SCAN_JS.replace("%NONCE%", nonce)

    /** Runs the scan again and resends everything (new items only reach JS; the tracker dedupes). */
    const val RESCAN_JS = "if (window.__maglevScanNow) window.__maglevScanNow(true);"

    private fun clamp(n: Int): Int = if (n < 0) 0 else if (n > 100_000) 100_000 else n

    /** Validates one report. Null when it is too big, not JSON, has a wrong nonce or holds nothing usable. */
    fun parse(json: String?, nonce: String): ScanReport? {
        if (json == null || json.length > MAX_REPORT_CHARS || nonce.isEmpty()) return null
        val o = try { JSONObject(json) } catch (_: Exception) { return null }
        if (o.optString("n", "") != nonce) return null
        val out = ArrayList<ScanEntry>()
        val arr = o.optJSONArray("items")
        if (arr != null) {
            var i = 0
            while (i < arr.length() && out.size < MAX_ENTRIES) {
                val e = arr.optJSONObject(i++) ?: continue
                val url = e.optString("u", "")
                val type = e.optString("t", "")
                if (url.isEmpty() || url.length > MAX_URL_CHARS || type !in types) continue
                if (FoundClassifier.normalize(url) == null) continue
                out.add(ScanEntry(url, type, clamp(e.optInt("w", 0)), clamp(e.optInt("h", 0))))
            }
        }
        val ua = o.optString("ua", "").trim().takeIf { it.isNotEmpty() && it.length <= MAX_UA_CHARS }
        return ScanReport(out, o.optBoolean("eme", false), o.optBoolean("blob", false), ua)
    }

    /** Turns a scan entry into an item, or null when it doesn't qualify. */
    fun toItem(e: ScanEntry, pageUrl: String, pageTitle: String): FoundItem? {
        val c = when (e.type) {
            "video", "meta-video" -> FoundClassifier.classifyPage(e.url, "video")
            "audio" -> FoundClassifier.classifyPage(e.url, "audio")
            "image" -> if (e.width >= 200 && e.height >= 200) FoundClassifier.classifyPage(e.url, "image") else null
            "meta-image" -> FoundClassifier.classifyPage(e.url, "image")
            else -> FoundClassifier.classifyPage(e.url, null)
        } ?: return null
        return FoundClassifier.item(
            e.url, c, "page", pageUrl, pageTitle,
            width = e.width.takeIf { it > 0 }, height = e.height.takeIf { it > 0 },
        )
    }
}

/** One message from [StreamSniff.SCRIPT]: a playlist the frame fetched ([url], [mime]), or a `blob:` video ([blob]). */
data class SniffMessage(val url: String?, val mime: String?, val blob: Boolean)

/**
 * Finds the playlists a player fetches in any frame, by the type the server answered with. The WebView only shows
 * Maglev the request, never the response, and players on streaming sites hide playlists behind addresses like
 * `/s/deeznuts.txt` or `/uwu/v1.<opaque>`. The page's own Resource Timing entries carry the response type, so this
 * reads them with a `PerformanceObserver` (`buffered`, so a playlist fetched before the script ran still counts).
 * It never wraps `fetch` or `XMLHttpRequest`: the page can't notice it, and a player that checks them still works.
 *
 * It runs at document start in every frame. In Maglev's isolated world the page can neither see [WORLD_OBJECT] nor
 * send through it. A WebView without isolated worlds runs the same code in the page's world as [PAGE_SCRIPT]: the
 * script copies the message object into its own closure and deletes the global before any page script runs. It also reports a `<video>` playing from a `blob:` address, which the main-frame page scan
 * cannot see inside a cross-origin player frame.
 */
object StreamSniff {
    /** The web-message object in the isolated world. */
    const val WORLD_OBJECT = "maglevSniff"
    /** The web-message object in the page's world. Not a name a page would look for; the script removes it at once. */
    const val PAGE_OBJECT = "_mgq7Zk3x9"
    /** Playlists one frame reports at most. A player that refetches with new tokens can't flood the bridge. */
    const val MAX_PER_FRAME = 50
    /** Addresses one frame asks about when the WebView can't tell the response type itself. */
    const val MAX_PROBES = 40
    /** Probes in flight at once. The rest wait, so a page that fires many fetches can't open dozens of connections. */
    const val PROBE_CONCURRENCY = 3
    /** A probe that has not answered by then is dropped, so a slow server can't hold a slot or a connection open. */
    const val PROBE_TIMEOUT_MS = 4000
    const val MAX_MESSAGE_CHARS = 8 * 1024

    /** The script for the isolated world. */
    val SCRIPT = script(WORLD_OBJECT)

    /** The same script for a WebView that has no isolated worlds. */
    val PAGE_SCRIPT = script(PAGE_OBJECT)

    private fun script(obj: String) = """
(function(){
  try {
    var h = window.$obj;
    if (!h || window.__maglevSniff) return;
    window.__maglevSniff = 1;
    // Keep what the script needs now, before page code can change it: in the page's world the message object and
    // the JSON functions are the page's to reach, so the object leaves the global and only this closure holds it.
    var post = h.postMessage, J = JSON, stringify = J.stringify;
    try { delete window.$obj; } catch (e) {}
    try { if (window.$obj) window.$obj = undefined; } catch (e) {}
    var TYPES = { 'application/vnd.apple.mpegurl': 1, 'application/x-mpegurl': 1, 'audio/mpegurl': 1, 'audio/x-mpegurl': 1, 'application/dash+xml': 1 };
    var seen = {}, n = 0, probes = 0, blobSent = false;
    // Older WebViews (before Chrome 145) leave contentType off resource timing, so there the type is read from a
    // header-only fetch of the few requests that could be playlists (a script's own data fetches, not files with a known kind).
    var HAS_TYPE = typeof PerformanceResourceTiming === 'function' && 'contentType' in PerformanceResourceTiming.prototype;
    var NOT_LIST = /\.(?:m3u8|mpd|js|mjs|css|json|html?|wasm|woff2?|ttf|otf|ico|mp4|m4s|m4a|ts|aac|mp3|vtt|srt)$/i;
    function send(o){ try { post.call(h, stringify.call(J, o)); } catch (e) {} }
    function report(u, t){
      if (!TYPES[t] || n >= $MAX_PER_FRAME) return;
      n++;
      send({ t: 'm', u: u, m: t });
    }
    var queue = [], inFlight = 0;
    function probe(u){
      if (probes >= $MAX_PROBES || typeof fetch !== 'function') return;
      probes++;
      queue.push(u);
      pump();
    }
    function pump(){
      while (inFlight < $PROBE_CONCURRENCY && queue.length) run(queue.shift());
    }
    function run(u){
      inFlight++;
      var c = typeof AbortController === 'function' ? new AbortController() : null, done = false, timer;
      // Frees the slot once, whichever of answer, failure or timeout comes first.
      function finish(){
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (c) c.abort();
        inFlight--;
        pump();
      }
      timer = setTimeout(finish, $PROBE_TIMEOUT_MS);
      try {
        fetch(u, c ? { signal: c.signal } : {}).then(function(r){
          var t = String(r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
          var live = !done;
          finish();
          if (live) report(u, t);
        }).catch(finish);
      } catch (e) { finish(); }
    }
    function check(list){
      for (var i = 0; i < list.length; i++) {
        var e = list[i], u = e.name;
        if (typeof u !== 'string' || u.length > 2048 || !/^https?:/i.test(u) || seen[u]) continue;
        if (HAS_TYPE) {
          var t = String(e.contentType || '').split(';')[0].trim().toLowerCase();
          if (!TYPES[t]) continue;
          seen[u] = 1;
          report(u, t);
        } else if ((e.initiatorType === 'fetch' || e.initiatorType === 'xmlhttprequest') && !NOT_LIST.test(u.split(/[?#]/)[0])) {
          seen[u] = 1;
          probe(u);
        }
      }
    }
    if (typeof PerformanceObserver === 'function') {
      new PerformanceObserver(function(l){ check(l.getEntries()); }).observe({ type: 'resource', buffered: true });
    }
    function media(ev){
      var v = ev.target;
      if (blobSent || !v || v.tagName !== 'VIDEO') return;
      if (/^blob:/i.test(String(v.currentSrc || v.src || ''))) { blobSent = true; send({ t: 'b' }); }
    }
    document.addEventListener('loadedmetadata', media, true);
    document.addEventListener('play', media, true);
  } catch (e) {}
})();
"""

    /** Validates one message. Null when it is too big, not JSON or holds nothing usable. */
    fun parse(data: String?): SniffMessage? {
        if (data == null || data.length > MAX_MESSAGE_CHARS) return null
        val o = try { JSONObject(data) } catch (_: Exception) { return null }
        return when (o.optString("t")) {
            "b" -> SniffMessage(null, null, true)
            "m" -> {
                val url = o.optString("u", "")
                val mime = o.optString("m", "")
                if (url.isEmpty() || url.length > PageScan.MAX_URL_CHARS || mime.isEmpty() || mime.length > 100) return null
                if (FoundClassifier.classifyByMime(url, mime) == null) return null
                SniffMessage(url, mime, false)
            }
            else -> null
        }
    }

    /**
     * The Referer a found playlist is fetched with. When Maglev saw the playlist's own request ([seen] not null) it is
     * exactly what that request carried, and null when it carried none (a no-referrer page): nothing is made up.
     * Otherwise only the origin of the frame that fetched it ([senderOrigin], as the WebView reported it), never the
     * frame's full address: the page's referrer policy is unknown here, and the origin is the least any policy
     * but no-referrer sends. With no usable origin it is the page.
     */
    fun refererFor(seen: SeenHeaders?, senderOrigin: String?, pageUrl: String): String? {
        if (seen != null) return seen.referer
        val origin = senderOrigin?.trim()?.trimEnd('/')?.lowercase()?.takeIf { FoundClassifier.normalize(it) != null }
            ?: return pageUrl
        return "$origin/"
    }
}

/**
 * The one object the page can call. It has ONE method that takes a JSON string and hands it to [sink]; the sink
 * validates it with [PageScan.parse]. Nothing else is exposed.
 */
class PageScanBridge(private val sink: (String) -> Unit) {
    @JavascriptInterface
    fun report(json: String?) {
        if (json == null || json.length > PageScan.MAX_REPORT_CHARS) return
        sink(json)
    }
}
