//! Title, artist, album, track number and cover inside an MP4 or M4A file, as the iTunes-style tags phones, music
//! players and file managers read: `moov/udta/meta` (handler `mdir`) holding an `ilst` with `©nam`, `©ART`, `©alb`,
//! `trkn`, `©lyr` (the song's words) and `covr`.
//!
//! Media3's muxer writes no such tags and Android has no writer for them, so this writes a copy of the file: every box
//! before `moov` and after it is copied byte for byte, and `moov` is rebuilt with the new `udta` at its end. When
//! `moov` comes before the media data (a "fast start" file), the media lands later or earlier by however much `moov`
//! changed size, so every chunk offset (`stco`, `co64`) that points past `moov` moves by the same amount. When `moov`
//! is at the end nothing after it is media and no offset changes.
//!
//! A fragmented file (`moof` boxes, or `mvex` in `moov`) keeps its sample positions in places this writer doesn't
//! rewrite, so it is refused as [`Mp4TagError::NotPlain`]; the caller then lets the muxer rewrite the sound into a plain
//! MP4 first. Pure apart from [`tag_file`]'s file handling, so it is tested on any host.

use std::fs::{File, OpenOptions};
use std::io::{self, BufWriter, Read, Seek, SeekFrom, Write};
use std::path::Path;

/// A `moov` larger than this is not read into memory. A song's is a few KB, an hour of video a few MB.
pub const MAX_MOOV: u64 = 64 * 1024 * 1024;
/// A bigger picture is left out. Kotlin hands over a JPEG under 128 KB, so this only stops a mistake.
pub const MAX_COVER: usize = 1024 * 1024;
/// Each text is cut to this many bytes (at a character boundary), so a page title can't make a huge tag.
const MAX_TEXT: usize = 1024;
/// Longer lyrics are left out: a song's words are a few KB, so more is not lyrics.
pub const MAX_LYRICS: usize = 64 * 1024;

/// The tags to write. An empty text, a track number of 0 or an empty cover is left out.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Mp4Tags {
    pub title: String,
    pub artist: String,
    pub album: String,
    pub track: u16,
    /// The song's words, plain or in LRC form (synced players read the timestamps). Left out when longer than
    /// [`MAX_LYRICS`].
    pub lyrics: String,
    /// JPEG or PNG bytes; anything else is left out.
    pub cover: Vec<u8>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mp4TagError {
    /// Not a plain MP4 this writer can tag: no `ftyp` first, a broken box, fragmented, no single `moov`, or (for sound
    /// only) no sound track or a picture track. Rewriting it with the muxer first gives one it can tag.
    NotPlain,
    /// The copy could not be read or written.
    Io,
    /// The copy could not be written because the storage is full.
    NoSpace,
}

/// Splits a write error into "the storage is full" and everything else. Kotlin shows a different message for each.
fn io_error(e: &io::Error) -> Mp4TagError {
    let full = e.kind() == io::ErrorKind::StorageFull
        || matches!(e.raw_os_error(), Some(code) if code == libc::ENOSPC || code == libc::EDQUOT);
    if full {
        Mp4TagError::NoSpace
    } else {
        Mp4TagError::Io
    }
}

/// Where one box sits: `start` is its first header byte, `body` the first byte after the header, `end` one past its
/// last byte. `to_end` is set when its size field was 0 ("runs to the end of what holds it").
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct BoxAt {
    typ: [u8; 4],
    start: u64,
    body: u64,
    end: u64,
    to_end: bool,
}

/// Reads the box header at `pos` inside something that ends at `limit`. `head` holds the bytes from `pos` on (16 are
/// enough). None when the header is cut short or claims more than there is.
fn parse_header(head: &[u8], pos: u64, limit: u64) -> Option<BoxAt> {
    if head.len() < 8 || limit < pos.checked_add(8)? {
        return None;
    }
    let size32 = u32::from_be_bytes([head[0], head[1], head[2], head[3]]) as u64;
    let typ = [head[4], head[5], head[6], head[7]];
    let (size, header, to_end) = match size32 {
        0 => (limit - pos, 8u64, true),
        // A 64-bit size follows the type.
        1 => {
            if head.len() < 16 || limit < pos + 16 {
                return None;
            }
            let mut b = [0u8; 8];
            b.copy_from_slice(&head[8..16]);
            (u64::from_be_bytes(b), 16u64, false)
        }
        s => (s, 8u64, false),
    };
    if size < header {
        return None;
    }
    let end = pos.checked_add(size)?;
    if end > limit {
        return None;
    }
    Some(BoxAt { typ, start: pos, body: pos + header, end, to_end })
}

