//! Files going to and from the connected device.
//!
//! Files from the device land in one folder on this computer, never anywhere else, and never over
//! an existing file. Files to the device are the ones a person picks in this computer's own "Open"
//! window (they see it in the live picture), so a device can never look through files by itself.
use crate::log;
use crate::util::now_ms;
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};

const GB: u64 = 1024 * 1024 * 1024;
const MAX_IN: u64 = 8 * GB;
pub const MAX_OUT: u64 = 2 * GB;
const MAX_PICTURE: u64 = 32 * 1024 * 1024;
pub const MAX_PICKED: usize = 20;
pub const CHUNK: usize = 60 * 1024;

/// A name that is safe on every system: no folders, no reserved names, no odd characters.
pub fn safe_name(name: &str) -> String {
    let last = name.rsplit(['/', '\\']).next().unwrap_or("");
    let n: String = last.chars().map(|c| if c < ' ' || c == '\u{7f}' || "<>:\"|?*".contains(c) { '_' } else { c }).collect();
    let n = n.trim_matches(['.', ' ']);
    let ext: String = split_ext(n).1.chars().take(20).collect();
    let count = n.chars().count();
    let short: String = if count > 120 { n.chars().take(120 - ext.chars().count()).chain(ext.chars()).collect() } else { n.into() };
    let stem = short.split('.').next().unwrap_or("").trim_end().to_lowercase();
    let reserved = matches!(stem.as_str(), "con" | "prn" | "aux" | "nul") || (stem.len() == 4 && (stem.starts_with("com") || stem.starts_with("lpt")) && stem.as_bytes()[3].is_ascii_digit());
    if short.is_empty() || reserved { format!("file-{}{ext}", now_ms()) } else { short }
}
/// "photo.tar.gz" → ("photo.tar", ".gz")
fn split_ext(name: &str) -> (&str, &str) {
    match name.rfind('.') { Some(i) if i > 0 => name.split_at(i), _ => (name, "") }
}

// Opens a new file, adding " (2)", " (3)"... when the name is taken.
fn open_new(dir: &Path, name: &str) -> io::Result<(PathBuf, File)> {
    let (base, ext) = split_ext(name);
    for i in 1..1000 {
        let path = dir.join(if i == 1 { name.to_string() } else { format!("{base} ({i}){ext}") });
        match File::options().write(true).create_new(true).open(&path) {
            Ok(f) => return Ok((path, f)),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(e),
        }
    }
    Err(io::Error::other("there are too many files with that name"))
}
fn explain(e: &io::Error) -> String {
    match e.kind() {
        io::ErrorKind::StorageFull => "The disk on that computer is full.",
        io::ErrorKind::PermissionDenied => "That computer didn’t allow saving in its Downloads folder.",
        _ => "The file couldn’t be saved.",
    }.into()
}

pub enum Done { File { path: PathBuf, name: String }, Picture(Vec<u8>) }

enum Into_ { File { file: File, path: PathBuf, name: String }, Picture(Vec<u8>) }
/// One file on its way in. Dropping it before the end throws the half file away.
pub struct Incoming { pub id: String, size: u64, pub got: u64, to: Option<Into_> }

impl Incoming {
    /// → the job and, for a file, the name it is saved under.
    pub fn start(folder: &Path, id: &str, name: &str, size: Option<u64>, picture: bool) -> Result<(Self, Option<String>), String> {
        let size = size.ok_or("That file has no size.")?;
        let job = |to| Incoming { id: id.into(), size, got: 0, to: Some(to) };
        if picture {
            if size > MAX_PICTURE { return Err("Pictures up to 32 MB can be pasted.".into()) }
            return Ok((job(Into_::Picture(Vec::with_capacity(size as usize))), None));
        }
        if size > MAX_IN { return Err("Files up to 8 GB can be sent.".into()) }
        let made = fs::create_dir_all(folder).and_then(|()| open_new(folder, &safe_name(name)));
        let (path, file) = made.map_err(|e| { log!("Could not save a file: {e}"); explain(&e) })?;
        let name = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
        Ok((job(Into_::File { file, path, name: name.clone() }), Some(name)))
    }
    pub fn add(&mut self, data: &[u8]) -> Result<(), String> {
        if self.got + data.len() as u64 > self.size { return Err("More data came than expected.".into()) }
        self.got += data.len() as u64;
        match self.to.as_mut().expect("still open") {
            Into_::Picture(p) => p.extend_from_slice(data),
            Into_::File { file, .. } => file.write_all(data).map_err(|e| { log!("Could not save a file: {e}"); explain(&e) })?,
        }
        Ok(())
    }
    pub fn end(mut self) -> Result<Done, String> {
        if self.got != self.size { return Err("The file didn’t arrive completely.".into()) }
        match self.to.take().expect("still open") {
            Into_::Picture(p) => Ok(Done::Picture(p)),
            Into_::File { file, path, name } => match file.sync_all() {
                Ok(()) => { log!("Received file ({} bytes)", self.size); Ok(Done::File { path, name }) }
                Err(e) => { log!("Could not save a file: {e}"); drop(file); let _ = fs::remove_file(&path); Err(explain(&e)) }
            },
        }
    }
}
impl Drop for Incoming {
    fn drop(&mut self) {
        if let Some(Into_::File { file, path, .. }) = self.to.take() { drop(file); let _ = fs::remove_file(path); }
    }
}

