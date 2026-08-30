use crate::domain::{RepeatMode, Song, TrackEndReason};
use crate::shuffle::create_shuffle_queue;
use rodio::{Decoder, DeviceSinkBuilder, MixerDeviceSink, Player as RodioPlayer};
use std::fs::File;
use std::path::Path;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const DEFAULT_VOLUME: f32 = 0.7;

#[derive(Debug, thiserror::Error)]
pub enum PlaybackError {
    #[error("the playlist is empty")]
    EmptyPlaylist,
    #[error("audio output is unavailable: {0}")]
    Output(String),
    #[error("unable to decode {path}: {message}")]
    Decode { path: String, message: String },
    #[error("unable to seek: {0}")]
    Seek(String),
    #[error("invalid track index: {0}")]
    InvalidIndex(usize),
}

#[derive(Clone, Debug, PartialEq)]
pub enum PlaybackEvent {
    TrackStarted(usize),
    TrackEnded {
        index: usize,
        reason: TrackEndReason,
    },
    PlaylistEnded,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct PlaybackSnapshot {
    pub is_playing: bool,
    pub current_time: Duration,
    pub duration: Duration,
    pub progress: f32,
    pub volume: f32,
}

struct AudioBackend {
    output: MixerDeviceSink,
    player: RodioPlayer,
}

impl AudioBackend {
    fn open(volume: f32) -> Result<Self, PlaybackError> {
        let mut output = DeviceSinkBuilder::open_default_sink()
            .map_err(|error| PlaybackError::Output(error.to_string()))?;
        output.log_on_drop(false);
        let player = RodioPlayer::connect_new(output.mixer());
        player.set_volume(volume);
        Ok(Self { output, player })
    }

    fn stop(&self) {
        self.player.stop();
    }

    fn pause(&self) {
        self.player.pause();
    }

    fn play(&self) {
        self.player.play();
    }

    fn set_volume(&self, volume: f32) {
        self.player.set_volume(volume);
    }

    fn volume(&self) -> f32 {
        self.player.volume()
    }

    fn is_paused(&self) -> bool {
        self.player.is_paused()
    }

    fn is_empty(&self) -> bool {
        self.player.empty()
    }

    fn position(&self) -> Duration {
        self.player.get_pos()
    }

    fn seek(&self, position: Duration) -> Result<(), PlaybackError> {
        self.player
            .try_seek(position)
            .map_err(|error| PlaybackError::Seek(error.to_string()))
    }

    fn load(&self, path: &Path) -> Result<(), PlaybackError> {
        let file = File::open(path).map_err(|error| PlaybackError::Decode {
            path: path.display().to_string(),
            message: error.to_string(),
        })?;
        let decoder = Decoder::try_from(file).map_err(|error| PlaybackError::Decode {
            path: path.display().to_string(),
            message: error.to_string(),
        })?;

        self.player.stop();
        self.player.append(decoder);
        self.player.play();
        Ok(())
    }
}

/// The production playback boundary. All track transitions pass through this
/// type so manual actions and natural completion share the same state rules.
pub struct PlaylistManager {
    songs: Vec<Song>,
    current_index: usize,
    repeat_mode: RepeatMode,
    shuffle: bool,
    shuffle_queue: Vec<usize>,
    shuffle_history: Vec<usize>,
    volume: f32,
    backend: Option<AudioBackend>,
    track_loaded: bool,
    track_started: bool,
    completion_handled: bool,
}

impl PlaylistManager {
    pub fn new(volume: f32) -> Self {
        let volume = clamp_volume(volume);
        let backend = match AudioBackend::open(volume) {
            Ok(backend) => Some(backend),
            Err(error) => {
                eprintln!("Audio output unavailable until playback is requested: {error}");
                None
            }
        };

        Self {
            songs: Vec::new(),
            current_index: 0,
            repeat_mode: RepeatMode::Off,
            shuffle: false,
            shuffle_queue: Vec::new(),
            shuffle_history: Vec::new(),
            volume,
            backend,
            track_loaded: false,
            track_started: false,
            completion_handled: false,
        }
    }

    pub fn songs(&self) -> &[Song] {
        &self.songs
    }

    pub fn current_index(&self) -> usize {
        self.current_index
    }

    pub fn current_song(&self) -> Option<&Song> {
        self.songs.get(self.current_index)
    }

    pub fn is_empty(&self) -> bool {
        self.songs.is_empty()
    }