/// The boxes inside `buf[from..to]`, positions relative to `buf`. Fewer than 8 bytes left at the end are ignored (an
/// old QuickTime `udta` ends with four zero bytes). None when a box is broken.
fn children(buf: &[u8], from: u64, to: u64) -> Option<Vec<BoxAt>> {
    let mut out = Vec::new();
    let mut pos = from;
    while to.saturating_sub(pos) >= 8 {
        let head_end = to.min(pos + 16) as usize;
        let b = parse_header(&buf[pos as usize..head_end], pos, to)?;
        pos = b.end;
        out.push(b);
    }
    Some(out)
}

fn find(list: &[BoxAt], typ: &[u8; 4]) -> Option<BoxAt> {
    list.iter().copied().find(|b| &b.typ == typ)
}

/// A box with a 32-bit size. Every box this module writes is far below 4 GB (`moov` is capped by [`MAX_MOOV`]).
fn make_box(typ: &[u8; 4], body: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(8 + body.len());
    out.extend_from_slice(&((8 + body.len()) as u32).to_be_bytes());
    out.extend_from_slice(typ);
    out.extend_from_slice(body);
    out
}

/// An `ilst` item: the item box holding one `data` box with its type code (1 UTF-8, 13 JPEG, 14 PNG, 0 binary).
fn item(typ: &[u8; 4], code: u32, payload: &[u8]) -> Vec<u8> {
    let mut data = Vec::with_capacity(8 + payload.len());
    data.extend_from_slice(&code.to_be_bytes());
    // The locale: 0 is "any".
    data.extend_from_slice(&0u32.to_be_bytes());
    data.extend_from_slice(payload);
    make_box(typ, &make_box(b"data", &data))
}

fn clip(s: &str) -> &str {
    let s = s.trim();
    if s.len() <= MAX_TEXT {
        return s;
    }
    let mut end = MAX_TEXT;
    while !s.is_char_boundary(end) {
        end -= 1;
    }
    &s[..end]
}

/// The type code of a cover: 13 for JPEG, 14 for PNG, None for anything else (left out).
fn cover_code(cover: &[u8]) -> Option<u32> {
    if cover.is_empty() || cover.len() > MAX_COVER {
        None
    } else if cover.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some(13)
    } else if cover.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        Some(14)
    } else {
        None
    }
}

const NAM: [u8; 4] = [0xA9, b'n', b'a', b'm'];
const ART: [u8; 4] = [0xA9, b'A', b'R', b'T'];
const ALB: [u8; 4] = [0xA9, b'a', b'l', b'b'];
const LYR: [u8; 4] = [0xA9, b'l', b'y', b'r'];

/// The new `ilst` items, and which item types they replace in an old `ilst`.
fn new_items(tags: &Mp4Tags) -> (Vec<u8>, Vec<[u8; 4]>) {
    let mut out = Vec::new();
    let mut written = Vec::new();
    for (typ, text) in [(NAM, &tags.title), (ART, &tags.artist), (ALB, &tags.album)] {
        let t = clip(text);
        if !t.is_empty() {
            out.extend(item(&typ, 1, t.as_bytes()));
            written.push(typ);
        }
    }
    if tags.track > 0 {
        // Reserved, the track, the total (0: unknown), reserved.
        let mut p = [0u8; 8];
        p[2..4].copy_from_slice(&tags.track.to_be_bytes());
        out.extend(item(b"trkn", 0, &p));
        written.push(*b"trkn");
    }
    let lyrics = tags.lyrics.trim();
    if !lyrics.is_empty() && lyrics.len() <= MAX_LYRICS {
        out.extend(item(&LYR, 1, lyrics.as_bytes()));
        written.push(LYR);
    }
    if let Some(code) = cover_code(&tags.cover) {
        out.extend(item(b"covr", code, &tags.cover));
        written.push(*b"covr");
    }
    (out, written)
}

/// The handler that marks a `meta` as iTunes-style tags.
fn mdir_handler() -> Vec<u8> {
    let mut body = Vec::with_capacity(25);
    body.extend_from_slice(&[0, 0, 0, 0]); // version and flags
    body.extend_from_slice(&[0, 0, 0, 0]); // pre_defined
    body.extend_from_slice(b"mdir");
    body.extend_from_slice(b"appl");
    body.extend_from_slice(&[0; 8]);
    body.push(0); // an empty name
    make_box(b"hdlr", &body)
}

