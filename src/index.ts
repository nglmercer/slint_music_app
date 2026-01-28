import * as slint from "slint-ui";
import type { SlintModule } from "./types/type";
import { selectFolder } from "./rfd/main";
import { scanExternalFolder, type Song } from "./files/scanner";
import { storage } from "./files/storage";
import { PlaylistManager } from "./audio/playlist";
import { STORAGE_KEYS, UI_PATHS, PLAYBACK_DEFAULTS, TrackEndReason, TrackEvents } from "./audio/const";
import { loadImageFromFile, SlintImageData } from "./utils/slint-image";

// Player state interface for persistence
interface PlayerStateData {
    current_index: number;
    progress: number;
    current_time: number;
    volume: number;
    is_muted: boolean;
    is_shuffle: boolean;
    is_repeat: boolean;
    last_played_at: string;
}

interface PlayerStateCallbacks {
    toggle_play: () => Promise<void>;
    play: () => Promise<void>;
    pause: () => void;
    next_track: () => Promise<void>;
    previous_track: () => Promise<void>;
    add_song: () => Promise<void>;
    select_track: (index: number) => Promise<void>;
    set_volume: (volume: number) => void;
    toggle_mute: () => void;
    toggle_shuffle: () => void;
    toggle_repeat: () => void;
    seek: (position: number) => Promise<void>;
}

interface PlayerState extends Omit<PlayerStateData, "last_played_at">, PlayerStateCallbacks {
    current_title: string;
    current_artist: string;
    current_album: string;
    current_duration: number;
    is_playing: boolean;
    playlist: Song[];
    current_cover_image: InstanceType<typeof SlintImageData> | null; // Imagen de carátula cargada
}

// Initialize audio player
const playlist = new PlaylistManager({ volume: 0.7 });

/**
 * Update track info in state (sync version, image loading is async)
 */
function updateTrackState(state: PlayerState, index: number, restoreProgress: boolean = false): void {
    const song = playlist.songs[index];
    state.current_index = index;
    
    if (song) {
        state.current_title = song.title;
        state.current_artist = song.artist;
        state.current_album = song.album;
        state.current_duration = song.duration;
    } else {
        state.current_title = "";
        state.current_artist = "";
        state.current_album = "";
        state.current_duration = 0;
    }
    
    // Only reset progress if not restoring from saved state
    if (!restoreProgress) {
        state.progress = 0.0;
        state.current_time = 0;
    }
}

/**
 * Load and update cover image for current track
 */
async function updateCoverImage(state: PlayerState): Promise<void> {
    const coverPath = playlist.getCurrentCoverArtPath();
    
    if (coverPath) {
        console.log(`🖼️ Loading cover art: ${coverPath}`);
        const image = await loadImageFromFile(coverPath);
        if (image) {
            state.current_cover_image = image;
            console.log(`✅ Cover art loaded successfully`);
        } else {
            console.warn(`⚠️ Failed to load cover art from: ${coverPath}`);
        }
    } else {
        console.log(`🖼️ No cover art available for track`);
    }
}

/**
 * Save player state to storage
 */
async function savePlayerState(state: PlayerState): Promise<void> {
    const data: PlayerStateData = {
        current_index: state.current_index,
        progress: state.progress,
        current_time: state.current_time,
        volume: state.volume,
        is_muted: state.is_muted,
        is_shuffle: state.is_shuffle,
        is_repeat: state.is_repeat,
        last_played_at: new Date().toISOString()
    };
    await storage.set(STORAGE_KEYS.PLAYER_STATE, data);
}

/**
 * Load player state from storage
 */
async function loadPlayerState(state: PlayerState): Promise<PlayerStateData | null> {
    const data = await storage.get<PlayerStateData>(STORAGE_KEYS.PLAYER_STATE);
    if (!data) return null;
    
    state.current_index = data.current_index ?? 0;
    state.progress = data.progress ?? 0.0;
    state.current_time = data.current_time ?? 0;
    state.volume = data.volume ?? 0.7;
    state.is_muted = data.is_muted ?? false;
    state.is_shuffle = data.is_shuffle ?? false;
    state.is_repeat = data.is_repeat ?? false;
    
    updateTrackState(state, state.current_index, true);
    console.log("Player state loaded", data);
    
    return data;
}

