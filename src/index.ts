import * as slint from "slint-ui";
import type { SlintModule } from "./types/type";
import { selectFolder } from "./rfd/main";
import { scanExternalFolder, type Song } from "./files/scanner";
import { storage } from "./files/storage";
import { PlaylistManager } from "./audio/playlist";
import { STORAGE_KEYS, UI_PATHS, PLAYBACK_DEFAULTS, TrackEndReason, TrackEvents } from "./audio/const";
import { initializeAudio, isFormatSupported } from "miniaudio_node";

// Initialize audio device
const audioInit = initializeAudio();
if (audioInit) {
    console.log("Audio device initialized:", audioInit);
}

// Initialize audio player
const playlist = new PlaylistManager({ volume: 0.7 });
// Player state interface for persistence
interface PlayerStateData {
    current_index: number;
    progress: number;
    current_time: number;
    volume: number;
    is_muted: boolean;
    last_played_at: string;
}

async function savePlayerState(state: any) {
    const data: PlayerStateData = {
        current_index: state.current_index,
        progress: state.progress,
        current_time: state.current_time,
        volume: state.volume,
        is_muted: state.is_muted,
        last_played_at: new Date().toISOString()
    };
    await storage.set(STORAGE_KEYS.PLAYER_STATE, data);
}

async function loadPlayerState(state: any, songs: Song[]) {
    const data = await storage.get<PlayerStateData>(STORAGE_KEYS.PLAYER_STATE);
    if (data) {
        state.current_index = data.current_index ?? 0;
        state.progress = data.progress ?? 0.0;
        state.current_time = data.current_time ?? 0;
        state.volume = data.volume ?? 0.7;
        state.is_muted = data.is_muted ?? false;
        
        // Update track info if songs exist
        const song = songs[state.current_index];
        if (song) {
            state.current_title = song.title;
            state.current_artist = song.artist;
            state.current_album = song.album;
            state.current_duration = song.duration;
        }
        console.log("Player state loaded", data);
    }
    return data;
}

/**
 * Convert Song path to audio track path
 */
function getTrackPath(song: Song): string {
    return song.path || "";
}

