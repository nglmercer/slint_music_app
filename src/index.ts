import * as slint from "slint-ui";
import type { ImageData } from "slint-ui";
import type { SlintModule, PlayerStateGlobal, SlintSong } from "./types/type";
import { selectFolder } from "./rfd/main";
import {
  repairStoredSongs,
  scanExternalFolder,
  type Song,
} from "./files/scanner";
import { cleanupCoverArtCache } from "./files/cover-art";
import { storage } from "./files/storage";
import { PlaylistManager } from "./audio/playlist";
import {
  PLAYBACK_DEFAULTS,
  STORAGE_KEYS,
  TrackEndReason,
  TrackEvents,
  UI_PATHS,
} from "./audio/const";
import {
  DEFAULT_PERSISTED_PLAYER_STATE,
  normalizePersistedPlayerState,
  type PersistedPlayerState,
  type RepeatMode,
} from "./audio/state";
import { EMPTY_IMAGE, loadImageFromFile } from "./utils/slint-image";

const playlist = new PlaylistManager({
  volume: DEFAULT_PERSISTED_PLAYER_STATE.volume,
  autoPlay: false,
});

let currentUiSongs: SlintSong[] = [];
let coverImageRequestId = 0;
let playlistImageRequestId = 0;
let queuedSave: Promise<void> = Promise.resolve();
let pendingRestore: { index: number; time: number } | null = null;

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

function safeIndex(index: number, length: number): number {
  if (length <= 0 || !Number.isFinite(index)) return 0;
  return clamp(Math.floor(index), 0, length - 1);
}

function safeNumber(value: number, fallback = 0): number {
  return Number.isFinite(value) ? value : fallback;
}

function repeatModeFromState(state: PlayerStateGlobal): RepeatMode {
  if (state.is_repeat_all) return "all";
  if (state.is_repeat) return "one";
  return "off";
}

function setRepeatState(state: PlayerStateGlobal, repeatMode: RepeatMode): void {
  state.is_repeat = repeatMode === "one";
  state.is_repeat_all = repeatMode === "all";
}

function updateTrackState(
  state: PlayerStateGlobal,
  index: number,
  restoreProgress = false,
): void {
  const normalizedIndex = safeIndex(index, playlist.songs.length);
  const song = playlist.getTrackMetadata(normalizedIndex);
  state.current_index = normalizedIndex;

  if (song) {
    state.current_title = song.title;
    state.current_artist = song.artist;
    state.current_album = song.album;
    state.current_duration = Math.max(0, Math.round(safeNumber(song.duration)));
  } else {
    state.current_title = "";
    state.current_artist = "";
    state.current_album = "";
    state.current_duration = 0;
  }

  if (!restoreProgress) {
    state.progress = 0;
    state.current_time = 0;
    return;
  }

  const duration = state.current_duration;
  state.current_time = clamp(
    Math.round(Math.max(0, safeNumber(state.current_time))),
    0,
    duration > 0 ? duration : Number.MAX_SAFE_INTEGER,
  );
  state.progress = duration > 0 ? clamp(state.current_time / duration, 0, 1) : 0;
}

const imageCache = new Map<string, Promise<ImageData | null>>();

function cachedImage(filePath: string): Promise<ImageData | null> {
  const existing = imageCache.get(filePath);
  if (existing) return existing;

  const promise = loadImageFromFile(filePath).catch((error) => {
    console.error(`Unable to load cover image ${filePath}:`, error);
    return null;
  });
  imageCache.set(filePath, promise);
  return promise;
}

function invalidateCurrentCoverImage(state: PlayerStateGlobal): number {
  coverImageRequestId += 1;
  state.current_cover_image = EMPTY_IMAGE;
  return coverImageRequestId;
}

/**
 * Clear first, then apply only the newest request. A slow decode from an old
 * track can therefore never restore stale artwork over a newly selected song.
 */
async function updateCoverImage(
  state: PlayerStateGlobal,
  index = playlist.getCurrentIndex(),
): Promise<void> {
  const requestId = invalidateCurrentCoverImage(state);

  const song = playlist.getTrackMetadata(index);
  const coverPath = song?.coverArtPath;
  if (!song || !coverPath) return;

  const image = await cachedImage(coverPath);
  if (
    requestId !== coverImageRequestId ||
    playlist.getCurrentIndex() !== index ||
    state.current_index !== index
  ) {
    return;
  }

  state.current_cover_image = image ?? EMPTY_IMAGE;
}