/// The `ilst` items of an old `meta` worth keeping: those of an iTunes-style `meta` (handler `mdir`) that the new tags
/// don't replace, such as the encoder or the year. Items of any other kind of `meta` mean nothing under `mdir`.
fn kept_items(moov: &[u8], meta: BoxAt, replaced: &[[u8; 4]]) -> Vec<u8> {
    // The iTunes `meta` is a full box (4 bytes of version and flags first); QuickTime's own is not. Try both.
    let inner = children(moov, meta.body + 4, meta.end)
        .filter(|c| find(c, b"hdlr").is_some())
        .or_else(|| children(moov, meta.body, meta.end));
    let Some(inner) = inner else { return Vec::new() };
    let Some(hdlr) = find(&inner, b"hdlr") else { return Vec::new() };
    // version and flags, pre_defined, then the handler type.
    let ht = hdlr.body + 8;
    if hdlr.end < ht + 4 || &moov[ht as usize..ht as usize + 4] != b"mdir" {
        return Vec::new();
    }
    let Some(ilst) = find(&inner, b"ilst") else { return Vec::new() };
    let Some(items) = children(moov, ilst.body, ilst.end) else { return Vec::new() };
    let mut out = Vec::new();
    for it in items {
        if it.to_end || replaced.contains(&it.typ) {
            continue;
        }
        out.extend_from_slice(&moov[it.start as usize..it.end as usize]);
    }
    out
}

/// The handler type of a `trak` (`soun`, `vide`, …), when it has one.
fn handler_of(moov: &[u8], trak: BoxAt) -> Option<[u8; 4]> {
    let kids = children(moov, trak.body, trak.end)?;
    let mdia = find(&kids, b"mdia")?;
    let hdlr = find(&children(moov, mdia.body, mdia.end)?, b"hdlr")?;
    let ht = (hdlr.body + 8) as usize;
    if hdlr.end < ht as u64 + 4 {
        return None;
    }
    Some([moov[ht], moov[ht + 1], moov[ht + 2], moov[ht + 3]])
}

/// The `stco` and `co64` boxes of a `trak`.
fn chunk_tables(moov: &[u8], trak: BoxAt) -> Option<Vec<BoxAt>> {
    let kids = children(moov, trak.body, trak.end)?;
    let Some(mdia) = find(&kids, b"mdia") else { return Some(Vec::new()) };
    let Some(minf) = find(&children(moov, mdia.body, mdia.end)?, b"minf") else { return Some(Vec::new()) };
    let Some(stbl) = find(&children(moov, minf.body, minf.end)?, b"stbl") else { return Some(Vec::new()) };
    Some(children(moov, stbl.body, stbl.end)?.into_iter().filter(|b| &b.typ == b"stco" || &b.typ == b"co64").collect())
}

/// Moves every chunk offset at or past `old_end` (the first byte after the old `moov` in the file) by `delta`. An
/// offset inside the old `moov`, or one that no longer fits its field, makes the file one this writer won't touch.
fn shift_offsets(moov: &mut [u8], table: BoxAt, moov_start: u64, old_end: u64, delta: i64) -> Result<(), Mp4TagError> {
    let wide = &table.typ == b"co64";
    let width: u64 = if wide { 8 } else { 4 };
    let count_at = table.body + 4;
    if table.end < count_at + 4 {
        return Err(Mp4TagError::NotPlain);
    }
    let c = count_at as usize;
    let count = u32::from_be_bytes([moov[c], moov[c + 1], moov[c + 2], moov[c + 3]]) as u64;
    let first = count_at + 4;
    if table.end < first + count * width {
        return Err(Mp4TagError::NotPlain);
    }
    for i in 0..count {
        let at = (first + i * width) as usize;
        let old: u64 = if wide {
            let mut b = [0u8; 8];
            b.copy_from_slice(&moov[at..at + 8]);
            u64::from_be_bytes(b)
        } else {
            u32::from_be_bytes([moov[at], moov[at + 1], moov[at + 2], moov[at + 3]]) as u64
        };
        if (moov_start..old_end).contains(&old) {
            return Err(Mp4TagError::NotPlain);
        }
        if old < old_end || delta == 0 {
            continue;
        }
        let new = old as i128 + delta as i128;
        if wide {
            let v = u64::try_from(new).map_err(|_| Mp4TagError::NotPlain)?;
            moov[at..at + 8].copy_from_slice(&v.to_be_bytes());
        } else {
            let v = u32::try_from(new).map_err(|_| Mp4TagError::NotPlain)?;
            moov[at..at + 4].copy_from_slice(&v.to_be_bytes());
        }
    }
    Ok(())
}

/// What to write: the bytes before `moov_start` and from `moov_end` on are copied as they are, with `moov` between.
#[derive(Debug)]
struct Plan {
    moov_start: u64,
    moov_end: u64,
    moov: Vec<u8>,
}

/// Reads up to `buf.len()` bytes; fewer only at the end of the input.
fn read_up_to<R: Read>(r: &mut R, buf: &mut [u8]) -> io::Result<usize> {
    let mut n = 0;
    while n < buf.len() {
        match r.read(&mut buf[n..]) {
            Ok(0) => break,
            Ok(k) => n += k,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
            Err(e) => return Err(e),
        }
    }
    Ok(n)
}