    pub fn has_loaded_track(&self) -> bool {
        self.track_loaded
    }

    pub fn is_playing(&self) -> bool {
        self.track_loaded
            && self.track_started
            && self
                .backend
                .as_ref()
                .is_some_and(|backend| !backend.is_paused() && !backend.is_empty())
    }

    pub fn volume(&self) -> f32 {
        self.backend
            .as_ref()
            .map(AudioBackend::volume)
            .unwrap_or(self.volume)
    }

    pub fn repeat_mode(&self) -> RepeatMode {
        self.repeat_mode
    }

    pub fn set_index(&mut self, index: usize) {
        if self.songs.is_empty() {
            self.current_index = 0;
            return;
        }

        self.current_index = index.min(self.songs.len() - 1);
        if self.shuffle {
            self.shuffle_queue
                .retain(|queued| *queued != self.current_index);
        }
    }

    /// Replace metadata without needlessly interrupting a currently loaded
    /// track when a folder scan only appends songs.
    ///
    /// The current track is followed by *path*, not by index: a rescan that
    /// removes a file earlier in the list shifts every index after it, and
    /// matching on index would silently cut playback over to a different song.
    pub fn replace_songs(&mut self, songs: Vec<Song>) {
        let old_path = self.current_song().map(|song| song.path.clone());
        let new_index = old_path
            .as_deref()
            .and_then(|path| songs.iter().position(|song| song.path == path));
        let preserve_current = self.track_loaded && new_index.is_some();

        if !preserve_current {
            self.stop_backend();
        }

        self.songs = songs;
        if self.songs.is_empty() {
            self.current_index = 0;
        } else {
            self.current_index = new_index.unwrap_or_else(|| {
                // The track is gone; stay at the same position in the list so
                // the selection lands on whatever took its place.
                self.current_index.min(self.songs.len() - 1)
            });
        }

        if !preserve_current {
            self.track_loaded = false;
            self.track_started = false;
            self.completion_handled = false;
        }
        self.reset_shuffle_state();
    }

    pub fn set_repeat_mode(&mut self, mode: RepeatMode) {
        self.repeat_mode = mode;
    }

    pub fn set_shuffle(&mut self, enabled: bool) {
        self.shuffle = enabled;
        self.shuffle_history.clear();
        if enabled {
            self.reset_shuffle_queue();
        } else {
            self.shuffle_queue.clear();
        }
    }

    pub fn set_volume(&mut self, volume: f32) {
        if !volume.is_finite() {
            return;
        }

        self.volume = clamp_volume(volume);
        if let Some(backend) = &self.backend {
            backend.set_volume(self.volume);
        }
    }

    pub fn snapshot(&self) -> PlaybackSnapshot {
        let duration = self
            .current_song()
            .map(|song| Duration::from_secs(song.duration))
            .unwrap_or_default();
        let current_time = self
            .backend
            .as_ref()
            .map(AudioBackend::position)
            .unwrap_or_default();
        let current_time = if duration.is_zero() {
            current_time
        } else {
            current_time.min(duration)
        };
        let progress = if duration.is_zero() {
            0.0
        } else {
            (current_time.as_secs_f32() / duration.as_secs_f32()).clamp(0.0, 1.0)
        };

        PlaybackSnapshot {
            is_playing: self.is_playing(),
            current_time,
            duration,
            progress,
            volume: self.volume(),
        }
    }

    pub fn play_current_track(
        &mut self,
        seek_to_seconds: Option<u64>,
    ) -> Result<Vec<PlaybackEvent>, PlaybackError> {
        if self.songs.is_empty() {
            return Ok(Vec::new());
        }

        let path = self
            .current_song()
            .map(|song| song.path.clone())
            .ok_or(PlaybackError::EmptyPlaylist)?;
        if self.backend.is_none() {
            self.backend = Some(AudioBackend::open(self.volume)?);
        }
        let backend = self
            .backend
            .as_ref()
            .ok_or_else(|| PlaybackError::Output("no output device is available".to_string()))?;

        backend.load(Path::new(&path))?;
        self.track_loaded = true;
        self.track_started = true;
        self.completion_handled = false;

        if let Some(seconds) = seek_to_seconds.filter(|seconds| *seconds > 0) {
            let duration = self.songs[self.current_index].duration;
            let target = seconds.min(duration);
            if target > 0 {
                // Restoring the position should not prevent the track from
                // starting if a particular decoder does not support seeking.
                if let Err(error) = backend.seek(Duration::from_secs(target)) {
                    eprintln!("Unable to restore position for {path}: {error}");
                }
            }
        }

        Ok(vec![PlaybackEvent::TrackStarted(self.current_index)])
    }