async function toSlintSong(song: Song, index: number): Promise<SlintSong> {
  const image = song.coverArtPath ? await cachedImage(song.coverArtPath) : null;
  return {
    index,
    title: song.title,
    artist: song.artist,
    album: song.album,
    duration: Math.max(0, Math.round(safeNumber(song.duration))),
    cover_image: image ?? EMPTY_IMAGE,
  };
}

async function refreshPlaylistState(state: PlayerStateGlobal): Promise<void> {
  const requestId = ++playlistImageRequestId;
  const songs = playlist.songs;
  const uiSongs = await Promise.all(
    songs.map((song, index) => toSlintSong(song, index)),
  );
  if (requestId !== playlistImageRequestId) return;

  currentUiSongs = uiSongs;
  state.playlist = uiSongs;
  updateSearchResults(state);
}

function updateSearchResults(state: PlayerStateGlobal): void {
  const query = state.media_query.trim().toLocaleLowerCase();
  if (!query) {
    state.search_results = [];
    return;
  }

  state.search_results = currentUiSongs.filter((song) =>
    [song.title, song.artist, song.album].some((field) =>
      field.toLocaleLowerCase().includes(query),
    ),
  );
}

async function loadOrRepairMusic(): Promise<void> {
  const savedSongs = await storage.get<unknown>(STORAGE_KEYS.SONGS);
  const repaired = await repairStoredSongs(savedSongs);
  await playlist.loadSongs(repaired.songs);

  if (Array.isArray(savedSongs) && repaired.changed) {
    await storage.set(STORAGE_KEYS.SONGS, repaired.songs);
  }

  await cleanupCoverArtCache(
    repaired.songs.flatMap((song) => song.coverArtPath ? [song.coverArtPath] : []),
  );
}

function persistedStateFromUi(state: PlayerStateGlobal): PersistedPlayerState {
  const currentIndex = safeIndex(state.current_index, playlist.songs.length);
  const currentTime = Math.max(0, Math.round(safeNumber(state.current_time)));
  const volume = clamp(safeNumber(state.volume, DEFAULT_PERSISTED_PLAYER_STATE.volume), 0, 1);

  return {
    version: DEFAULT_PERSISTED_PLAYER_STATE.version,
    currentIndex,
    currentTime,
    volume,
    isMuted: Boolean(state.is_muted),
    shuffle: Boolean(state.is_shuffle),
    repeatMode: repeatModeFromState(state),
    timestamp: Date.now(),
  };
}

function savePlayerState(state: PlayerStateGlobal): Promise<void> {
  const snapshot = persistedStateFromUi(state);
  queuedSave = queuedSave
    .catch((error) => {
      console.error("Previous player-state save failed:", error);
    })
    .then(() => storage.set(STORAGE_KEYS.PLAYER_STATE, snapshot));
  return queuedSave;
}

async function loadPlayerState(
  state: PlayerStateGlobal,
): Promise<PersistedPlayerState | null> {
  const raw = await storage.get<unknown>(STORAGE_KEYS.PLAYER_STATE);
  if (raw === null) return null;

  const restored = normalizePersistedPlayerState(raw, playlist.songs.length);
  state.current_index = restored.currentIndex;
  state.current_time = restored.currentTime;
  state.volume = restored.volume;
  state.is_muted = restored.isMuted;
  state.is_shuffle = restored.shuffle;
  setRepeatState(state, restored.repeatMode);

  playlist.setIndex(restored.currentIndex);
  playlist.setShuffle(restored.shuffle);
  playlist.setRepeatMode(restored.repeatMode);
  updateTrackState(state, restored.currentIndex, true);
  return restored;
}

async function startPlayback(state: PlayerStateGlobal): Promise<void> {
  if (playlist.getTotalTracks() === 0) {
    state.is_playing = false;
    return;
  }

  try {
    const restoreTime = playlist.hasLoadedTrack() ? undefined : state.current_time;
    pendingRestore = restoreTime === undefined
      ? null
      : { index: playlist.getCurrentIndex(), time: Math.max(0, restoreTime) };
    await playlist.resume(restoreTime);
    pendingRestore = null;
    state.is_playing = playlist.isPlaying();
  } catch (error) {
    pendingRestore = null;
    state.is_playing = false;
    console.error("Unable to start playback:", error);
  }
}

async function clearPlaylist(state: PlayerStateGlobal): Promise<void> {
  playlistImageRequestId += 1;
  invalidateCurrentCoverImage(state);
  await playlist.stop();
  await playlist.loadSongs([]);
  currentUiSongs = [];
  state.playlist = [];
  state.search_results = [];
  state.current_index = 0;
  state.current_title = "";
  state.current_artist = "";
  state.current_album = "";
  state.current_duration = 0;
  state.current_time = 0;
  state.progress = 0;
  state.is_playing = false;
  await storage.set(STORAGE_KEYS.SONGS, []);
  await savePlayerState(state);
}

