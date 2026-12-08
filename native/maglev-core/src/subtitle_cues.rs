//! Subtitle cues read from an SRT or WebVTT file, and laid out as the back-to-back samples an MP4 text track holds.
//!
//! The reader is lenient on purpose: sites and subtitle sources write both formats loosely (no numbers, a dot or a
//! comma before the milliseconds, hours left out, styling tags, YouTube's word timings). A cue is any block with a
//! `start --> end` line; everything else (the WEBVTT header, NOTE, STYLE and REGION blocks) is skipped. Tags are
//! dropped and the common character references decoded, so the text is plain, as a tx3g sample holds it.
//!
//! An MP4 text track shows one sample at a time, end to end from time zero, so overlapping cues are merged into one
//! sample with each line once, and gaps become empty samples. Pure: tested on any host.

/// A file larger than this is not read: a feature film's subtitles are well under 200 KB.
pub const MAX_FILE_BYTES: u64 = 8 * 1024 * 1024;
/// More cues than this are left out (a ten-hour stream's word-by-word captions stay under it).
const MAX_CUES: usize = 200_000;
/// A cue's text is cut to this many bytes at a character boundary; a tx3g sample holds at most 65535.
const MAX_CUE_TEXT: usize = 4096;

/// One cue: shown from `start_ms` until `end_ms`, its lines joined with `\n`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Cue {
    pub start_ms: u64,
    pub end_ms: u64,
    pub text: String,
}

/// One sample of a text track: `text` (empty for nothing on screen) shown for `dur_ms`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Sample {
    pub dur_ms: u64,
    pub text: String,
}

/// The cues of the subtitle file at `path`. Empty when it can't be read, isn't a file, or is larger than
/// [`MAX_FILE_BYTES`]: a subtitle that can't be read is left out, never a failure.
pub fn read_file(path: &std::path::Path) -> Vec<Cue> {
    match std::fs::metadata(path) {
        Ok(m) if m.is_file() && m.len() <= MAX_FILE_BYTES => std::fs::read(path).map(|b| parse(&b)).unwrap_or_default(),
        _ => Vec::new(),
    }
}

/// Reads the cues of an SRT or WebVTT file. Unreadable blocks are skipped; a file with none gives an empty list.
pub fn parse(bytes: &[u8]) -> Vec<Cue> {
    let text = String::from_utf8_lossy(bytes);
    let text = text.strip_prefix('\u{feff}').unwrap_or(&text);
    let lines: Vec<&str> = text.lines().map(|l| l.trim_end_matches('\r')).collect();
    let mut out = Vec::new();
    let mut i = 0;
    while i < lines.len() && out.len() < MAX_CUES {
        let Some((start_ms, end_ms)) = timing(lines[i]) else {
            i += 1;
            continue;
        };
        i += 1;
        let mut body = Vec::new();
        while i < lines.len() && !lines[i].trim().is_empty() && timing(lines[i]).is_none() {
            body.push(lines[i]);
            i += 1;
        }
        let text = clean(&body.join("\n"));
        if end_ms > start_ms && !text.is_empty() {
            out.push(Cue { start_ms, end_ms, text });
        }
    }
    out
}

/// The times of a `start --> end` line (WebVTT settings after the end are ignored), or None for any other line.
fn timing(line: &str) -> Option<(u64, u64)> {
    let (a, b) = line.split_once("-->")?;
    let start = time(a.trim())?;
    let end = time(b.split_whitespace().next()?)?;
    Some((start, end))
}

/// `HH:MM:SS,mmm`, `HH:MM:SS.mmm` or `MM:SS.mmm`, in milliseconds. The fraction may have one to three digits.
fn time(s: &str) -> Option<u64> {
    let (clock, frac) = match s.rfind([',', '.']) {
        Some(p) => (&s[..p], &s[p + 1..]),
        None => (s, ""),
    };
    if frac.len() > 3 || !frac.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let mut ms: u64 = 0;
    for (k, d) in frac.bytes().enumerate() {
        ms += u64::from(d - b'0') * [100, 10, 1][k];
    }
    let parts: Vec<&str> = clock.split(':').collect();
    if parts.len() < 2 || parts.len() > 3 {
        return None;
    }
    let mut secs: u64 = 0;
    for (k, p) in parts.iter().enumerate() {
        if p.is_empty() || p.len() > 3 || !p.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        let v: u64 = p.parse().ok()?;
        // Every field after the first (minutes, seconds) stays under 60.
        if k > 0 && v >= 60 {
            return None;
        }
        secs = secs * 60 + v;
    }
    Some(secs * 1000 + ms)
}