/**
 * Load songs from storage or scan music
 */
async function loadOrScanMusic(): Promise<void> {
    const savedSongs = await storage.get<Song[]>(STORAGE_KEYS.SONGS);
    if (savedSongs && savedSongs.length > 0) {
        await playlist.loadSongs(savedSongs);
    }
}

/**
 * Convert Song path to audio track path
 */
function getTrackPath(song: Song): string {
    return song.path || "";
}

/**
 * Play a track by index
 */
async function playTrack(state: PlayerState, index: number, restoreProgress: boolean = false): Promise<void> {
    if (index < 0 || index >= playlist.songs.length) return;

    updateTrackState(state, index, restoreProgress);
    
    // Cargar la carátula asíncronamente
    await updateCoverImage(state);

    // Always prepare and play the track, regardless of is_playing state
    const song = playlist.songs[index];
    if (song) {
        const trackPath = getTrackPath(song);
        if (trackPath) {
            playlist.setIndex(index);
            // Pass the saved time if we're restoring progress
            const seekToSeconds = restoreProgress ? state.current_time : undefined;
            await playlist.playCurrentTrack(seekToSeconds);
        }
    }
    await savePlayerState(state);
}

/**
 * Navigate to next track
 */
async function navigateTrack(state: PlayerState, direction: 'next' | 'previous'): Promise<void> {
    const method = direction === 'next' ? playlist.nextTrack.bind(playlist) : playlist.previousTrack.bind(playlist);
    await method();
    
    const newIndex = playlist.getCurrentIndex();
    updateTrackState(state, newIndex);
    
    // Play if it was playing before (use actual player state)
    if (playlist.data.isPlaying) {
        await playlist.playCurrentTrack();
    }
    await savePlayerState(state);
}

/**
 * Setup playlist event listeners
 */
function setupPlaylistListeners(state: PlayerState): void {
    playlist.on(TrackEvents.TRACK_START, (track, index) => {
        console.log(`🎵 Started playing track ${index + 1}`);
        
        // Update track info (is_playing is updated by progress interval from playlist.data)
        updateTrackState(state, index);
        
        // Cargar la carátula asíncronamente cuando cambia la canción
        updateCoverImage(state).catch(err => console.error("Error loading cover:", err));
    });
    
    playlist.on(TrackEvents.TRACK_END, (track, index, reason) => {
        console.log(`Track ${index + 1} ended: ${reason}`);
        if (reason === TrackEndReason.COMPLETED) {
            state.progress = 0.0;
            state.current_time = 0;
        }
        // If playlist ended, update UI
        if (reason === TrackEndReason.COMPLETED && index >= playlist.songs.length - 1) {
            state.is_playing = false;
        }
    });
    
    playlist.on(TrackEvents.PLAYLIST_END, () => {
        console.log("Playlist ended");
        state.is_playing = false;
        state.progress = 0.0;
        state.current_time = 0;
    });
}

/**
 * Setup progress update interval
 */
function setupProgressInterval(state: PlayerState): ReturnType<typeof setInterval> {
    return setInterval(() => {
        // Use playlist.data for accurate playback state
        const playerData = playlist.data;
        if (playerData && playerData.duration > 0) {
            state.is_playing = playerData.isPlaying;
            state.progress = playerData.progress;
            state.current_time = Math.round(playerData.currentTime);
            state.volume = playerData.volume;
        }
    }, PLAYBACK_DEFAULTS.PROGRESS_INTERVAL_MS);
}

/**
 * Setup state callbacks
 */