function setupPlaylistListeners(state: PlayerStateGlobal): void {
  playlist.on(TrackEvents.TRACK_START, (_track, index) => {
    const restoreTime = pendingRestore?.index === index ? pendingRestore.time : null;
    updateTrackState(state, index, restoreTime !== null);
    if (restoreTime !== null) {
      state.current_time = Math.min(restoreTime, state.current_duration);
      state.progress = state.current_duration > 0
        ? clamp(state.current_time / state.current_duration, 0, 1)
        : 0;
    }
    state.is_playing = true;
    void updateCoverImage(state, index);
    void savePlayerState(state);
  });

  playlist.on(TrackEvents.TRACK_END, (_track, index, reason) => {
    if (reason === TrackEndReason.COMPLETED && state.current_index === index) {
      state.progress = 0;
      state.current_time = 0;
    }
    if (reason === TrackEndReason.STOPPED) state.is_playing = false;
  });

  playlist.on(TrackEvents.PLAYLIST_END, () => {
    state.is_playing = false;
    state.progress = 0;
    state.current_time = 0;
    void savePlayerState(state);
  });

  playlist.onPlaybackError = (_track, index) => {
    updateTrackState(state, index);
    invalidateCurrentCoverImage(state);
    state.is_playing = false;
    void savePlayerState(state);
  };
}

function setupProgressInterval(state: PlayerStateGlobal): ReturnType<typeof setInterval> {
  let lastPersistedAt = 0;
  return setInterval(() => {
    try {
      const playerData = playlist.data;
      const duration = playerData.duration;
      const currentTime = Math.max(0, Math.round(playerData.currentTime));

      state.is_playing = playerData.isPlaying;
      if (duration > 0) {
        state.current_time = Math.min(currentTime, Math.ceil(duration));
        state.progress = clamp(playerData.progress, 0, 1);
      } else if (playlist.hasLoadedTrack()) {
        state.current_time = 0;
        state.progress = 0;
      }

      // `state.volume` is the user's remembered non-muted volume. The native
      // player's zero while muted must not overwrite it.
      if (!state.is_muted && Number.isFinite(playerData.volume)) {
        state.volume = clamp(playerData.volume, 0, 1);
      }

      if (Date.now() - lastPersistedAt >= 5000) {
        lastPersistedAt = Date.now();
        void savePlayerState(state);
      }
    } catch (error) {
      console.error("Playback state update failed:", error);
    }
  }, PLAYBACK_DEFAULTS.PROGRESS_INTERVAL_MS);
}

