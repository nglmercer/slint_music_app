use crate::cover_art::{
    CoverArtData, extract_cover_art, repair_song_artwork, save_cover_art_to_cache,
};
use crate::domain::Song;
use rodio::{Decoder, Source};
use serde_json::Value;
use std::fs::File;
use std::path::{Path, PathBuf};
use std::time::Duration;
use walkdir::WalkDir;

#[derive(Debug, thiserror::Error)]
pub enum ScanError {
    #[error("unable to access directory {path}: {source}")]
    Directory {
        path: PathBuf,
        #[source]
        source: walkdir::Error,
    },
}

#[derive(Default)]
struct ParsedMetadata {
    title: String,
    artist: String,
    album: String,
    duration: Option<Duration>,
    sample_rate: u32,
    channels: u16,
    cover_art: Option<CoverArtData>,
}

/// Convert saved legacy metadata into the current storage model.
pub fn normalize_song(value: &Value) -> Option<Song> {
    let raw = value.as_object()?;
    let path = raw.get("path")?.as_str()?.to_string();
    if path.is_empty() {
        return None;
    }

    let cover_art_path = raw
        .get("coverArtPath")
        .and_then(Value::as_str)
        .or_else(|| raw.get("cover-url").and_then(Value::as_str))
        .filter(|path| !path.is_empty())
        .map(str::to_string);

    Some(Song {
        title: normalized_text(raw.get("title"), "Unknown Title"),
        artist: normalized_text(raw.get("artist"), "Unknown Artist"),
        album: normalized_text(raw.get("album"), "Unknown Album"),
        duration: finite_number(raw.get("duration"))
            .unwrap_or(0.0)
            .max(0.0)
            .round() as u64,
        path,
        sample_rate: finite_number(raw.get("sampleRate"))
            .unwrap_or(0.0)
            .max(0.0)
            .round() as u32,
        channels: finite_number(raw.get("channels"))
            .unwrap_or(0.0)
            .max(0.0)
            .round() as u16,
        cover_art_path,
    })
}

fn normalized_text(value: Option<&Value>, unknown_label: &str) -> String {
    match value.and_then(Value::as_str) {
        Some(value) if value != unknown_label => value.to_string(),
        _ => String::new(),
    }
}

fn finite_number(value: Option<&Value>) -> Option<f64> {
    value
        .and_then(Value::as_f64)
        .filter(|value| value.is_finite())
}

pub fn repair_stored_songs(value: Option<&Value>, cache_dir: &Path) -> (Vec<Song>, bool) {
    let Some(values) = value.and_then(Value::as_array) else {
        return (Vec::new(), false);
    };

    let normalized: Vec<Song> = values.iter().filter_map(normalize_song).collect();
    let repaired: Vec<Song> = normalized
        .iter()
        .map(|song| repair_song_artwork(song, cache_dir))
        .collect();
    let changed = serde_json::to_value(&repaired)
        .map(|serialized| value != Some(&serialized))
        .unwrap_or(true);

    (repaired, changed)
}

pub fn scan_external_folder(
    external_path: &Path,
    mut on_song_found: impl FnMut(usize),
) -> Result<Vec<Song>, ScanError> {
    let absolute_path = absolute_path(external_path);
    let mut files = Vec::new();
    let walker = WalkDir::new(&absolute_path).follow_links(false).into_iter();

    for entry in walker {
        let entry = entry.map_err(|source| ScanError::Directory {
            path: absolute_path.clone(),
            source,
        })?;
        if entry.file_type().is_file() {
            files.push(entry.into_path());
        }
    }

    files.sort_by(|left, right| {
        left.to_string_lossy()
            .to_ascii_lowercase()
            .cmp(&right.to_string_lossy().to_ascii_lowercase())
    });

    let mut songs = Vec::new();
    for path in files {
        if !is_audio_file_supported(&path) {
            continue;
        }

        match scan_file(&path, true) {
            Ok(song) => {
                songs.push(song);
                on_song_found(songs.len());
            }
            Err(error) => {
                eprintln!("Skipping invalid audio {}: {error}", path.display());
            }
        }
    }

    Ok(songs)
}