/// Rebuilds `moov` of the `len`-byte MP4 in `r` with the tags. `audio_only` refuses a file without a sound track or
/// with a picture track (an M4A must be sound only).
fn plan<R: Read + Seek>(r: &mut R, len: u64, tags: &Mp4Tags, audio_only: bool) -> Result<Plan, Mp4TagError> {
    let mut top = Vec::new();
    let mut pos = 0u64;
    // Fewer than 8 bytes at the very end can't be a box; they are copied along as they are.
    while len.saturating_sub(pos) >= 8 {
        r.seek(SeekFrom::Start(pos)).map_err(|_| Mp4TagError::Io)?;
        let mut head = [0u8; 16];
        let n = read_up_to(r, &mut head).map_err(|_| Mp4TagError::Io)?;
        let b = parse_header(&head[..n], pos, len).ok_or(Mp4TagError::NotPlain)?;
        pos = b.end;
        top.push(b);
    }
    if top.first().map(|b| &b.typ) != Some(b"ftyp") {
        return Err(Mp4TagError::NotPlain);
    }
    if top.iter().any(|b| &b.typ == b"moof") {
        return Err(Mp4TagError::NotPlain);
    }
    let mut moovs = top.iter().filter(|b| &b.typ == b"moov");
    let (Some(&moov_at), None) = (moovs.next(), moovs.next()) else { return Err(Mp4TagError::NotPlain) };
    let moov_len = moov_at.end - moov_at.start;
    if moov_len > MAX_MOOV {
        return Err(Mp4TagError::NotPlain);
    }
    let mut moov = vec![0u8; moov_len as usize];
    r.seek(SeekFrom::Start(moov_at.start)).map_err(|_| Mp4TagError::Io)?;
    r.read_exact(&mut moov).map_err(|_| Mp4TagError::Io)?;
    // Positions inside the buffer from here on.
    let body = moov_at.body - moov_at.start;
    let kids = children(&moov, body, moov_len).ok_or(Mp4TagError::NotPlain)?;
    if kids.iter().any(|k| &k.typ == b"mvex" || k.to_end) {
        return Err(Mp4TagError::NotPlain);
    }
    let traks: Vec<BoxAt> = kids.iter().copied().filter(|k| &k.typ == b"trak").collect();
    if audio_only {
        let handlers: Vec<Option<[u8; 4]>> = traks.iter().map(|t| handler_of(&moov, *t)).collect();
        if !handlers.iter().any(|h| h == &Some(*b"soun")) || handlers.iter().any(|h| h == &Some(*b"vide")) {
            return Err(Mp4TagError::NotPlain);
        }
    }

    // The new udta: what an old one held apart from its meta, then a meta with the old items the tags don't replace.
    let (items, replaced) = new_items(tags);
    let mut udta_body = Vec::new();
    let mut old_items = Vec::new();
    for u in kids.iter().filter(|k| &k.typ == b"udta") {
        for c in children(&moov, u.body, u.end).ok_or(Mp4TagError::NotPlain)? {
            if &c.typ == b"meta" {
                old_items.extend(kept_items(&moov, c, &replaced));
            } else if !c.to_end {
                udta_body.extend_from_slice(&moov[c.start as usize..c.end as usize]);
            }
        }
    }
    let mut ilst_body = items;
    ilst_body.extend(old_items);
    let mut meta_body = vec![0u8; 4];
    meta_body.extend(mdir_handler());
    meta_body.extend(make_box(b"ilst", &ilst_body));
    udta_body.extend(make_box(b"meta", &meta_body));
    let udta = make_box(b"udta", &udta_body);

    let kept_len: u64 = kids.iter().filter(|k| &k.typ != b"udta").map(|k| k.end - k.start).sum();
    let new_len = 8 + kept_len + udta.len() as u64;
    if new_len > u32::MAX as u64 {
        return Err(Mp4TagError::NotPlain);
    }
    let delta = new_len as i64 - moov_len as i64;
    for t in &traks {
        for table in chunk_tables(&moov, *t).ok_or(Mp4TagError::NotPlain)? {
            shift_offsets(&mut moov, table, moov_at.start, moov_at.end, delta)?;
        }
    }

    let mut out = Vec::with_capacity(new_len as usize);
    out.extend_from_slice(&(new_len as u32).to_be_bytes());
    out.extend_from_slice(b"moov");
    for k in kids.iter().filter(|k| &k.typ != b"udta") {
        out.extend_from_slice(&moov[k.start as usize..k.end as usize]);
    }
    out.extend(udta);
    debug_assert_eq!(out.len() as u64, new_len);
    Ok(Plan { moov_start: moov_at.start, moov_end: moov_at.end, moov: out })
}