    pub fn resume(
        &mut self,
        seek_to_seconds: Option<u64>,
    ) -> Result<Vec<PlaybackEvent>, PlaybackError> {
        if self.songs.is_empty() {
            return Ok(Vec::new());
        }

        if self.track_loaded {
            if let Some(backend) = &self.backend {
                backend.play();
                self.track_started = true;
                return Ok(Vec::new());
            }
        }

        self.play_current_track(seek_to_seconds)
    }

    pub fn pause(&mut self) {
        if self.track_loaded {
            if let Some(backend) = &self.backend {
                backend.pause();
            }
        }
    }

    pub fn stop(&mut self) -> Vec<PlaybackEvent> {
        let mut events = Vec::new();
        if self.track_started {
            events.push(PlaybackEvent::TrackEnded {
                index: self.current_index,
                reason: TrackEndReason::Stopped,
            });
        }
        self.stop_backend();
        self.track_loaded = false;
        self.track_started = false;
        self.completion_handled = false;
        events
    }

    pub fn next_track(&mut self) -> Result<Vec<PlaybackEvent>, PlaybackError> {
        self.advance(true)
    }

    pub fn previous_track(&mut self) -> Result<Vec<PlaybackEvent>, PlaybackError> {
        if self.songs.is_empty() {
            return Ok(Vec::new());
        }

        let mut events = self.end_current_manually();
        let previous_index = if self.shuffle && !self.shuffle_history.is_empty() {
            let previous = self.shuffle_history.pop().unwrap_or(self.current_index);
            self.shuffle_queue.retain(|queued| *queued != previous);
            self.shuffle_queue.insert(0, self.current_index);
            previous
        } else if self.current_index > 0 {
            self.current_index - 1
        } else if self.repeat_mode == RepeatMode::All {
            self.songs.len() - 1
        } else {
            0
        };

        self.current_index = previous_index;
        events.extend(self.play_current_track(None)?);
        Ok(events)
    }

    pub fn select_track(&mut self, index: usize) -> Result<Vec<PlaybackEvent>, PlaybackError> {
        if index >= self.songs.len() {
            return Err(PlaybackError::InvalidIndex(index));
        }

        let previous_index = self.current_index;
        let had_current = self.track_started;
        let mut events = self.end_current_manually();
        if self.shuffle && had_current && previous_index != index {
            self.shuffle_history.retain(|entry| *entry != index);
            if self.shuffle_history.last().copied() != Some(previous_index) {
                self.shuffle_history.push(previous_index);
            }
        }
        self.current_index = index;
        self.shuffle_queue.retain(|queued| *queued != index);
        events.extend(self.play_current_track(None)?);
        Ok(events)
    }

    pub fn seek_fraction(&self, position: f32) -> Result<(), PlaybackError> {
        if self.songs.is_empty() || !position.is_finite() {
            return Ok(());
        }

        let duration = self
            .current_song()
            .map(|song| song.duration)
            .unwrap_or_default();
        if duration == 0 {
            return Ok(());
        }

        let seconds = (position.clamp(0.0, 1.0) * duration as f32).round() as u64;
        if let Some(backend) = &self.backend {
            backend.seek(Duration::from_secs(seconds))?;
        }
        Ok(())
    }

    pub fn remove_track(&mut self, index: usize) -> Option<Song> {
        if index >= self.songs.len() {
            return None;
        }

        if index == self.current_index {
            self.stop_backend();
            self.track_loaded = false;
            self.track_started = false;
            self.completion_handled = false;
        }

        let removed = self.songs.remove(index);
        self.shuffle_queue = self
            .shuffle_queue
            .iter()
            .filter(|queued| **queued != index)
            .map(|queued| {
                if *queued > index {
                    *queued - 1
                } else {
                    *queued
                }
            })
            .collect();
        self.shuffle_history = self
            .shuffle_history
            .iter()
            .filter(|entry| **entry != index)
            .map(|entry| if *entry > index { *entry - 1 } else { *entry })
            .collect();

        if self.songs.is_empty() {
            self.current_index = 0;
        } else if index < self.current_index {
            self.current_index -= 1;
        } else if self.current_index >= self.songs.len() {
            self.current_index = self.songs.len() - 1;
        }

        Some(removed)
    }

