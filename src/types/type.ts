import type { ComponentHandle, ImageData } from "slint-ui";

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
  current_view: string;
  media_query: string;
  search_results: SlintSong[];
  is_muted: boolean;
  is_playing: boolean;
  is_repeat: boolean;
  is_repeat_all: boolean;
  is_shuffle: boolean;
  playlist: SlintSong[];
  progress: number;
  volume: number;

  add_song: () => void;
  change_view: (view: string) => void;
  clear_playlist: () => void;
  next_track: () => void;
  pause: () => void;
  play: () => void;
  previous_track: () => void;
  search: (query: string) => void;
  seek: (position: number) => void;
  select_track: (index: number) => void;
  set_volume: (volume: number) => void;
  toggle_mute: () => void;
  toggle_play: () => void;
  toggle_repeat: () => void;
  toggle_shuffle: () => void;
}

export interface MainWindowInstance extends ComponentHandle {
  PlayerState: PlayerStateGlobal;
}

export interface SlintModule {
  MainWindow: new () => MainWindowInstance;
}
