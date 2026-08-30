use crate::domain::RepeatMode;
use serde::Serialize;
use serde_json::Value;
use std::time::{SystemTime, UNIX_EPOCH};

pub const PERSISTED_PLAYER_STATE_VERSION: u32 = 1;

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct PersistedPlayerState {
    pub version: u32,
    #[serde(rename = "currentIndex")]
    pub current_index: usize,
    #[serde(rename = "currentTime")]
    pub current_time: u64,
    pub volume: f32,
    #[serde(rename = "isMuted")]
    pub is_muted: bool,
    pub shuffle: bool,
    #[serde(rename = "repeatMode")]
    pub repeat_mode: RepeatModeValue,
    pub timestamp: i64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum RepeatModeValue {
    #[default]
    Off,
    One,
    All,
}

impl RepeatModeValue {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Off => "off",
            Self::One => "one",
            Self::All => "all",
        }
    }

    pub fn as_domain(self) -> RepeatMode {
        match self {
            Self::Off => RepeatMode::Off,
            Self::One => RepeatMode::One,
            Self::All => RepeatMode::All,
        }
    }

    pub fn from_domain(mode: RepeatMode) -> Self {
        match mode {
            RepeatMode::Off => Self::Off,
            RepeatMode::One => Self::One,
            RepeatMode::All => Self::All,
        }
    }
}

impl Serialize for RepeatModeValue {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        serializer.serialize_str(self.as_str())
    }
}

pub const DEFAULT_PERSISTED_PLAYER_STATE: PersistedPlayerState = PersistedPlayerState {
    version: PERSISTED_PLAYER_STATE_VERSION,
    current_index: 0,
    current_time: 0,
    volume: 0.7,
    is_muted: false,
    shuffle: false,
    repeat_mode: RepeatModeValue::Off,
    timestamp: 0,
};

fn finite_number(value: Option<&Value>, fallback: f64) -> f64 {
    value
        .and_then(Value::as_f64)
        .filter(|value| value.is_finite())
        .unwrap_or(fallback)
}

fn boolean_value(value: Option<&Value>, fallback: bool) -> bool {
    value.and_then(Value::as_bool).unwrap_or(fallback)
}

fn clamp(value: f64, minimum: f64, maximum: f64) -> f64 {
    value.min(maximum).max(minimum)
}

fn normalize_repeat_mode(record: &serde_json::Map<String, Value>) -> RepeatModeValue {
    if let Some(mode) = record.get("repeatMode").and_then(Value::as_str) {
        if let Some(mode) = match mode {
            "off" => Some(RepeatModeValue::Off),
            "one" => Some(RepeatModeValue::One),
            "all" => Some(RepeatModeValue::All),
            _ => None,
        } {
            return mode;
        }
    }

    if record.get("is_repeat_all").and_then(Value::as_bool) == Some(true)
        || record.get("isRepeatAll").and_then(Value::as_bool) == Some(true)
    {
        return RepeatModeValue::All;
    }
    if record.get("is_repeat").and_then(Value::as_bool) == Some(true)
        || record.get("isRepeat").and_then(Value::as_bool) == Some(true)
    {
        return RepeatModeValue::One;
    }
    if record.get("loop").and_then(Value::as_bool) == Some(true) {
        return RepeatModeValue::All;
    }

    RepeatModeValue::Off
}

pub fn normalize_persisted_player_state(
    value: Option<&Value>,
    playlist_length: usize,
) -> PersistedPlayerState {
    let record = value.and_then(Value::as_object);
    let maximum_index = playlist_length.saturating_sub(1);
    let raw_index = finite_number(
        record.and_then(|record| {
            record
                .get("currentIndex")
                .or_else(|| record.get("current_index"))
                .or_else(|| record.get("currentTrackIndex"))
        }),
        DEFAULT_PERSISTED_PLAYER_STATE.current_index as f64,
    );
    let raw_time = finite_number(
        record.and_then(|record| {
            record
                .get("currentTime")
                .or_else(|| record.get("current_time"))
        }),
        DEFAULT_PERSISTED_PLAYER_STATE.current_time as f64,
    );
    let raw_volume = finite_number(
        record.and_then(|record| record.get("volume")),
        DEFAULT_PERSISTED_PLAYER_STATE.volume as f64,
    );
    let raw_timestamp = finite_number(
        record.and_then(|record| record.get("timestamp")),
        current_timestamp(),
    );

    PersistedPlayerState {
        version: PERSISTED_PLAYER_STATE_VERSION,
        current_index: clamp(raw_index.floor(), 0.0, maximum_index as f64) as usize,
        current_time: raw_time.max(0.0).round() as u64,
        volume: clamp(raw_volume, 0.0, 1.0) as f32,
        is_muted: boolean_value(
            record.and_then(|record| record.get("isMuted").or_else(|| record.get("is_muted"))),
            DEFAULT_PERSISTED_PLAYER_STATE.is_muted,
        ),
        shuffle: boolean_value(
            record.and_then(|record| record.get("shuffle").or_else(|| record.get("is_shuffle"))),
            DEFAULT_PERSISTED_PLAYER_STATE.shuffle,
        ),
        repeat_mode: record.map(normalize_repeat_mode).unwrap_or_default(),
        timestamp: if raw_timestamp > 0.0 {
            raw_timestamp as i64
        } else {
            current_timestamp() as i64
        },
    }
}

fn current_timestamp() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as f64)
        .unwrap_or(0.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migrates_legacy_snake_case_and_clamps_values() {
        let state = normalize_persisted_player_state(
            Some(&serde_json::json!({
                "current_index": -4,
                "current_time": 12,
                "volume": 2,
                "is_muted": true,
                "is_shuffle": true,
                "is_repeat": true
            })),
            3,
        );

        assert_eq!(state.current_index, 0);
        assert_eq!(state.current_time, 12);
        assert_eq!(state.volume, 1.0);
        assert!(state.is_muted);
        assert!(state.shuffle);
        assert_eq!(state.repeat_mode, RepeatModeValue::One);
        assert_eq!(state.version, 1);
    }

    #[test]
    fn migrates_loop_shape_for_empty_playlist() {
        let state = normalize_persisted_player_state(
            Some(&serde_json::json!({
                "currentTrackIndex": 99,
                "currentTime": -5,
                "volume": 0.25,
                "loop": true
            })),
            0,
        );

        assert_eq!(state.current_index, 0);
        assert_eq!(state.current_time, 0);
        assert_eq!(state.volume, 0.25);
        assert_eq!(state.repeat_mode, RepeatModeValue::All);
    }
}