    /// Poll the audio queue from the UI timer. Rodio has no track-completed
    /// callback, so this is the single completion edge and is generation-safe
    /// because manual transitions stop the old queue and clear the flags.
    pub fn poll(&mut self) -> Result<Vec<PlaybackEvent>, PlaybackError> {
        if !self.track_loaded || !self.track_started || self.completion_handled {
            return Ok(Vec::new());
        }

        let ended = self
            .backend
            .as_ref()
            .is_some_and(|backend| backend.is_empty() && !backend.is_paused());
        if !ended {
            return Ok(Vec::new());
        }

        self.completion_handled = true;
        self.track_loaded = false;
        self.track_started = false;
        let ended_index = self.current_index;
        let mut events = vec![PlaybackEvent::TrackEnded {
            index: ended_index,
            reason: TrackEndReason::Completed,
        }];

        if self.repeat_mode == RepeatMode::One {
            events.extend(self.play_current_track(None)?);
            return Ok(events);
        }

        let next = self.pick_next_index();
        let Some(next) = next else {
            events.push(PlaybackEvent::PlaylistEnded);
            return Ok(events);
        };

        if self.shuffle && next != self.current_index {
            self.shuffle_history.push(self.current_index);
        }
        self.current_index = next;
        events.extend(self.play_current_track(None)?);
        Ok(events)
    }

    fn advance(&mut self, emit_manual_end: bool) -> Result<Vec<PlaybackEvent>, PlaybackError> {
        if self.songs.is_empty() {
            return Ok(Vec::new());
        }

        let mut events = if emit_manual_end {
            self.end_current_manually()
        } else {
            Vec::new()
        };
        let next = self.pick_next_index();
        let Some(next) = next else {
            self.track_loaded = false;
            self.track_started = false;
            events.push(PlaybackEvent::PlaylistEnded);
            return Ok(events);
        };

        if self.shuffle && next != self.current_index {
            self.shuffle_history.push(self.current_index);
        }
        self.current_index = next;
        events.extend(self.play_current_track(None)?);
        Ok(events)
    }

    fn end_current_manually(&mut self) -> Vec<PlaybackEvent> {
        let events = if self.track_started {
            vec![PlaybackEvent::TrackEnded {
                index: self.current_index,
                reason: TrackEndReason::Manual,
            }]
        } else {
            Vec::new()
        };
        self.stop_backend();
        self.track_loaded = false;
        self.track_started = false;
        self.completion_handled = false;
        events
    }

    fn pick_next_index(&mut self) -> Option<usize> {
        if self.shuffle {
            if self.shuffle_queue.is_empty() && self.repeat_mode == RepeatMode::All {
                self.reset_shuffle_queue();
            }
            return self
                .shuffle_queue
                .first()
                .copied()
                .map(|_| self.shuffle_queue.remove(0));
        }

        if self.current_index + 1 < self.songs.len() {
            Some(self.current_index + 1)
        } else if self.repeat_mode == RepeatMode::All {
            Some(0)
        } else {
            None
        }
    }

    fn stop_backend(&self) {
        if let Some(backend) = &self.backend {
            backend.stop();
        }
    }

    fn reset_shuffle_state(&mut self) {
        self.shuffle_history.clear();
        if self.shuffle {
            self.reset_shuffle_queue();
        } else {
            self.shuffle_queue.clear();
        }
    }

    fn reset_shuffle_queue(&mut self) {
        let track_count = self.songs.len();
        let current_index = self.current_index;
        let mut seed = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos() as u64;
        seed ^= track_count as u64;
        seed ^= current_index as u64;
        self.shuffle_queue = create_shuffle_queue(track_count, current_index, || {
            // Small local PRNG: queue randomization does not need
            // cryptographic randomness and this keeps the playback core lean.
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            seed as f64 / u64::MAX as f64
        });
    }
}

impl Drop for PlaylistManager {
    fn drop(&mut self) {
        self.stop_backend();
        // Keep the output field explicitly used so its lifetime remains
        // obvious next to the player it owns.
        let _ = self.backend.as_ref().map(|backend| &backend.output);
    }
}

fn clamp_volume(value: f32) -> f32 {
    if value.is_finite() {
        value.clamp(0.0, 1.0)
    } else {
        DEFAULT_VOLUME
    }
}
