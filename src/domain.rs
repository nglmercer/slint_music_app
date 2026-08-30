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