/// Plain text: tags (`<i>`, `<c.color>`, `<00:00:01.000>`) and SRT's `{\\an8}` overrides dropped, character
/// references decoded, each line trimmed, empty lines left out. A huge block is cut first, so this stays quick.
fn clean(raw: &str) -> String {
    let raw = cut(raw.to_string(), MAX_CUE_TEXT * 4);
    let mut plain = String::with_capacity(raw.len());
    let mut i = 0;
    while let Some(c) = raw[i..].chars().next() {
        let close = match c {
            '<' => Some('>'),
            '{' if raw[i + 1..].starts_with('\\') => Some('}'),
            _ => None,
        };
        // A tag runs to its closing mark; an opening mark with none after it is kept as text.
        if let Some(end) = close.and_then(|m| raw[i..].find(m)) {
            i += end + 1;
            continue;
        }
        plain.push(c);
        i += c.len_utf8();
    }
    let decoded = decode_refs(&plain);
    let lines: Vec<&str> = decoded.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    cut(lines.join("\n"), MAX_CUE_TEXT)
}

/// Decodes `&amp;`, `&lt;`, `&gt;`, `&quot;`, `&apos;`, `&nbsp;`, the direction marks and numeric references.
/// Anything else stays as written.
fn decode_refs(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(p) = rest.find('&') {
        out.push_str(&rest[..p]);
        let after = &rest[p..];
        let end = after.find(';').filter(|&e| e <= 10);
        let decoded = end.and_then(|e| {
            let name = &after[1..e];
            let c = match name {
                "amp" => Some('&'),
                "lt" => Some('<'),
                "gt" => Some('>'),
                "quot" => Some('"'),
                "apos" => Some('\''),
                "nbsp" => Some(' '),
                "lrm" => Some('\u{200e}'),
                "rlm" => Some('\u{200f}'),
                _ => {
                    let n = if let Some(h) = name.strip_prefix("#x").or_else(|| name.strip_prefix("#X")) {
                        u32::from_str_radix(h, 16).ok()
                    } else {
                        name.strip_prefix('#').and_then(|d| d.parse::<u32>().ok())
                    };
                    n.and_then(char::from_u32).filter(|c| *c != '\0')
                }
            };
            c.map(|c| (c, e))
        });
        match decoded {
            Some((c, e)) => {
                out.push(c);
                rest = &after[e + 1..];
            }
            None => {
                out.push('&');
                rest = &after[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// `s` cut to at most `max` bytes at a character boundary.
fn cut(mut s: String, max: usize) -> String {
    if s.len() > max {
        let mut end = max;
        while !s.is_char_boundary(end) {
            end -= 1;
        }
        s.truncate(end);
    }
    s
}

/// The samples of a text track for `cues`, end to end from time zero. Cues overlapping in time share one sample, each
/// line once, in the order the cues start; a gap is an empty sample. With `limit_ms` (the video's length) nothing
/// runs past it. Empty when no cue is left.
pub fn layout(cues: &[Cue], limit_ms: Option<u64>) -> Vec<Sample> {
    let limit = limit_ms.unwrap_or(u64::MAX);
    let mut list: Vec<(usize, &Cue, u64)> = cues
        .iter()
        .enumerate()
        .filter(|(_, c)| c.start_ms < limit && c.end_ms > c.start_ms)
        .map(|(i, c)| (i, c, c.end_ms.min(limit)))
        .collect();
    if list.is_empty() {
        return Vec::new();
    }
    list.sort_by_key(|(i, c, _)| (c.start_ms, *i));
    let mut cuts: Vec<u64> = list.iter().flat_map(|(_, c, end)| [c.start_ms, *end]).collect();
    cuts.push(0);
    cuts.sort_unstable();
    cuts.dedup();

    let mut out: Vec<Sample> = Vec::new();
    let mut active: Vec<(usize, &Cue, u64)> = Vec::new();
    let mut next = 0;
    for w in cuts.windows(2) {
        let (from, to) = (w[0], w[1]);
        active.retain(|(_, _, end)| *end > from);
        while next < list.len() && list[next].1.start_ms <= from {
            if list[next].2 > from {
                active.push(list[next]);
            }
            next += 1;
        }
        let mut lines: Vec<&str> = Vec::new();
        for (_, c, _) in &active {
            for l in c.text.lines() {
                if !lines.contains(&l) {
                    lines.push(l);
                }
            }
        }
        let text = cut(lines.join("\n"), MAX_CUE_TEXT);
        match out.last_mut() {
            Some(last) if last.text == text => last.dur_ms += to - from,
            _ => out.push(Sample { dur_ms: to - from, text }),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cue(a: u64, b: u64, t: &str) -> Cue {
        Cue { start_ms: a, end_ms: b, text: t.into() }
    }

    fn s(d: u64, t: &str) -> Sample {
        Sample { dur_ms: d, text: t.into() }
    }

    #[test]
    fn reads_srt() {
        let srt = "1\r\n00:00:01,000 --> 00:00:02,500\r\nHello <i>there</i>\r\nsecond line\r\n\r\n2\r\n00:01:00,05 --> 00:01:01,000\r\n{\\an8}Top &amp; more\r\n";
        assert_eq!(
            parse(srt.as_bytes()),
            vec![cue(1000, 2500, "Hello there\nsecond line"), cue(60_050, 61_000, "Top & more")]
        );
    }

    #[test]
    fn reads_webvtt_with_settings_notes_and_word_timings() {
        let vtt = "\u{feff}WEBVTT\nKind: captions\nLanguage: en\n\nNOTE a note\nover two lines\n\nSTYLE\n::cue { color: red }\n\n00:00.500 --> 00:02.000 align:start position:0%\nhello<00:00:00.640><c> world</c>\n\nintro\n01:02:03.004 --> 01:02:04.000\n&lt;b&gt; isn't a tag&nbsp;here\n";
        assert_eq!(
            parse(vtt.as_bytes()),
            vec![cue(500, 2000, "hello world"), cue(3_723_004, 3_724_000, "<b> isn't a tag here")]
        );
    }

    #[test]
    fn skips_broken_and_empty_cues() {
        let srt = "00:00:01,000 --> 00:00:00,500\nbackwards\n\n00:00:02,000 --> 00:00:03,000\n<i></i>\n\n00:00:xx,000 --> 00:00:04,000\nbad time\n\nnot a cue at all\n\n00:00:05,000 --> 00:00:06,000\nkept\n";
        assert_eq!(parse(srt.as_bytes()), vec![cue(5000, 6000, "kept")]);
        assert!(parse(b"").is_empty());
        assert!(parse(&[0xFF, 0xFE, 0x00]).is_empty());
    }

    #[test]
    fn a_cue_line_right_after_text_starts_a_new_cue() {
        // No blank line between two cues, as some files have.
        let srt = "00:00:01,000 --> 00:00:02,000\nOne\n00:00:02,000 --> 00:00:03,000\nTwo\n";
        assert_eq!(parse(srt.as_bytes()), vec![cue(1000, 2000, "One"), cue(2000, 3000, "Two")]);
    }

    #[test]
    fn times_take_every_written_form() {
        assert_eq!(time("00:00:01,5"), Some(1500));
        assert_eq!(time("00:00:01.50"), Some(1500));
        assert_eq!(time("1:02.003"), Some(62_003));
        assert_eq!(time("100:00:00.000"), Some(360_000_000));
        assert_eq!(time("00:61.000"), None);
        assert_eq!(time("00:00:00.0001"), None);
        assert_eq!(time("12"), None);
    }

    #[test]
    fn layout_fills_gaps_and_starts_at_zero() {
        let out = layout(&[cue(1000, 2000, "a"), cue(3000, 4000, "b")], None);
        assert_eq!(out, vec![s(1000, ""), s(1000, "a"), s(1000, ""), s(1000, "b")]);
    }

    #[test]
    fn layout_merges_overlaps_each_line_once() {
        // YouTube's rolling captions: the next cue repeats the line before it.
        let cues = [cue(0, 2000, "hello world"), cue(1000, 3000, "hello world\nthis is"), cue(2500, 3500, "more")];
        let out = layout(&cues, None);
        assert_eq!(
            out,
            vec![s(1000, "hello world"), s(1500, "hello world\nthis is"), s(500, "hello world\nthis is\nmore"), s(500, "more")]
        );
        let total: u64 = out.iter().map(|x| x.dur_ms).sum();
        assert_eq!(total, 3500);
    }

    #[test]
    fn layout_joins_back_to_back_samples_with_the_same_text() {
        assert_eq!(layout(&[cue(0, 1000, "x"), cue(1000, 2000, "x")], None), vec![s(2000, "x")]);
    }

    #[test]
    fn layout_stops_at_the_video_end() {
        let out = layout(&[cue(500, 5000, "long"), cue(6000, 7000, "after")], Some(3000));
        assert_eq!(out, vec![s(500, ""), s(2500, "long")]);
        assert!(layout(&[cue(4000, 5000, "late")], Some(3000)).is_empty());
        assert!(layout(&[], None).is_empty());
    }

    #[test]
    fn long_text_is_cut_at_a_character_boundary() {
        let long = "é".repeat(MAX_CUE_TEXT);
        let c = clean(&long);
        assert!(c.len() <= MAX_CUE_TEXT);
        assert!(c.chars().all(|ch| ch == 'é'));
    }

    #[test]
    fn numeric_references_decode_and_unknown_ones_stay() {
        assert_eq!(decode_refs("a&#233;b&#x41;c&bogus;d&e"), "aébAc&bogus;d&e");
        assert_eq!(decode_refs("&#0;"), "&#0;");
    }
}