function setupCallbacks(state: PlayerState): void {
    // Toggle play/pause
    state.toggle_play = async () => {            
        state.is_playing = !state.is_playing;
        console.log({ is_playing: state.is_playing });
        
        if (state.is_playing) {
            await playlist.playCurrentTrack();
        } else {
            playlist.pause();
        }
    };
    
    // Play callback
    state.play = async () => {
        state.is_playing = true;
        await playlist.resume();
    };
    
    // Pause callback
    state.pause = () => {
        state.is_playing = false;
        playlist.pause();
    };
    
    // Next track
    state.next_track = async () => {
        await navigateTrack(state, 'next');
    };
    
    // Previous track
    state.previous_track = async () => {
        await navigateTrack(state, 'previous');
    };
    
    // Set playlist
    state.playlist = playlist.songs;
    
    // Add songs callback
    state.add_song = async () => {
        try {
            const data = await selectFolder();
            if (!data) return;
            
            const newSongs = await scanExternalFolder(data.path());
            playlist.songs = [...playlist.songs, ...newSongs];
            state.playlist = playlist.songs;
            await storage.set(STORAGE_KEYS.SONGS, playlist.songs);
            
            // Load new tracks into playlist
            const newTrackPaths = newSongs.map(s => s.path).filter((p): p is string => !!p);
            for (const path of newTrackPaths) {
                await playlist.addTrack(path);
            }
            
            console.log('add_to_playlist', data.name(), data.path());
            await savePlayerState(state);
        } catch (e) {
            console.error({ e });
        }
    };
    
    // Select track callback
    state.select_track = async (index: number) => {
        await playTrack(state, index);
    };
    
    // Set volume callback
    state.set_volume = (volume: number) => {
        state.volume = volume;
        playlist.setVolume(volume);
        savePlayerState(state);
    };
    
    // Toggle mute callback
    state.toggle_mute = () => {
        state.is_muted = !state.is_muted;
        playlist.setVolume(state.is_muted ? 0 : state.volume);
        savePlayerState(state);
    };
    
    // Toggle shuffle callback
    state.toggle_shuffle = () => {
        state.is_shuffle = !state.is_shuffle;
        savePlayerState(state);
    };
    
    // Toggle repeat callback
    state.toggle_repeat = () => {
        state.is_repeat = !state.is_repeat;
        playlist.setLoop(state.is_repeat);
        savePlayerState(state);
    };
    
    // Implement seek callback
    state.seek = async (position: number) => {
        const duration = playlist.getDuration() || state.current_duration;
        state.progress = position;
        state.current_time = Math.round(position * duration);
        await savePlayerState(state);
        await playlist.seek(position);
    };
}

async function main() {
    await loadOrScanMusic();
    
    try {
        const ui = (await slint.loadFile(UI_PATHS.MAIN_WINDOW)) as unknown as SlintModule;
        const window = new ui.MainWindow();
        const state = window.PlayerState as unknown as PlayerState;
        
        // Initialize state properties
        state.is_playing = false;
        state.is_shuffle = false;
        state.is_repeat = false;
        state.current_title = "";
        state.current_artist = "";
        state.current_album = "";
        state.current_duration = 0;
        // current_cover_image se inicializa a null/undefined por defecto
        
        // Setup event listeners
        setupPlaylistListeners(state);
        
        // Setup callbacks
        setupCallbacks(state);
        
        // Apply saved volume
        playlist.setVolume(state.is_muted ? 0 : state.volume);
        
        // Load saved player state
        const hasSavedState = await loadPlayerState(state);
        if (hasSavedState) {
            // Restore saved progress/time into the playlist manager
            await playlist.loadState(storage, STORAGE_KEYS.PLAYER_STATE);
        }

        // Start progress interval
        const progressInterval = setupProgressInterval(state);

        // Play initial track if applicable (pass restore flag if we have saved state with progress)
        const shouldRestoreProgress = !!(hasSavedState && state.current_time > 0);
        await playTrack(state, state.current_index, shouldRestoreProgress);

        // Note: Seek position is now restored directly in playCurrentTrack
        // The seek happens immediately after the track starts playing
        if (shouldRestoreProgress) {
            console.log(`🔄 Restoring playback position: ${state.current_time}s`);
        }
        
        await window.run();
        
        // Cleanup
        clearInterval(progressInterval);
    } catch (error) {
        console.error("Initialization Error:", error);
    }
}

main()
