// types/type.ts
import * as slint from "slint-ui";
/*
    current_album: [Getter/Setter],
    current_artist: [Getter/Setter],
    current_duration: [Getter/Setter],
    current_index: [Getter/Setter],
    current_time: [Getter/Setter],
    current_title: [Getter/Setter],
    current_view: [Getter/Setter],
    is_muted: [Getter/Setter],
    is_playing: [Getter/Setter],
    is_repeat: [Getter/Setter],
    is_repeat_all: [Getter/Setter],
    is_shuffle: [Getter/Setter],
    playlist: [Getter/Setter],
    progress: [Getter/Setter],
    volume: [Getter/Setter],
    add_to_playlist: [Getter/Setter],
    change_view: [Getter/Setter],
    next_track: [Getter/Setter],
    pause: [Getter/Setter],
    play: [Getter/Setter],
    previous_track: [Getter/Setter],
    remove_from_playlist: [Getter/Setter],
    seek: [Getter/Setter],
    select_track: [Getter/Setter],
    set_volume: [Getter/Setter],
    toggle_mute: [Getter/Setter],
    toggle_play: [Getter/Setter],
    toggle_repeat: [Getter/Setter],
    toggle_shuffle: [Getter/Setter],
*/
export interface Song {
    title: string;
    artist: string;
    album: string;
    duration: number; // en segundos
    'cover-url': string;
    path: string; // file path to audio
}
export interface PlayerStateGlobal {
    current_album: string;   // [cite: 1]
    current_artist: string;  // [cite: 1]
    current_cover_image: any; // SlintImageData para carátula
    current_duration: number;   // [cite: 1]
    current_index: number;   // [cite: 1]
    current_time: number;   // [cite: 1]
    current_title: string;   // [cite: 1]
    current_view: string;   // [cite: 1]
    is_muted: boolean;     // [cite: 2]
    is_playing: boolean;     // [cite: 2]
    is_repeat: boolean;
    is_shuffle: boolean;
    is_repeat_all: boolean;
    playlist: Song[];
    progress: number;        // [cite: 2]
    volume: number;          // [cite: 2]
    
    // Callbacks are functions
    add_to_playlist: () => void;
    add_song: () => void;
    skip: () => void;
    play: () => void;
    pause: () => void;
    next_track: () => void;
    previous_track: () => void;
    seek: (float: number) => void;
    set_volume: (float: number) => void;
    toggle_play: () => void; 
    toggle_mute: () => void; 
    toggle_shuffle: () => void;
    toggle_repeat: () => void;
    select_track: (int: number) => void;
    remove_from_playlist: (int: number) => void;
    change_view: (string: string) => void;
    clear_playlist: () => void;
}

export interface MainWindowInstance extends slint.ComponentHandle {
    PlayerState: PlayerStateGlobal;
}

export interface SlintModule {
    MainWindow: new () => MainWindowInstance;    
}