function setupCallbacks(state: PlayerStateGlobal): void {
  state.pause = () => {
    playlist.pause();
    state.is_playing = false;
    void savePlayerState(state);
  };

  state.play = async () => {
    await startPlayback(state);
  };

  state.toggle_play = async () => {
    if (state.is_playing) state.pause();
    else await startPlayback(state);
  };

  state.next_track = async () => {
    try {
      await playlist.nextTrack();
      const nextIndex = playlist.getCurrentIndex();
      if (state.current_index !== nextIndex) {
        updateTrackState(state, nextIndex);
        void updateCoverImage(state, nextIndex);
      }
      await savePlayerState(state);
    } catch (error) {
      state.is_playing = false;
      console.error("Unable to advance to next track:", error);
    }
  };

  state.previous_track = async () => {
    try {
      await playlist.previousTrack();
      const previousIndex = playlist.getCurrentIndex();
      if (state.current_index !== previousIndex) {
        updateTrackState(state, previousIndex);
        void updateCoverImage(state, previousIndex);
      }
      await savePlayerState(state);
    } catch (error) {
      state.is_playing = false;
      console.error("Unable to go to previous track:", error);
    }
  };

  state.select_track = async (index: number) => {
    if (index < 0 || index >= playlist.getTotalTracks()) return;
    // Clear the old selection immediately. If decoding/loading the new audio
    // fails, stale metadata and artwork still cannot remain on screen.
    updateTrackState(state, index);
    invalidateCurrentCoverImage(state);
    try {
      await playlist.goToTrack(index);
      await savePlayerState(state);
    } catch (error) {
      console.error("Unable to select track:", error);
    }
  };

  state.set_volume = (volume: number) => {
    if (!Number.isFinite(volume)) return;
    const normalized = clamp(volume, 0, 1);
    state.volume = normalized;
    // Changing the slider is an explicit unmute action.
    state.is_muted = false;
    playlist.setVolume(normalized);
    void savePlayerState(state);
  };

  state.toggle_mute = () => {
    state.is_muted = !state.is_muted;
    playlist.setVolume(state.is_muted ? 0 : state.volume);
    void savePlayerState(state);
  };

  state.toggle_shuffle = () => {
    state.is_shuffle = !state.is_shuffle;
    playlist.setShuffle(state.is_shuffle);
    void savePlayerState(state);
  };

  state.toggle_repeat = () => {
    const current = playlist.getRepeatMode();
    const next: RepeatMode = current === "off"
      ? "one"
      : current === "one"
        ? "all"
        : "off";
    playlist.setRepeatMode(next);
    setRepeatState(state, next);
    void savePlayerState(state);
  };

  state.seek = async (position: number) => {
    if (!Number.isFinite(position)) return;
    const normalized = clamp(position, 0, 1);
    const duration = Math.max(0, safeNumber(playlist.getDuration(), state.current_duration));
    state.progress = normalized;
    state.current_time = Math.round(normalized * duration);
    await playlist.seek(normalized);
    await savePlayerState(state);
  };

  state.add_song = async () => {
    try {
      const selectedFolder = await selectFolder();
      if (!selectedFolder) return;

      const newSongs = await scanExternalFolder(selectedFolder.path());
      const existingPaths = new Set(playlist.songs.map((song) => song.path));
      const songsToAdd = newSongs.filter((song) => !existingPaths.has(song.path));
      if (songsToAdd.length === 0) return;

      await playlist.replaceSongs([...playlist.songs, ...songsToAdd]);
      await storage.set(STORAGE_KEYS.SONGS, playlist.songs);
      await refreshPlaylistState(state);
      await savePlayerState(state);
    } catch (error) {
      console.error("Unable to add songs:", error);
    }
  };

  state.search = (query: string) => {
    state.media_query = query;
    updateSearchResults(state);
  };

  state.change_view = (view: string) => {
    const validViews = new Set(["player", "playlists", "search", "library", "settings"]);
    state.current_view = validViews.has(view) ? view : "player";
  };

  state.clear_playlist = () => {
    void clearPlaylist(state).catch((error) => {
      console.error("Unable to clear playlist:", error);
    });
  };

  state.playlist = [];
  state.search_results = [];
}

async function main(): Promise<void> {
  let progressInterval: ReturnType<typeof setInterval> | null = null;
  let appState: PlayerStateGlobal | null = null;
  try {
    await loadOrRepairMusic();

    const ui = (await slint.loadFile(UI_PATHS.MAIN_WINDOW)) as unknown as SlintModule;
    const window = new ui.MainWindow();
    const state = window.PlayerState as unknown as PlayerStateGlobal;
    appState = state;

    state.is_playing = false;
    state.is_shuffle = DEFAULT_PERSISTED_PLAYER_STATE.shuffle;
    state.is_repeat = false;
    state.is_repeat_all = false;
    state.current_title = "";
    state.current_artist = "";
    state.current_album = "";
    state.current_duration = 0;
    state.current_index = 0;
    state.current_time = 0;
    state.progress = 0;
    state.volume = DEFAULT_PERSISTED_PLAYER_STATE.volume;
    state.is_muted = false;
    state.current_view = "player";
    state.media_query = "";
    state.current_cover_image = EMPTY_IMAGE;

    setupPlaylistListeners(state);
    setupCallbacks(state);
    await refreshPlaylistState(state);

    const restored = await loadPlayerState(state);
    if (!restored) {
      playlist.setIndex(0);
      playlist.setShuffle(false);
      playlist.setRepeatMode("off");
      updateTrackState(state, 0);
    }

    playlist.setVolume(state.is_muted ? 0 : state.volume);
    setRepeatState(state, playlist.getRepeatMode());
    await updateCoverImage(state, playlist.getCurrentIndex());

    // Restore selection, metadata, artwork, and position without surprising
    // the user with autoplay. The first Play action can use current_time.
    progressInterval = setupProgressInterval(state);
    await window.run();
  } catch (error) {
    console.error("Initialization error:", error);
  } finally {
    if (progressInterval !== null) clearInterval(progressInterval);
    if (appState !== null) {
      try {
        await savePlayerState(appState);
      } catch (error) {
        console.error("Final player-state save failed:", error);
      }
    }
    try {
      await playlist.dispose();
    } catch (error) {
      console.error("Cleanup error:", error);
    }
  }
}

void main();