fn scan_file(path: &Path, use_filename_artist_album_fallback: bool) -> Result<Song, String> {
    let file = File::open(path).map_err(|error| error.to_string())?;
    let decoder = Decoder::try_from(file).map_err(|error| error.to_string())?;
    let decoder_duration = decoder.total_duration();
    let decoder_sample_rate = decoder.sample_rate().get();
    let decoder_channels = decoder.channels().get();
    let metadata = read_metadata(path);
    let file_stem = path
        .file_stem()
        .and_then(|name| name.to_str())
        .unwrap_or_default();

    let title = if metadata.title.is_empty() {
        format_title(file_stem)
    } else {
        metadata.title
    };
    let artist = if metadata.artist.is_empty() && use_filename_artist_album_fallback {
        extract_artist(file_stem)
    } else {
        metadata.artist
    };
    let album = if metadata.album.is_empty() && use_filename_artist_album_fallback {
        extract_album(file_stem)
    } else {
        metadata.album
    };

    let duration = metadata
        .duration
        .or(decoder_duration)
        .unwrap_or_default()
        .as_secs_f64()
        .max(0.0)
        .round() as u64;
    let sample_rate = if metadata.sample_rate > 0 {
        metadata.sample_rate
    } else {
        decoder_sample_rate
    };
    let channels = if metadata.channels > 0 {
        metadata.channels
    } else {
        decoder_channels
    };

    let cover_art_path = metadata.cover_art.and_then(|cover_art| {
        let cache_dir = crate::storage::application_data_directory()
            .ok()
            .map(|path| path.join("covers"))?;
        match save_cover_art_to_cache(&cache_dir, &cover_art, &path.to_string_lossy()) {
            Ok(path) => Some(path.to_string_lossy().into_owned()),
            Err(error) => {
                eprintln!("Unable to cache cover art for {}: {error}", path.display());
                None
            }
        }
    });

    Ok(Song {
        title,
        artist,
        album,
        duration,
        path: path.to_string_lossy().into_owned(),
        sample_rate,
        channels,
        cover_art_path,
    })
}

fn read_metadata(path: &Path) -> ParsedMetadata {
    use lofty::{
        file::{AudioFile, TaggedFileExt},
        tag::ItemKey,
    };

    let Ok(tagged) = lofty::read_from_path(path) else {
        return ParsedMetadata::default();
    };
    let tag = tagged.primary_tag().or_else(|| tagged.first_tag());
    let properties = tagged.properties();

    ParsedMetadata {
        title: tag
            .and_then(|tag| tag.get_string(ItemKey::TrackTitle))
            .unwrap_or_default()
            .to_string(),
        artist: tag
            .and_then(|tag| tag.get_string(ItemKey::TrackArtist))
            .unwrap_or_default()
            .to_string(),
        album: tag
            .and_then(|tag| tag.get_string(ItemKey::AlbumTitle))
            .unwrap_or_default()
            .to_string(),
        duration: Some(properties.duration()),
        sample_rate: properties.sample_rate().unwrap_or(0),
        channels: u16::from(properties.channels().unwrap_or(0)),
        cover_art: extract_cover_art(path),
    }
}

pub fn is_audio_file_supported(path: &Path) -> bool {
    let Some(extension) = path.extension().and_then(|extension| extension.to_str()) else {
        return false;
    };
    if extension.is_empty() {
        return false;
    }

    File::open(path)
        .ok()
        .and_then(|file| Decoder::try_from(file).ok())
        .is_some()
}

fn absolute_path(path: &Path) -> PathBuf {
    if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()
            .unwrap_or_else(|_| PathBuf::from("."))
            .join(path)
    }
}

fn format_title(file_name: &str) -> String {
    file_name
        .replace(['-', '_'], " ")
        .split_whitespace()
        .map(|word| {
            let mut chars = word.chars();
            match chars.next() {
                Some(first) => {
                    first.to_uppercase().collect::<String>() + &chars.as_str().to_lowercase()
                }
                None => String::new(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

fn extract_artist(file_name: &str) -> String {
    let parts = split_filename_parts(file_name);
    if parts.len() >= 2 {
        parts.first().cloned().unwrap_or_default()
    } else {
        String::new()
    }
}

fn extract_album(file_name: &str) -> String {
    let parts = split_filename_parts(file_name);
    if parts.len() >= 3 {
        parts.get(1).cloned().unwrap_or_default()
    } else {
        String::new()
    }
}

fn split_filename_parts(file_name: &str) -> Vec<String> {
    file_name
        .split(['-', '_'])
        .map(str::trim)
        .map(str::to_string)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_legacy_song_shapes() {
        let song = normalize_song(&serde_json::json!({
            "title": "Unknown Title",
            "artist": "Artist",
            "album": "Unknown Album",
            "duration": 12.7,
            "path": "/music/track.mp3",
            "sampleRate": 44100,
            "channels": 2,
            "cover-url": "/tmp/cover.jpg"
        }))
        .unwrap();

        assert_eq!(song.title, "");
        assert_eq!(song.artist, "Artist");
        assert_eq!(song.album, "");
        assert_eq!(song.duration, 13);
        assert_eq!(song.cover_art_path.as_deref(), Some("/tmp/cover.jpg"));
    }

    #[test]
    fn uses_the_same_filename_fallback_rules() {
        assert_eq!(format_title("artist_song-title"), "Artist Song Title");
        assert_eq!(extract_artist("Artist - Album - Title"), "Artist");
        assert_eq!(extract_album("Artist - Album - Title"), "Album");
        assert_eq!(extract_artist("Title"), "");
    }

    #[test]
    fn rejects_missing_paths() {
        assert!(normalize_song(&serde_json::json!({"title": "no path"})).is_none());
        assert!(normalize_song(&serde_json::json!({"path": ""})).is_none());
    }
}
