use crate::domain::Song;
use sha2::{Digest, Sha256};
use std::fs;
use std::io;
use std::path::{Component, Path, PathBuf};

#[derive(Clone, Debug, PartialEq)]
pub struct CoverArtData {
    pub data: Vec<u8>,
    pub mime_type: String,
}

pub fn extract_cover_art(path: &Path) -> Option<CoverArtData> {
    use lofty::file::TaggedFileExt;

    let tagged = lofty::read_from_path(path).ok()?;
    let tag = tagged.primary_tag().or_else(|| tagged.first_tag())?;
    let picture = tag.pictures().first()?;
    let mime_type = picture
        .mime_type()
        .map(|mime| mime.as_str().to_string())
        .unwrap_or_else(|| mime_type_from_path(path).to_string());

    Some(CoverArtData {
        data: picture.data().to_vec(),
        mime_type,
    })
}

pub fn save_cover_art_to_cache(
    cache_dir: &Path,
    cover_art: &CoverArtData,
    cache_key: &str,
) -> io::Result<PathBuf> {
    fs::create_dir_all(cache_dir)?;

    let extension = match cover_art.mime_type.as_str() {
        "image/png" => "png",
        "image/gif" => "gif",
        "image/bmp" => "bmp",
        "image/webp" => "webp",
        _ => "jpg",
    };

    let mut hasher = Sha256::new();
    hasher.update(cache_key.as_bytes());
    hasher.update(&cover_art.data);
    let file_name = format!("{:x}.{extension}", hasher.finalize());
    let file_path = cache_dir.join(file_name);
    fs::write(&file_path, &cover_art.data)?;
    Ok(file_path)
}

pub fn is_persistent_cover_art_path(cache_dir: &Path, path: Option<&Path>) -> bool {
    let Some(path) = path else {
        return false;
    };
    let cache_dir = lexical_absolute(cache_dir);
    let path = lexical_absolute(path);
    path != cache_dir && path.starts_with(cache_dir)
}

pub fn repair_song_artwork(song: &Song, cache_dir: &Path) -> Song {
    let current_cover = song.cover_art_path.as_deref().map(Path::new);
    if current_cover
        .is_some_and(|path| path.is_file() && is_persistent_cover_art_path(cache_dir, Some(path)))
    {
        return song.clone();
    }

    let source_path = Path::new(&song.path);
    if source_path.is_file() {
        if let Some(cover_art) = extract_cover_art(source_path) {
            if let Ok(path) = save_cover_art_to_cache(cache_dir, &cover_art, &song.path) {
                return Song {
                    cover_art_path: Some(path.to_string_lossy().into_owned()),
                    ..song.clone()
                };
            }
        }
    }

    // Preserve a still-existing legacy image when the audio source is gone.
    if let Some(path) = current_cover {
        if path.is_file() {
            if let Ok(data) = fs::read(path) {
                let cover_art = CoverArtData {
                    data,
                    mime_type: mime_type_from_path(path).to_string(),
                };
                if let Ok(path) = save_cover_art_to_cache(cache_dir, &cover_art, &song.path) {
                    return Song {
                        cover_art_path: Some(path.to_string_lossy().into_owned()),
                        ..song.clone()
                    };
                }
            }
        }
    }

    Song {
        cover_art_path: None,
        ..song.clone()
    }
}

pub fn cleanup_cover_art_cache(cache_dir: &Path, songs: &[Song]) -> io::Result<()> {
    if !cache_dir.is_dir() {
        return Ok(());
    }

    let referenced: std::collections::HashSet<PathBuf> = songs
        .iter()
        .filter_map(|song| song.cover_art_path.as_deref())
        .map(Path::new)
        .filter(|path| is_persistent_cover_art_path(cache_dir, Some(path)))
        .map(lexical_absolute)
        .collect();

    for entry in fs::read_dir(cache_dir)? {
        let path = entry?.path();
        if path.is_file() && !referenced.contains(&lexical_absolute(&path)) {
            fs::remove_file(path)?;
        }
    }
    Ok(())
}

fn mime_type_from_path(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|extension| extension.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase()
        .as_str()
    {
        "png" => "image/png",
        "gif" => "image/gif",
        "bmp" => "image/bmp",
        "webp" => "image/webp",
        _ => "image/jpeg",
    }
}

fn lexical_absolute(path: &Path) -> PathBuf {
    let absolute = if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()
            .unwrap_or_else(|_| PathBuf::from("."))
            .join(path)
    };

    let mut normalized = PathBuf::new();
    for component in absolute.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                normalized.pop();
            }
            Component::RootDir | Component::Prefix(_) | Component::Normal(_) => {
                normalized.push(component.as_os_str());
            }
        }
    }
    normalized
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_path(name: &str) -> PathBuf {
        std::env::temp_dir().join(format!(
            "slint-music-player-cover-{name}-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ))
    }

    #[test]
    fn cache_path_is_contained_and_stable() {
        let cache = temp_path("cache");
        let cover = CoverArtData {
            data: vec![1, 2, 3],
            mime_type: "image/png".to_string(),
        };
        let first = save_cover_art_to_cache(&cache, &cover, "/music/song.mp3").unwrap();
        let second = save_cover_art_to_cache(&cache, &cover, "/music/song.mp3").unwrap();
        assert_eq!(first, second);
        assert!(is_persistent_cover_art_path(&cache, Some(&first)));
        assert!(!is_persistent_cover_art_path(
            &cache,
            Some(&cache.join("..").join("outside.jpg"))
        ));
        fs::remove_dir_all(cache).unwrap();
    }
}