let songs: Song[] = await storage.get<Song[]>(STORAGE_KEYS.SONGS) || [];
async function playTrack(index: number,state: any) {
            if (index < 0 || index >= songs.length) return;
            
            state.current_index = index;
            const song = songs[index];
            if (song) {
                state.current_title = song.title;
                state.current_artist = song.artist;
                state.current_album = song.album;
                state.current_duration = song.duration;
            }
            state.progress = 0.0;
            state.current_time = 0;
            
            // Play the selected track if in playing state
            if (state.is_playing && song) {
                const trackPath = getTrackPath(song);
            if (trackPath) {
                    playlist.setIndex(index)
                    await playlist.playCurrentTrack()
                }
            }
            await savePlayerState(state);
}
async function main() {
    
    // Initialize audio with existing songs
    if (songs.length > 0) {
        const trackPaths = songs.map(s => s.path).filter(p => p && isFormatSupported(p.split(".").pop()?.toLowerCase() || ""));
        console.log("🎵 Loading tracks:", songs.length, "songs, valid paths:", trackPaths.length);
        if (trackPaths.length > 0) {
            console.log("First track:", trackPaths[0]);
            await playlist.loadTracks(trackPaths);
            console.log("playlist", playlist.getTotalTracks(), "tracks");
        }
    } else {
        console.log("⚠️  No songs found in storage");
    }
    
    try {
        const ui = (await slint.loadFile(UI_PATHS.MAIN_WINDOW)) as unknown as SlintModule;
        const window = new ui.MainWindow();
        const state = window.PlayerState;         

        // Set up event listeners for playlist
        playlist.on(TrackEvents.TRACK_START, (track, index) => {
            console.log(`🎵 Started playing track ${index + 1}`);
        });
        
        playlist.on(TrackEvents.TRACK_END, (track, index, reason) => {
            console.log(`Track ${index + 1} ended: ${reason}`);
            if (reason === TrackEndReason.COMPLETED) {
                state.progress = 0.0;
                state.current_time = 0;
            }
        });
        
        playlist.on(TrackEvents.PLAYLIST_END, () => {
            console.log("Playlist ended");
            state.is_playing = false;
            state.progress = 0.0;
            state.current_time = 0;
        });
        
        // Progress update interval
        setInterval(() => {
            if (state.is_playing) {
                const currentTime = playlist.getCurrentTime();
                const duration = playlist.getDuration();
                if (duration > 0) {
                    const progress = currentTime / duration;
                    state.progress = progress;
                    state.current_time = Math.round(currentTime);
                }
            }
        }, PLAYBACK_DEFAULTS.PROGRESS_INTERVAL_MS);
        
        // Toggle play/pause
        state.toggle_play = async () => {
            if (songs.length === 0) {
                console.log("⚠️  No songs in playlist");    
                return;
            }
            
            state.is_playing = !state.is_playing;
            console.log({is_playing: state.is_playing});
            
            if (state.is_playing) {
                await playlist.resume();
            } else {
                await playlist.pause();
            }
        };
        
        // Play callback
        state.play = async () => {
            if (songs.length === 0) {
                console.log("⚠️  No songs in playlist");
                return;
            }
            
            state.is_playing = true;
            const currentSong = songs[state.current_index];
            if (currentSong && currentSong.path) {
                try {
                    await playlist.goToTrack(state.current_index);
                } catch (error) {
                    console.error("Failed to play:", error);
                    state.is_playing = false;
                }
            }
        };
        
        // Pause callback
        state.pause = () => {
            state.is_playing = false;
            playlist.pause();
        };
        
        // Next track
        state.next_track = async () => {
            state.current_index = (state.current_index + 1) % songs.length;
            const song = songs[state.current_index];
            if (song) {
                state.current_title = song.title;
                state.current_artist = song.artist;
                state.current_album = song.album;
                state.current_duration = song.duration;
            }
            state.progress = 0.0;
            state.current_time = 0;
            
            if (state.is_playing) {
                await playlist.nextTrack();
            }
            await savePlayerState(state);
        };
        
        // Previous track
        state.previous_track = async () => {
            state.current_index = Math.max(0, state.current_index - 1);
            const song = songs[state.current_index];
            if (song) {
                state.current_title = song.title;
                state.current_artist = song.artist;
                state.current_album = song.album;
                state.current_duration = song.duration;
            }
            state.progress = 0.0;
            state.current_time = 0;
            
            if (state.is_playing) {
                await playlist.previousTrack();
            }
            await savePlayerState(state);
        };
        
        // Set playlist
        state.playlist = songs;
        
        // Add songs callback
        state.add_song = async() => {
            try {
                const data = await selectFolder();
                if (!data) return;
                
                const newSongs = await scanExternalFolder(data.path());
                songs = [...songs, ...newSongs];
                state.playlist = songs;
                await storage.set("songs", songs);
                
                // Load new tracks into playlist
                const newTrackPaths = newSongs.map(s => s.path).filter(p => p);
                if (newTrackPaths.length > 0) {
                    for (const path of newTrackPaths) {
                        await playlist.addTrack(path);
                    }
                }
                
                console.log('add_to_playlist', data.name(), data.path());
                await savePlayerState(state);
            } catch(e) {
                console.error({e});
            }
        };
        
        // Select track callback
        state.select_track = async (index: number) => {
            playTrack(index,state);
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
            if (state.is_muted) {
                playlist.setVolume(0);
            } else {
                playlist.setVolume(state.volume);
            }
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
        
        // Load saved player state
        const store_data = await loadPlayerState(state, songs);
        if (store_data) {
            playTrack(store_data.current_index,state);
        }
        // Apply saved volume
        playlist.setVolume(state.is_muted ? 0 : state.volume);
        
        // Implement seek callback
        state.seek = async (position: number) => {
            const duration = playlist.getDuration() || state.current_duration;
            state.progress = position;
            state.current_time = Math.round(position * duration);
            
            await savePlayerState(state);
            await playlist.seek(position);
        };
        
        await window.run();
    } catch (error) {
        console.error("Initialization Error:", error);
    }
}
main()