/// Copies `n` bytes from `from` in `r` to `w`.
fn copy_range<R: Read + Seek, W: Write>(r: &mut R, w: &mut W, from: u64, n: u64) -> io::Result<()> {
    if n == 0 {
        return Ok(());
    }
    r.seek(SeekFrom::Start(from))?;
    let copied = io::copy(&mut r.by_ref().take(n), w)?;
    if copied != n {
        return Err(io::Error::from(io::ErrorKind::UnexpectedEof));
    }
    Ok(())
}

/// Writes the tagged copy of the `len`-byte MP4 in `r` to `w`.
pub fn tag_stream<R: Read + Seek, W: Write>(r: &mut R, len: u64, w: &mut W, tags: &Mp4Tags, audio_only: bool) -> Result<(), Mp4TagError> {
    let p = plan(r, len, tags, audio_only)?;
    write_plan(r, w, &p, len).map_err(|e| io_error(&e))
}

fn write_plan<R: Read + Seek, W: Write>(r: &mut R, w: &mut W, p: &Plan, len: u64) -> io::Result<()> {
    copy_range(r, w, 0, p.moov_start)?;
    w.write_all(&p.moov)?;
    copy_range(r, w, p.moov_end, len - p.moov_end)?;
    w.flush()
}

/// Writes a tagged copy of the MP4 at `src` to `dst`, which must not exist. A failed write deletes `dst`. Not synced:
/// the caller syncs or copies it before the rename that puts it in place.
pub fn tag_file(src: &Path, dst: &Path, tags: &Mp4Tags, audio_only: bool) -> Result<(), Mp4TagError> {
    let mut input = File::open(src).map_err(|_| Mp4TagError::Io)?;
    let len = input.metadata().map_err(|_| Mp4TagError::Io)?.len();
    let out = OpenOptions::new().write(true).create_new(true).open(dst).map_err(|e| io_error(&e))?;
    let mut w = BufWriter::with_capacity(256 * 1024, out);
    let r = tag_stream(&mut input, len, &mut w, tags, audio_only);
    // The writer is flushed inside tag_stream; dropping it closes the file before a failed one is deleted.
    drop(w);
    if r.is_err() {
        let _ = std::fs::remove_file(dst);
    }
    r
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn bx(typ: &[u8; 4], body: &[u8]) -> Vec<u8> {
        make_box(typ, body)
    }

    fn full(typ: &[u8; 4], body: &[u8]) -> Vec<u8> {
        let mut b = vec![0u8; 4];
        b.extend_from_slice(body);
        bx(typ, &b)
    }

    fn cat(parts: &[Vec<u8>]) -> Vec<u8> {
        parts.concat()
    }

    fn hdlr(handler: &[u8; 4]) -> Vec<u8> {
        let mut b = vec![0u8; 4];
        b.extend_from_slice(handler);
        b.extend_from_slice(&[0u8; 13]);
        full(b"hdlr", &b)
    }

    /// A chunk table: `stco` with 32-bit offsets, or `co64` with 64-bit ones.
    fn table(offsets: &[u64], wide: bool) -> Vec<u8> {
        let mut b = (offsets.len() as u32).to_be_bytes().to_vec();
        for o in offsets {
            if wide {
                b.extend_from_slice(&o.to_be_bytes());
            } else {
                b.extend_from_slice(&(*o as u32).to_be_bytes());
            }
        }
        full(if wide { b"co64" } else { b"stco" }, &b)
    }

    fn trak(handler: &[u8; 4], offsets: &[u64], wide: bool) -> Vec<u8> {
        let stbl = bx(b"stbl", &table(offsets, wide));
        let minf = bx(b"minf", &stbl);
        let mdia = bx(b"mdia", &cat(&[hdlr(handler), minf]));
        bx(b"trak", &cat(&[full(b"tkhd", &[0u8; 80]), mdia]))
    }

    fn ftyp() -> Vec<u8> {
        bx(b"ftyp", b"M4A \0\0\0\0M4A isom")
    }

    const MEDIA: &[u8] = b"AAAABBBBCCCC";

    /// moov first (fast start) or last, one sound track whose two chunks point into mdat.
    fn song(moov_first: bool, wide: bool, extra_moov: &[Vec<u8>]) -> Vec<u8> {
        let ftyp = ftyp();
        let mdat = bx(b"mdat", MEDIA);
        let build = |offsets: &[u64]| {
            let mut kids = vec![full(b"mvhd", &[0u8; 96]), trak(b"soun", offsets, wide)];
            kids.extend(extra_moov.iter().cloned());
            bx(b"moov", &cat(&kids))
        };
        if moov_first {
            // The offsets don't change moov's size, so a first build gives the length.
            let len = build(&[0, 0]).len() as u64;
            let data = (ftyp.len() as u64) + len + 8;
            cat(&[ftyp, build(&[data, data + 4]), mdat])
        } else {
            let data = (ftyp.len() as u64) + 8;
            cat(&[ftyp, mdat, build(&[data, data + 4])])
        }
    }

    fn tags() -> Mp4Tags {
        Mp4Tags {
            title: "Leja Re".into(),
            artist: "Dhvani Bhanushali".into(),
            album: "Leja Re".into(),
            track: 3,
            lyrics: String::new(),
            cover: vec![0xFF, 0xD8, 0xFF, 0xE0, 1, 2, 3],
        }
    }

    fn tag(src: &[u8], t: &Mp4Tags, audio_only: bool) -> Result<Vec<u8>, Mp4TagError> {
        let mut out = Vec::new();
        tag_stream(&mut Cursor::new(src), src.len() as u64, &mut out, t, audio_only)?;
        Ok(out)
    }

    fn top(file: &[u8]) -> Vec<BoxAt> {
        children(file, 0, file.len() as u64).expect("boxes")
    }

    fn moov_of(file: &[u8]) -> BoxAt {
        find(&top(file), b"moov").expect("moov")
    }

    fn path(file: &[u8], from: BoxAt, path: &[&[u8; 4]]) -> Option<BoxAt> {
        let mut at = from;
        for typ in path {
            // meta is a full box: its children start after 4 bytes of version and flags.
            let kids = children(file, at.body + if &at.typ == b"meta" { 4 } else { 0 }, at.end)?;
            at = find(&kids, typ)?;
        }
        Some(at)
    }

    /// The payload of an ilst item's data box, with its type code.
    fn item_of(file: &[u8], typ: &[u8; 4]) -> Option<(u32, Vec<u8>)> {
        let ilst = path(file, moov_of(file), &[b"udta", b"meta", b"ilst"])?;
        let it = find(&children(file, ilst.body, ilst.end)?, typ)?;
        let data = find(&children(file, it.body, it.end)?, b"data")?;
        let b = data.body as usize;
        let code = u32::from_be_bytes([file[b], file[b + 1], file[b + 2], file[b + 3]]);
        Some((code, file[b + 8..data.end as usize].to_vec()))
    }

    fn offsets(file: &[u8]) -> Vec<u64> {
        let moov = moov_of(file);
        let mut out = Vec::new();
        for t in children(file, moov.body, moov.end).unwrap().into_iter().filter(|k| &k.typ == b"trak") {
            for tb in chunk_tables(file, t).unwrap() {
                let wide = &tb.typ == b"co64";
                let w = if wide { 8 } else { 4 };
                let c = (tb.body + 4) as usize;
                let n = u32::from_be_bytes([file[c], file[c + 1], file[c + 2], file[c + 3]]) as usize;
                for i in 0..n {
                    let at = c + 4 + i * w;
                    out.push(if wide {
                        u64::from_be_bytes(file[at..at + 8].try_into().unwrap())
                    } else {
                        u32::from_be_bytes(file[at..at + 4].try_into().unwrap()) as u64
                    });
                }
            }
        }
        out
    }

    /// Every chunk offset still points at the same media bytes as before.
    fn media_intact(file: &[u8]) {
        let o = offsets(file);
        assert_eq!(o.len(), 2);
        assert_eq!(&file[o[0] as usize..o[0] as usize + 4], b"AAAA");
        assert_eq!(&file[o[1] as usize..o[1] as usize + 4], b"BBBB");
    }

    #[test]
    fn fast_start_moves_the_chunk_offsets_by_the_growth_of_moov() {
        let src = song(true, false, &[]);
        media_intact(&src);
        let out = tag(&src, &tags(), true).unwrap();
        let grew = out.len() as u64 - src.len() as u64;
        assert!(grew > 0);
        assert_eq!(offsets(&out), offsets(&src).iter().map(|o| o + grew).collect::<Vec<_>>());
        media_intact(&out);
        // ftyp is copied as it was.
        assert_eq!(&out[..ftyp().len()], &ftyp()[..]);
    }

    #[test]
    fn writes_title_artist_album_track_and_cover() {
        let out = tag(&song(true, false, &[]), &tags(), true).unwrap();
        assert_eq!(item_of(&out, &NAM), Some((1, b"Leja Re".to_vec())));
        assert_eq!(item_of(&out, &ART), Some((1, b"Dhvani Bhanushali".to_vec())));
        assert_eq!(item_of(&out, &ALB), Some((1, b"Leja Re".to_vec())));
        assert_eq!(item_of(&out, b"trkn"), Some((0, vec![0, 0, 0, 3, 0, 0, 0, 0])));
        assert_eq!(item_of(&out, b"covr"), Some((13, tags().cover)));
        // The handler that says these are iTunes tags.
        let h = path(&out, moov_of(&out), &[b"udta", b"meta", b"hdlr"]).unwrap();
        assert_eq!(&out[(h.body + 8) as usize..(h.body + 12) as usize], b"mdir");
    }

    #[test]
    fn moov_at_the_end_keeps_every_byte_before_it() {
        let src = song(false, false, &[]);
        let out = tag(&src, &tags(), true).unwrap();
        let at = moov_of(&src).start as usize;
        assert_eq!(&out[..at], &src[..at]);
        assert_eq!(offsets(&out), offsets(&src));
        media_intact(&out);
        assert!(item_of(&out, &NAM).is_some());
    }

    #[test]
    fn co64_offsets_move_too() {
        let src = song(true, true, &[]);
        media_intact(&src);
        let out = tag(&src, &tags(), true).unwrap();
        media_intact(&out);
    }

    #[test]
    fn a_64_bit_media_box_is_read() {
        // mdat with size 1 and the real size in the 64-bit field, moov after it.
        let ftyp = ftyp();
        let mut mdat = 1u32.to_be_bytes().to_vec();
        mdat.extend_from_slice(b"mdat");
        mdat.extend_from_slice(&(16 + MEDIA.len() as u64).to_be_bytes());
        mdat.extend_from_slice(MEDIA);
        let data = ftyp.len() as u64 + 16;
        let moov = bx(b"moov", &cat(&[full(b"mvhd", &[0u8; 96]), trak(b"soun", &[data, data + 4], false)]));
        let src = cat(&[ftyp, mdat, moov]);
        media_intact(&src);
        let out = tag(&src, &tags(), true).unwrap();
        media_intact(&out);
        assert!(item_of(&out, &ART).is_some());
    }

    #[test]
    fn old_tags_are_replaced_and_the_rest_of_udta_is_kept() {
        let old_ilst = bx(b"ilst", &cat(&[item(&NAM, 1, b"Old name"), item(b"\xA9too", 1, b"Encoder 1")]));
        let old_meta = full(b"meta", &cat(&[mdir_handler(), old_ilst]));
        let other = bx(b"name", b"kept");
        let udta = bx(b"udta", &cat(&[other.clone(), old_meta]));
        let src = song(true, false, &[udta]);
        media_intact(&src);
        let out = tag(&src, &tags(), true).unwrap();
        media_intact(&out);
        assert_eq!(item_of(&out, &NAM), Some((1, b"Leja Re".to_vec())));
        assert_eq!(item_of(&out, b"\xA9too"), Some((1, b"Encoder 1".to_vec())));
        let moov = moov_of(&out);
        let kids = children(&out, moov.body, moov.end).unwrap();
        assert_eq!(kids.iter().filter(|k| &k.typ == b"udta").count(), 1);
        let udta = find(&kids, b"udta").unwrap();
        let in_udta = children(&out, udta.body, udta.end).unwrap();
        assert_eq!(in_udta.iter().filter(|k| &k.typ == b"meta").count(), 1);
        let name = find(&in_udta, b"name").unwrap();
        assert_eq!(&out[name.start as usize..name.end as usize], &other[..]);
    }

    #[test]
    fn a_smaller_moov_moves_the_offsets_back() {
        // A long old title replaced by a short one.
        let big = item(&NAM, 1, &[b'x'; 5000]);
        let old_meta = full(b"meta", &cat(&[mdir_handler(), bx(b"ilst", &big)]));
        let src = song(true, false, &[bx(b"udta", &old_meta)]);
        let out = tag(&src, &Mp4Tags { title: "T".into(), ..Default::default() }, true).unwrap();
        assert!(out.len() < src.len());
        media_intact(&out);
        assert_eq!(item_of(&out, &NAM), Some((1, b"T".to_vec())));
    }

    #[test]
    fn tagging_twice_gives_the_same_file() {
        let once = tag(&song(true, false, &[]), &tags(), true).unwrap();
        let twice = tag(&once, &tags(), true).unwrap();
        assert_eq!(once, twice);
    }

    #[test]
    fn a_fragmented_file_is_refused() {
        let mut src = song(false, false, &[]);
        src.extend(bx(b"moof", &[0u8; 16]));
        assert_eq!(tag(&src, &tags(), true), Err(Mp4TagError::NotPlain));
        let mvex = bx(b"mvex", &full(b"trex", &[0u8; 20]));
        assert_eq!(tag(&song(true, false, &[mvex]), &tags(), true), Err(Mp4TagError::NotPlain));
    }

    #[test]
    fn a_picture_track_is_refused_for_sound_only_and_tagged_for_video() {
        let ftyp = ftyp();
        let mdat = bx(b"mdat", MEDIA);
        let data = ftyp.len() as u64 + 8;
        let moov = bx(
            b"moov",
            &cat(&[full(b"mvhd", &[0u8; 96]), trak(b"vide", &[data + 8], false), trak(b"soun", &[data, data + 4], false)]),
        );
        let src = cat(&[ftyp, mdat, moov]);
        assert_eq!(tag(&src, &tags(), true), Err(Mp4TagError::NotPlain));
        let out = tag(&src, &tags(), false).unwrap();
        assert_eq!(item_of(&out, &NAM), Some((1, b"Leja Re".to_vec())));
    }

    #[test]
    fn something_that_is_not_an_mp4_is_refused() {
        assert_eq!(tag(b"ID3\x03\0\0\0\0\0\0 not an mp4 at all", &tags(), true), Err(Mp4TagError::NotPlain));
        assert_eq!(tag(&[], &tags(), true), Err(Mp4TagError::NotPlain));
        // A box that claims more bytes than the file has.
        let mut cut = song(false, false, &[]);
        cut.truncate(cut.len() - 3);
        assert_eq!(tag(&cut, &tags(), true), Err(Mp4TagError::NotPlain));
        // No sound track.
        let ftyp = ftyp();
        let src = cat(&[ftyp, bx(b"moov", &full(b"mvhd", &[0u8; 96])), bx(b"mdat", MEDIA)]);
        assert_eq!(tag(&src, &tags(), true), Err(Mp4TagError::NotPlain));
    }

    #[test]
    fn png_covers_are_marked_and_other_pictures_left_out() {
        let png = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 9];
        let out = tag(&song(true, false, &[]), &Mp4Tags { cover: png.clone(), ..tags() }, true).unwrap();
        assert_eq!(item_of(&out, b"covr"), Some((14, png)));
        let out = tag(&song(true, false, &[]), &Mp4Tags { cover: b"GIF89a".to_vec(), ..tags() }, true).unwrap();
        assert!(item_of(&out, b"covr").is_none());
    }

    #[test]
    fn empty_tags_and_track_zero_are_left_out() {
        let out = tag(&song(true, false, &[]), &Mp4Tags { title: "Only".into(), ..Default::default() }, true).unwrap();
        assert!(item_of(&out, &ART).is_none());
        assert!(item_of(&out, &ALB).is_none());
        assert!(item_of(&out, b"trkn").is_none());
        media_intact(&out);
    }

    #[test]
    fn lyrics_are_a_text_lyr_item_and_too_long_lyrics_are_left_out() {
        let words = "[00:01.00]Ünï\n[00:02.00]二";
        let out = tag(&song(true, false, &[]), &Mp4Tags { lyrics: words.into(), ..tags() }, true).unwrap();
        assert_eq!(item_of(&out, &LYR), Some((1, words.as_bytes().to_vec())));
        media_intact(&out);
        let long = "a".repeat(MAX_LYRICS + 1);
        let out = tag(&song(true, false, &[]), &Mp4Tags { lyrics: long, ..tags() }, true).unwrap();
        assert!(item_of(&out, &LYR).is_none());
        assert!(item_of(&out, &NAM).is_some());
    }

    #[test]
    fn a_long_title_is_cut_at_a_character_boundary() {
        let long = "é".repeat(MAX_TEXT);
        let out = tag(&song(true, false, &[]), &Mp4Tags { title: long, ..Default::default() }, true).unwrap();
        let (_, t) = item_of(&out, &NAM).unwrap();
        assert!(t.len() <= MAX_TEXT);
        assert!(String::from_utf8(t).is_ok());
    }

    #[test]
    fn tag_file_writes_a_new_file_and_never_overwrites() {
        let dir = std::env::temp_dir().join(format!("maglev-mp4tags-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let src = dir.join("in.m4a");
        let dst = dir.join("out.m4a");
        let _ = std::fs::remove_file(&dst);
        std::fs::write(&src, song(true, false, &[])).unwrap();
        tag_file(&src, &dst, &tags(), true).unwrap();
        assert_eq!(std::fs::read(&dst).unwrap(), tag(&song(true, false, &[]), &tags(), true).unwrap());
        assert_eq!(tag_file(&src, &dst, &tags(), true), Err(Mp4TagError::Io));
        // A refused file leaves nothing behind.
        let bad = dir.join("bad.m4a");
        let bad_out = dir.join("bad-out.m4a");
        std::fs::write(&bad, b"not an mp4 file").unwrap();
        assert_eq!(tag_file(&bad, &bad_out, &tags(), true), Err(Mp4TagError::NotPlain));
        assert!(!bad_out.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
