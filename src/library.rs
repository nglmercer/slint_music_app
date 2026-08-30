//! Persisted set of music folders the user has added, plus the candidate
//! folders offered on first run.
//!
//! `songs.json` records individual tracks; this records where they came from,
//! which is what makes a rescan possible at all. Without a folder list the
//! only way to notice a new or deleted file is to ask the user to pick the
//! folder again.

use crate::domain::Song;
use crate::scanner::has_audio_extension;
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::path::{Path, PathBuf};

pub const LIBRARY_VERSION: u32 = 1;

/// How deep to look when checking whether a suggested folder is worth
/// offering. Music lives in `Music/Artist/Album/track.mp3`, so three levels
/// finds it without walking an entire drive on the first-run path.
const SUGGESTION_PROBE_DEPTH: usize = 3;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct LibraryFolder {
    pub path: String,
    #[serde(rename = "addedAt")]
    pub added_at: i64,
    #[serde(rename = "lastScannedAt")]
    pub last_scanned_at: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct LibraryIndex {
    pub version: u32,
    pub folders: Vec<LibraryFolder>,
    /// Set once the user has answered the first-run folder prompt, so it is
    /// not shown again after they deliberately dismissed it.
    #[serde(rename = "onboardingDismissed")]
    pub onboarding_dismissed: bool,
}

impl Default for LibraryIndex {
    fn default() -> Self {
        Self {
            version: LIBRARY_VERSION,
            folders: Vec::new(),
            onboarding_dismissed: false,
        }
    }
}

impl LibraryIndex {
    pub fn paths(&self) -> Vec<PathBuf> {
        self.folders.iter().map(|f| PathBuf::from(&f.path)).collect()
    }

    /// Adding a folder drops any stored folder nested inside it: keeping both
    /// would scan the same files twice and make removal ambiguous. A folder
    /// already covered by a stored parent is not added at all.
    pub fn add(&mut self, path: &Path, now: i64) -> bool {
        let candidate = path.to_path_buf();
        if self
            .folders
            .iter()
            .any(|folder| candidate.starts_with(Path::new(&folder.path)))
        {
            return false;
        }

        self.folders
            .retain(|folder| !Path::new(&folder.path).starts_with(&candidate));
        self.folders.push(LibraryFolder {
            path: candidate.to_string_lossy().into_owned(),
            added_at: now,
            last_scanned_at: 0,
        });
        true
    }

    pub fn remove(&mut self, path: &Path) {
        let path = path.to_string_lossy();
        self.folders.retain(|folder| folder.path != path);
    }

    pub fn mark_scanned(&mut self, path: &Path, now: i64) {
        let path = path.to_string_lossy();
        if let Some(folder) = self.folders.iter_mut().find(|folder| folder.path == path) {
            folder.last_scanned_at = now;
        }
    }

    /// True when the track lives under one of the stored roots. Tracks outside
    /// every root were added before folders were tracked, or by some other
    /// route; a rescan must leave those alone rather than delete them.
    pub fn owns(&self, song_path: &str) -> bool {
        let song_path = Path::new(song_path);
        self.folders
            .iter()
            .any(|folder| song_path.starts_with(Path::new(&folder.path)))
    }
}

/// Merge a completed scan into the previously known tracks.
///
/// Returns the new track list and how many tracks were dropped. Two rules keep
/// a refresh from destroying data:
///   * a track outside every watched folder is never removed — it predates
///     folder tracking, or arrived some other way;
///   * a track under a root that could not be read this pass is kept, so an
///     unplugged drive or an unmounted share does not erase its music.
///
/// Surviving tracks keep their previous position so a refresh never reshuffles
/// the list; newly found files are appended in scan order.
pub fn merge_scan_results(
    previous: Vec<Song>,
    scanned: Vec<Song>,
    index: &LibraryIndex,
    unreadable_roots: &[PathBuf],
) -> (Vec<Song>, usize) {
    let scan_order = scanned
        .iter()
        .map(|song| song.path.clone())
        .collect::<Vec<_>>();
    let mut scanned_by_path = scanned
        .into_iter()
        .map(|song| (song.path.clone(), song))
        .collect::<HashMap<_, _>>();

    let mut merged = Vec::with_capacity(previous.len());
    let mut removed = 0usize;

    for song in previous {
        if let Some(updated) = scanned_by_path.remove(&song.path) {
            merged.push(updated);
            continue;
        }
        let path = Path::new(&song.path);
        let under_unreadable_root = unreadable_roots.iter().any(|root| path.starts_with(root));
        if !index.owns(&song.path) || under_unreadable_root {
            merged.push(song);
            continue;
        }
        removed += 1;
    }

    for path in scan_order {
        if let Some(song) = scanned_by_path.remove(&path) {
            merged.push(song);
        }
    }

    (merged, removed)
}

/// Invalid or partial JSON degrades to an empty library rather than failing
/// startup, matching how settings and songs are read.
pub fn normalize_library(value: Option<&Value>) -> LibraryIndex {
    let Some(record) = value.and_then(Value::as_object) else {
        return LibraryIndex::default();
    };

    let folders = record
        .get("folders")
        .and_then(Value::as_array)
        .map(|entries| {
            entries
                .iter()
                .filter_map(normalize_folder)
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();

    let mut index = LibraryIndex {
        version: LIBRARY_VERSION,
        folders: Vec::new(),
        onboarding_dismissed: record
            .get("onboardingDismissed")
            .and_then(Value::as_bool)
            .unwrap_or(false),
    };

    // Re-add through `add` so a file hand-edited to contain overlapping or
    // duplicated roots still yields a well-formed set.
    for folder in folders {
        let path = PathBuf::from(&folder.path);
        if index.add(&path, folder.added_at) {
            index.mark_scanned(&path, folder.last_scanned_at);
        }
    }
    index
}

fn normalize_folder(value: &Value) -> Option<LibraryFolder> {
    let record = value.as_object()?;
    let path = record.get("path")?.as_str()?.trim().to_string();
    if path.is_empty() {
        return None;
    }

    Some(LibraryFolder {
        path,
        added_at: record
            .get("addedAt")
            .and_then(Value::as_i64)
            .unwrap_or_default(),
        last_scanned_at: record
            .get("lastScannedAt")
            .and_then(Value::as_i64)
            .unwrap_or_default(),
    })
}

/// Common music locations that exist and actually hold audio, for the
/// first-run prompt. Only folders passing the audio probe are returned, so the
/// prompt never offers an empty directory.
pub fn suggested_music_folders() -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    if let Some(home) = home_directory() {
        // Localized names matter: a Spanish desktop has `~/Música`, and the
        // XDG user-dirs config is the authoritative source when present.
        if let Some(path) = xdg_music_directory(&home) {
            candidates.push(path);
        }
        for name in ["Music", "Música", "Musik", "Musique", "Musica", "音楽"] {
            candidates.push(home.join(name));
        }
        candidates.push(home.join("Downloads"));
    }

    let mut seen = Vec::new();
    let mut result = Vec::new();
    for candidate in candidates {
        let resolved = std::fs::canonicalize(&candidate).unwrap_or(candidate);
        if seen.contains(&resolved) || !resolved.is_dir() {
            continue;
        }
        seen.push(resolved.clone());
        if contains_audio(&resolved) {
            result.push(resolved);
        }
    }
    result
}

/// Stops at the first audio file. A folder only needs to prove it is worth
/// offering, not report how much it holds.
fn contains_audio(path: &Path) -> bool {
    walkdir::WalkDir::new(path)
        .max_depth(SUGGESTION_PROBE_DEPTH)
        .follow_links(false)
        .into_iter()
        .filter_map(Result::ok)
        .any(|entry| entry.file_type().is_file() && has_audio_extension(entry.path()))
}

fn xdg_music_directory(home: &Path) -> Option<PathBuf> {
    if cfg!(not(target_os = "linux")) {
        return None;
    }

    let config_home = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| home.join(".config"));
    let content = std::fs::read_to_string(config_home.join("user-dirs.dirs")).ok()?;

    for line in content.lines() {
        let line = line.trim();
        let Some(value) = line.strip_prefix("XDG_MUSIC_DIR=") else {
            continue;
        };
        let value = value.trim().trim_matches('"');
        let expanded = match value.strip_prefix("$HOME/") {
            Some(rest) => home.join(rest),
            None => PathBuf::from(value),
        };
        return Some(expanded);
    }
    None
}

fn home_directory() -> Option<PathBuf> {
    if cfg!(target_os = "windows") {
        if let Some(path) = std::env::var_os("USERPROFILE") {
            return Some(PathBuf::from(path));
        }
    }
    std::env::var_os("HOME").map(PathBuf::from)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nested_folders_collapse_into_the_outermost_root() {
        let mut index = LibraryIndex::default();
        assert!(index.add(Path::new("/music/rock"), 1));
        assert!(index.add(Path::new("/music"), 2));
        assert_eq!(index.folders.len(), 1);
        assert_eq!(index.folders[0].path, "/music");

        // Already covered by the stored parent.
        assert!(!index.add(Path::new("/music/jazz"), 3));
        assert_eq!(index.folders.len(), 1);
    }

    #[test]
    fn ownership_only_covers_tracks_under_a_root() {
        let mut index = LibraryIndex::default();
        index.add(Path::new("/music"), 1);
        assert!(index.owns("/music/rock/song.mp3"));
        assert!(!index.owns("/elsewhere/song.mp3"));
    }

    #[test]
    fn normalization_repairs_overlapping_stored_folders() {
        let index = normalize_library(Some(&serde_json::json!({
            "version": 1,
            "onboardingDismissed": true,
            "folders": [
                {"path": "/music", "addedAt": 5, "lastScannedAt": 9},
                {"path": "/music/rock", "addedAt": 6},
                {"path": "", "addedAt": 7},
                {"nope": true}
            ]
        })));

        assert!(index.onboarding_dismissed);
        assert_eq!(index.folders.len(), 1);
        assert_eq!(index.folders[0].path, "/music");
        assert_eq!(index.folders[0].last_scanned_at, 9);
    }

    fn song(path: &str) -> Song {
        Song {
            title: path.to_string(),
            artist: String::new(),
            album: String::new(),
            duration: 1,
            path: path.to_string(),
            sample_rate: 44100,
            channels: 2,
            cover_art_path: None,
            file_size: 10,
            modified_at: 20,
        }
    }

    fn watching(roots: &[&str]) -> LibraryIndex {
        let mut index = LibraryIndex::default();
        for root in roots {
            index.add(Path::new(root), 1);
        }
        index
    }

    #[test]
    fn merge_drops_deleted_tracks_and_appends_new_ones() {
        let index = watching(&["/music"]);
        let previous = vec![song("/music/a.mp3"), song("/music/gone.mp3")];
        let scanned = vec![song("/music/a.mp3"), song("/music/new.mp3")];

        let (merged, removed) = merge_scan_results(previous, scanned, &index, &[]);

        assert_eq!(removed, 1);
        let paths: Vec<_> = merged.iter().map(|song| song.path.as_str()).collect();
        // The surviving track keeps position 0; the new file is appended.
        assert_eq!(paths, ["/music/a.mp3", "/music/new.mp3"]);
    }

    #[test]
    fn merge_keeps_tracks_from_outside_every_watched_folder() {
        let index = watching(&["/music"]);
        let previous = vec![song("/elsewhere/manual.mp3")];

        let (merged, removed) = merge_scan_results(previous, Vec::new(), &index, &[]);

        assert_eq!(removed, 0);
        assert_eq!(merged.len(), 1);
    }

    #[test]
    fn merge_keeps_tracks_of_a_root_that_could_not_be_read() {
        let index = watching(&["/media/usb"]);
        let previous = vec![song("/media/usb/track.mp3")];
        let unreadable = vec![PathBuf::from("/media/usb")];

        // The drive is unplugged: the scan reports nothing for that root, and
        // its tracks must survive rather than be treated as deleted.
        let (merged, removed) = merge_scan_results(previous, Vec::new(), &index, &unreadable);

        assert_eq!(removed, 0);
        assert_eq!(merged.len(), 1);
    }

    #[test]
    fn merge_prefers_freshly_scanned_metadata() {
        let index = watching(&["/music"]);
        let mut rescanned = song("/music/a.mp3");
        rescanned.title = "Retagged".to_string();

        let (merged, _) =
            merge_scan_results(vec![song("/music/a.mp3")], vec![rescanned], &index, &[]);

        assert_eq!(merged[0].title, "Retagged");
    }

    #[test]
    fn missing_or_invalid_json_yields_an_empty_library() {
        assert_eq!(normalize_library(None), LibraryIndex::default());
        assert_eq!(
            normalize_library(Some(&serde_json::json!("nonsense"))),
            LibraryIndex::default()
        );
    }
}
