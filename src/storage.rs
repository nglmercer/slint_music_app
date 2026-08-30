use serde::{Serialize, de::DeserializeOwned};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

const APPLICATION_DIRECTORY_NAME: &str = "SlintMusicPlayer";
const MIGRATABLE_KEYS: [&str; 3] = ["player_state", "songs", "app_settings"];

#[derive(Debug, thiserror::Error)]
pub enum StorageError {
    #[error("unable to access storage: {0}")]
    Io(#[from] io::Error),
    #[error("unable to serialize stored value: {0}")]
    Serialize(#[from] serde_json::Error),
}

#[derive(Clone, Debug)]
pub struct JsonStorage {
    storage_dir: PathBuf,
}

impl JsonStorage {
    pub fn new(storage_dir: PathBuf) -> Self {
        Self { storage_dir }
    }

    pub fn application() -> io::Result<Self> {
        Ok(Self::new(application_data_directory()?))
    }

    pub fn directory(&self) -> &Path {
        &self.storage_dir
    }

    fn path_for(&self, key: &str) -> PathBuf {
        let file_name = if key.ends_with(".json") {
            key.to_string()
        } else {
            format!("{key}.json")
        };
        self.storage_dir.join(file_name)
    }

    pub fn set<T: Serialize>(&self, key: &str, value: &T) -> Result<(), StorageError> {
        fs::create_dir_all(&self.storage_dir)?;
        let content = serde_json::to_string_pretty(value)?;
        fs::write(self.path_for(key), content)?;
        Ok(())
    }

    /// Invalid JSON is treated as missing, matching the tolerant JS storage
    /// layer. The caller still receives filesystem errors.
    pub fn get<T: DeserializeOwned>(&self, key: &str) -> Result<Option<T>, StorageError> {
        let path = self.path_for(key);
        let content = match fs::read_to_string(path) {
            Ok(content) => content,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error.into()),
        };

        match serde_json::from_str(&content) {
            Ok(value) => Ok(Some(value)),
            Err(error) => {
                eprintln!("Unable to read stored JSON for {key}: {error}");
                Ok(None)
            }
        }
    }

    /// Part of the storage API surface; not used by the current UI flows.
    #[allow(dead_code)]
    pub fn has(&self, key: &str) -> bool {
        self.path_for(key).is_file()
    }

    /// Part of the storage API surface; not used by the current UI flows.
    #[allow(dead_code)]
    pub fn clear(&self) -> Result<(), StorageError> {
        match fs::remove_dir_all(&self.storage_dir) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(error.into()),
        }
    }

    /// Copy old repository-local state only when the new location does not
    /// already contain the same key. Existing user data always wins.
    pub fn migrate_from(&self, legacy_directory: &Path) -> Result<(), StorageError> {
        let source_directory = fs::canonicalize(legacy_directory)
            .or_else(|_| Ok::<PathBuf, io::Error>(legacy_directory.to_path_buf()))?;
        if source_directory == self.storage_dir {
            return Ok(());
        }

        for key in MIGRATABLE_KEYS {
            let source = source_directory.join(format!("{key}.json"));
            let destination = self.path_for(key);
            if destination.is_file() || !source.is_file() {
                continue;
            }
            fs::create_dir_all(&self.storage_dir)?;
            fs::copy(source, destination)?;
        }
        Ok(())
    }
}

pub fn application_data_directory() -> io::Result<PathBuf> {
    let home = home_directory()?;

    if cfg!(target_os = "windows") {
        let root = std::env::var_os("APPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join("AppData").join("Roaming"));
        return Ok(root.join(APPLICATION_DIRECTORY_NAME));
    }

    if cfg!(target_os = "macos") {
        return Ok(home
            .join("Library")
            .join("Application Support")
            .join(APPLICATION_DIRECTORY_NAME));
    }

    let root = std::env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| home.join(".local").join("share"));
    Ok(root.join("slint-music-player"))
}

fn home_directory() -> io::Result<PathBuf> {
    if cfg!(target_os = "windows") {
        if let Some(path) = std::env::var_os("USERPROFILE") {
            return Ok(PathBuf::from(path));
        }
        if let (Some(drive), Some(path)) =
            (std::env::var_os("HOMEDRIVE"), std::env::var_os("HOMEPATH"))
        {
            return Ok(PathBuf::from(drive).join(path));
        }
    }

    std::env::var_os("HOME")
        .map(PathBuf::from)
        .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "home directory is not set"))
}

pub fn legacy_data_directory() -> io::Result<PathBuf> {
    Ok(std::env::current_dir()?.join("data"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_path(name: &str) -> PathBuf {
        std::env::temp_dir().join(format!(
            "slint-music-player-{name}-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ))
    }

    #[test]
    fn writes_pretty_json_and_reads_it_back() {
        let path = temp_path("storage");
        let storage = JsonStorage::new(path.clone());
        storage
            .set("example", &serde_json::json!({"value": 7}))
            .unwrap();
        assert_eq!(
            storage.get::<serde_json::Value>("example").unwrap(),
            Some(serde_json::json!({"value": 7}))
        );
        assert!(storage.has("example"));
        storage.clear().unwrap();
        assert!(!path.exists());
    }

    #[test]
    fn migration_does_not_overwrite_existing_state() {
        let legacy = temp_path("legacy");
        let current = temp_path("current");
        fs::create_dir_all(&legacy).unwrap();
        fs::create_dir_all(&current).unwrap();
        fs::write(legacy.join("songs.json"), "[1]").unwrap();
        fs::write(current.join("songs.json"), "[2]").unwrap();
        fs::write(legacy.join("app_settings.json"), "{}").unwrap();

        let storage = JsonStorage::new(current.clone());
        storage.migrate_from(&legacy).unwrap();
        assert_eq!(
            fs::read_to_string(current.join("songs.json")).unwrap(),
            "[2]"
        );
        assert_eq!(
            fs::read_to_string(current.join("app_settings.json")).unwrap(),
            "{}"
        );

        fs::remove_dir_all(legacy).unwrap();
        fs::remove_dir_all(current).unwrap();
    }
}
