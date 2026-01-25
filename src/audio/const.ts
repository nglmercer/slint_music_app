export enum TrackEndReason {
    COMPLETED = "completed",
    MANUAL = "manual",
}
export enum TrackEvents {
    TRACK_START = "trackStart",
    TRACK_END = "trackEnd",
    PLAYLIST_END = "playlistEnd",
}
/*
  on(
    event: "trackStart",
    callback: (track: Track, index: number) => void,
  ): void;
  on(
    event: "trackEnd",
    callback: (
      track: Track,
      index: number,
      reason: "completed" | "manual",
    ) => void,
  ): void;
  on(event: "playlistEnd", callback: () => void): void;
  on(event: string, callback: any): void {
    switch (event) {
      case "trackStart":
        this.onTrackStart = callback;
        break;
      case "trackEnd":
        this.onTrackEnd = callback;
        break;
      case "playlistEnd":
        this.onPlaylistEnd = callback;
        break;
    }
  }


*/