/// A picked file, opened and ready to send, or why it can't be.
pub struct Outgoing { pub name: String, pub size: u64, pub file: Result<File, Option<String>> }
pub fn open_picked(paths: &[PathBuf]) -> Vec<Outgoing> {
    paths.iter().take(MAX_PICKED).filter_map(|p| {
        let name = p.file_name()?.to_string_lossy().into_owned();
        if p.is_dir() { return None }       // Windows can't even open one
        Some(match File::open(p).and_then(|f| Ok((f.metadata()?, f))) {
            Ok((m, _)) if !m.is_file() => return None,
            Ok((m, _)) if m.len() > MAX_OUT => Outgoing { name, size: m.len(), file: Err(None) },
            Ok((m, f)) => Outgoing { name, size: m.len(), file: Ok(f) },
            Err(e) => { log!("Could not open a picked file: {e}"); Outgoing { name, size: 0, file: Err(Some("That computer couldn’t open this file.".into())) } }
        })
    }).collect()
}
/// The next piece, at most CHUNK bytes. Empty at the end.
pub fn next_piece(f: &mut impl Read, left: u64) -> io::Result<Vec<u8>> {
    let mut b = vec![0; CHUNK.min(left as usize)];
    let mut n = 0;
    while n < b.len() { match f.read(&mut b[n..])? { 0 => break, k => n += k } }
    b.truncate(n);
    Ok(b)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::util::{hex, random};
    fn dir() -> PathBuf { std::env::temp_dir().join(format!("ghost-files-{}", hex(&random::<6>()))) }

    #[test]
    fn names_are_made_safe() {
        for (from, to) in [("a.txt", "a.txt"), ("../../etc/passwd", "passwd"), ("C:\\x\\y.doc", "y.doc"), ("a<b>:c?.txt", "a_b__c_.txt"), ("  .hidden. ", "hidden"), ("é😀.png", "é😀.png"), ("console.txt", "console.txt")] { assert_eq!(safe_name(from), to) }
        for bad in ["", "..", "CON", "con.txt", "LPT1.log", "nul"] { assert!(safe_name(bad).starts_with("file-"), "{bad}") }
        let long = safe_name(&format!("{}.jpeg", "é".repeat(300)));
        assert_eq!((long.chars().count(), long.ends_with(".jpeg")), (120, true));
    }
    #[test]
    fn files_arrive_whole_and_never_over_another() {
        let d = dir();
        for want in ["a.txt", "a (2).txt", "a (3).txt"] {
            let (mut j, name) = Incoming::start(&d, "1", "a.txt", Some(4), false).unwrap();
            assert_eq!(name.as_deref(), Some(want));
            j.add(b"ab").unwrap();
            j.add(b"cd").unwrap();
            assert!(matches!(j.end(), Ok(Done::File { .. })));
            assert_eq!(fs::read(d.join(want)).unwrap(), b"abcd");
        }
        fs::remove_dir_all(d).unwrap();
    }
    #[test]
    fn half_files_are_thrown_away() {
        let d = dir();
        let (mut j, _) = Incoming::start(&d, "1", "half.bin", Some(4), false).unwrap();
        j.add(b"ab").unwrap();
        assert!(j.end().is_err());
        let (mut j, _) = Incoming::start(&d, "1", "big.bin", Some(4), false).unwrap();
        assert!(j.add(b"abcde").is_err());
        drop(j);
        assert_eq!(fs::read_dir(&d).unwrap().count(), 0);
        assert!(Incoming::start(&d, "1", "x", None, false).is_err());
        assert!(Incoming::start(&d, "1", "x", Some(MAX_IN + 1), false).is_err());
        assert!(Incoming::start(&d, "1", "x", Some(MAX_PICTURE + 1), true).is_err());
        let (mut p, _) = Incoming::start(&d, "1", "x", Some(2), true).unwrap();
        p.add(b"ok").unwrap();
        assert!(matches!(p.end(), Ok(Done::Picture(v)) if v == b"ok"));
        fs::remove_dir_all(d).unwrap();
    }
    #[test]
    fn picked_files_are_read_to_the_end() {
        let d = dir();
        fs::create_dir_all(d.join("folder")).unwrap();
        fs::write(d.join("x.bin"), vec![7; CHUNK + 5]).unwrap();
        let mut got = open_picked(&[d.join("x.bin"), d.join("folder"), d.join("gone")]);
        assert_eq!(got.len(), 2);
        assert!(got.pop().unwrap().file.is_err());
        let o = got.pop().unwrap();
        let mut f = o.file.unwrap();
        assert_eq!(next_piece(&mut f, o.size).unwrap().len(), CHUNK);
        assert_eq!(next_piece(&mut f, 5).unwrap(), vec![7; 5]);
        drop(f);      // Windows keeps a folder as long as something in it is open
        fs::remove_dir_all(d).unwrap();
    }
}
