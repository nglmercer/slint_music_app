// types/type.ts
import * as slint from "slint-ui";
interface Getter {
    get(): any;
}
interface Setter {
    set(value: any): void;
}
export interface PlayerStateGlobal {
    current_artist: string;  // [cite: 1]
    current_track: string;   // [cite: 1]
    is_playing: boolean;     // [cite: 2]
    progress: number;        // [cite: 2]
    volume: number;          // [cite: 2]
    
    // Callbacks are functions
    skip: () => void;        // 
    toggle_play: () => void; // 
}
export interface MainWindowInstance extends slint.ComponentHandle {
    PlayerState: PlayerStateGlobal;
}

export interface SlintModule {
    MainWindow: new () => MainWindowInstance;    
}