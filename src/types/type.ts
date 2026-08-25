import type { ComponentHandle, ImageData, RgbaColor } from "slint-ui";

export type AppView = "player" | "playlist" | "search" | "library" | "settings";
export type Accent = "purple" | "pink" | "green";
export type Language = "system" | "en" | "es";
export type RepeatMode = "off" | "one" | "all";
export type AppError = "none" | "next" | "previous" | "select" | "folder" | "clear" | "playback" | "remove";
export type ScanState = "idle" | "selecting" | "scanning" | "completed" | "error";

export interface SlintSong {
  index: number;
  title: string;
  artist: string;
  album: string;
  duration: number;
  cover_image: ImageData;
}

export interface PlayerStateGlobal {
  current_album: string;
  current_artist: string;
  current_cover_image: ImageData;
  current_duration: number;
  current_index: number;
  current_time: number;
  current_title: string;
  is_muted: boolean;
  is_playing: boolean;
  is_shuffle: boolean;
  playlist: SlintSong[];
  progress: number;
  repeat_mode: RepeatMode;
  volume: number;

  add_song: (dialogTitle: string) => void;
  clear_playlist: () => void;
  next_track: () => void;
  pause: () => void;
  play: () => void;
  previous_track: () => void;
  remove_track: (index: number) => void;
  seek: (position: number) => void;
  select_track: (index: number) => void;
  set_volume: (volume: number) => void;
  toggle_mute: () => void;
  toggle_play: () => void;
  toggle_repeat: () => void;
  toggle_shuffle: () => void;
}

export interface AppStateGlobal {
  accent: Accent;
  current_view: AppView;
  error_code: AppError;
  is_scanning: boolean;
  scan_state: ScanState;
  language: Language;
  scanned_track_count: number;
  search_loading: boolean;
  search_query: string;
  search_results: SlintSong[];

  accent_changed: (accent: string) => void;
  change_view: (view: AppView) => void;
  dismiss_error: () => void;
  language_changed: (language: string) => void;
  search: (query: string) => void;
}

export interface ThemeGlobal {
  accent: RgbaColor;
  accent_hover: RgbaColor;
  accent_muted: RgbaColor;
  focus_ring: RgbaColor;
  selection: RgbaColor;
}

export interface MainWindowInstance extends ComponentHandle {
  PlayerState: PlayerStateGlobal;
  AppState: AppStateGlobal;
  Theme: ThemeGlobal;
}

export interface SlintModule {
  MainWindow: new () => MainWindowInstance;
}
