use serde::Serialize;

/// Metadata persisted for one track in songs.json.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Song {
    pub title: String,
    pub artist: String,
    pub album: String,
    pub duration: u64,
    pub path: String,
    #[serde(rename = "sampleRate")]
    pub sample_rate: u32,
    pub channels: u16,
    #[serde(rename = "coverArtPath", skip_serializing_if = "Option::is_none")]
    pub cover_art_path: Option<String>,
    /// Size in bytes and mtime as epoch seconds, captured at scan time. A
    /// rescan reuses the stored metadata whenever both still match, so
    /// re-checking a large library does not re-decode every file.
    #[serde(rename = "fileSize", default)]
    pub file_size: u64,
    #[serde(rename = "modifiedAt", default)]
    pub modified_at: u64,
}

impl Song {
    /// True when the file on disk still looks exactly like the one that was
    /// scanned. A zero stamp means the song predates fingerprinting, in which
    /// case the file is rescanned once and stamped.
    pub fn matches_fingerprint(&self, file_size: u64, modified_at: u64) -> bool {
        self.file_size != 0
            && self.modified_at != 0
            && self.file_size == file_size
            && self.modified_at == modified_at
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum RepeatMode {
    #[default]
    Off,
    One,
    All,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum TrackEndReason {
    Completed,
    Manual,
    #[default]
    Stopped,
}
