import {
  AudioPlayer,
  createAudioPlayer,
  isFormatSupported,
  getAudioMetadata,
} from "miniaudio_node";
import type { AudioPlayerConfig } from "miniaudio_node";

export type Track = string | Buffer;

/**
 * Playlist manager class for handling multiple audio files and buffers
 * with race condition prevention and proper state management.
 */
export class PlaylistManager {
  private player: AudioPlayer;
  private tracks: Track[] = [];
  private currentTrackIndex: number = 0;
  private loop: boolean = false;

  // State management for preventing race conditions
  private monitorInterval: NodeJS.Timeout | null = null;
  private isStopping: boolean = false;
  
  // Event callbacks
  private onTrackStart?: (track: Track, index: number) => void;
  private onTrackEnd?: (
    track: Track,
    index: number,
    reason: "completed" | "manual",
  ) => void;
  private onPlaylistEnd?: () => void;

  constructor(options?: AudioPlayerConfig | undefined) {
    this.player = createAudioPlayer(options);
  }

  /**
   * Load multiple tracks into playlist
   */
  async loadTracks(tracks: Track[]): Promise<void> {
    console.log(`📚 Loading ${tracks.length} tracks into playlist...`);

    const validTracks: Track[] = [];

    for (const track of tracks) {
      if (typeof track === "string") {
        const extension = track.split(".").pop()?.toLowerCase();
        if (!extension || !isFormatSupported(extension)) {
          console.warn(`⚠️  Unsupported format or invalid extension: ${track}`);
          continue;
        }

        // Check file exists
        const fs = await import("node:fs");
        if (!fs.existsSync(track)) {
          console.warn(`⚠️  File not found: ${track}`);
          continue;
        }
        validTracks.push(track);
      } else if (Buffer.isBuffer(track)) {
        // Assume buffers are valid audio data (or let player fail later)
        validTracks.push(track);
      }
    }

    this.tracks = validTracks;
    console.log(`✅ Loaded ${this.tracks.length} valid tracks`);
  }

  /**
   * Add a single track to the end of the playlist
   */
  async addTrack(track: Track): Promise<void> {
    // Validate track
    if (typeof track === "string") {
      const extension = track.split(".")?.pop()?.toLowerCase();
      if (!extension || !isFormatSupported(extension)) {
        throw new Error(`Unsupported format or invalid extension: ${track}`);
      }

      const fs = await import("node:fs");
      if (!fs.existsSync(track)) {
        throw new Error(`File not found: ${track}`);
      }
    }

    this.tracks.push(track);
    console.log(`✅ Added track. Total: ${this.tracks.length}`);
  }

  /**
   * Play current track with lock mechanism to prevent race conditions
   */
  async playCurrentTrack(): Promise<void> {
    if (this.tracks.length === 0) {
      throw new Error("No tracks loaded");
    }


    const currentTrack = this.tracks[this.currentTrackIndex];
    if (!currentTrack) return;
    try {
      if (typeof currentTrack === "string") {
        if (!currentTrack || currentTrack.trim() === "") {
          console.error("❌ Empty string track path");
          return;
        }

        this.player.loadFile(currentTrack);

        // Show track metadata for files and cache duration
        const metadata = getAudioMetadata(currentTrack);
        console.log({metadata});
      } else if (Buffer.isBuffer(currentTrack)) {
        if (currentTrack.length === 0) {
          console.error("❌ Buffer track is empty");
          return;
        }

        const bufferData = Array.from(currentTrack);
        await this.player.loadBuffer(bufferData);
      } else {
        console.error({error: "Invalid track format"});
        return;
      }

      // Play the track
      await this.player.play();

      // Notify listeners
      if (this.onTrackStart) {
        this.onTrackStart(currentTrack, this.currentTrackIndex);
      }

      // Start monitoring playback with proper interval management
      this.monitorPlayback();
    } catch (error) {
      console.error({error});
      throw error;
    }
    
  }

  /**
   * Monitor playback and advance to next track when needed
   */
  private monitorPlayback(): void {
    this.clearMonitorInterval();

    const checkIntervalMs = 500;

    this.monitorInterval = setInterval(() => {
      if (this.isStopping) {
        return;
      }

      try {
        const isPlayerReallyPlaying = this.player.isPlaying();

        if (!isPlayerReallyPlaying) {
          this.clearMonitorInterval();

          const currentTrack = this.tracks[this.currentTrackIndex];
          if (currentTrack && this.onTrackEnd) {
            this.onTrackEnd(currentTrack, this.currentTrackIndex, "completed");
          }

          setImmediate(() => {
            if (!this.isStopping) {
              this.nextTrack();
            }
          });
        }
      } catch (error) {
        console.error({error});
        this.clearMonitorInterval();
      }
    }, checkIntervalMs);
  }

  /**
   * Clear monitoring interval safely
   */
  private clearMonitorInterval(): void {
    if (this.monitorInterval) {
      clearInterval(this.monitorInterval);
      this.monitorInterval = null;
    }
  }

  /**
   * Play next track in playlist
   */
  async nextTrack(): Promise<void> {

    this.currentTrackIndex++;

    if (this.currentTrackIndex >= this.tracks.length) {
      if (this.loop) {
        this.currentTrackIndex = 0;
        console.log({looping: true});
      } else {
        console.log({end_of_playlist: true});
        this.clearMonitorInterval();

        if (this.onPlaylistEnd) {
          this.onPlaylistEnd();
        }
        return;
      }
    }

    // Small delay to prevent immediate successive calls and allow clean transition
    await new Promise((resolve) => setTimeout(resolve, 50));
    await this.playCurrentTrack();
  }

  /**
   * Play previous track
   */
  async previousTrack(): Promise<void> {

    this.currentTrackIndex = Math.max(0, this.currentTrackIndex - 1);
    await this.playCurrentTrack();
  }

  /**
   * Go to specific track index (0-based)
   */
  async goToTrack(index: number): Promise<void> {
    if (index < 0 || index >= this.tracks.length) {
      throw new Error(`Invalid track index: ${index}`);
    }

    this.currentTrackIndex = index;
    await this.playCurrentTrack();
  }

  /**
   * Pause current playback
   */
  pause(): void {
    try {
      this.player.pause();
      this.clearMonitorInterval();
      console.log("⏸️  Paused");
    } catch (error) {
      console.error("Failed to pause:", error);
    }
  }

  /**
   * Resume playback
   */
  async resume(): Promise<void> {
    if (this.data.duration > 0){

      this.player.play();
      this.monitorPlayback();
      console.log("▶️  Resumed from pause");
      return;
    }

    if (this.tracks.length > 0) {
      await this.playCurrentTrack();
    }
  }

  /**
   * Stop playback and reset to beginning
   */
  async stop(): Promise<void> {
    this.isStopping = true;
    this.clearMonitorInterval();

    try {
      this.player.stop();
    } catch (error) {
      console.error({error});
    }

    this.currentTrackIndex = 0;
  }

  /**
   * Skip current track immediately
   */
  async skip(): Promise<void> {
    await this.stop();
    await this.nextTrack();
  }

  /**
   * Remove track from playlist
   */
  removeTrack(index: number): Track | null {
    if (index < 0 || index >= this.tracks.length) {
      return null;
    }

    const removed = this.tracks.splice(index, 1)[0];

    if (index < this.currentTrackIndex) {
      this.currentTrackIndex--;
    } else if (index === this.currentTrackIndex) {
      this.stop();
      if (
        this.tracks.length > 0 &&
        this.currentTrackIndex >= this.tracks.length
      ) {
        this.currentTrackIndex = Math.max(0, this.tracks.length - 1);
      }
    }

    console.log(
      {removed: removed, currentTrackIndex: this.currentTrackIndex, tracksLength: this.tracks.length}
    );
    return removed || null;
  }

  /**
   * Set looping mode
   */
  setLoop(enabled: boolean): void {
    this.loop = enabled;
    console.log({loop: this.loop});
  }

  /**
   * Set volume (0.0 to 1.0)
   */
  setVolume(volume: number): void {
    if (volume < 0 || volume > 1) {
      console.warn("⚠️  Volume must be between 0.0 and 1.0");
      return;
    }
    this.player.setVolume(volume);
    console.log({volume});
  }

  /**
   * Seek to a specific position in the current track
   * Note: miniaudio_node doesn't support native seeking, so we implement a workaround
   * by reloading and playing from the desired position
   */
  async seek(position: number): Promise<void> {
    if (this.tracks.length === 0) {
      console.warn("⚠️  No tracks to seek in");
      return;
    }

    let duration = this.player.getDuration();

    const values = {
      duration,
      position,
    }
    const seekPosition = duration * position;
    if (duration <= 0  || seekPosition < 0 || seekPosition > duration) {
      console.warn({
        error: "invalid seek value",
        values
      })
      return;
    }

    try {
      this.player.seekTo(Number(seekPosition.toFixed(0)));
    } catch (error) {
      console.error({error});
    }
    
  }

  /**
   * Get current playback position in seconds
   */
  getCurrentTime(): number {
    return this.player.getCurrentTime();
  }

  /**
   * Get total duration in seconds
   */
  getDuration(): number {
    return this.player.getDuration();
  }

  /**
   * Get volume
   */
  getVolume(): number {
    return this.player.getVolume();
  }

  /**
   * Get current track index
   */
  getCurrentIndex(): number {
    return this.currentTrackIndex;
  }

  /**
   * Get total tracks
   */
  getTotalTracks(): number {
    return this.tracks.length;
  }

  /**
   * Get playlist status
   */
  getStatus() {
    const currentTrack = this.tracks[this.currentTrackIndex];
    return {
      totalTracks: this.tracks.length,
      currentTrack: this.currentTrackIndex + 1,
      currentTrackPath:
        typeof currentTrack === "string" ? currentTrack : "Buffer",
      loop: this.loop,
      volume: this.player.getVolume(),
      isStopping: this.isStopping,
    };
  }

  /**
   * Event handlers
   */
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

  /**
   * Remove event handlers
   */
  removeListener(event: "trackStart" | "trackEnd" | "playlistEnd"): void {
    switch (event) {
      case "trackStart":
        this.onTrackStart = undefined;
        break;
      case "trackEnd":
        this.onTrackEnd = undefined;
        break;
      case "playlistEnd":
        this.onPlaylistEnd = undefined;
        break;
    }
  }

  /**
   * Cleanup resources - call this when done using the playlist
   */
  async dispose(): Promise<void> {
    await this.stop();
    this.clearMonitorInterval();
    this.tracks = [];
    this.onTrackStart = undefined;
    this.onTrackEnd = undefined;
    this.onPlaylistEnd = undefined;
    console.log("Playlist disposed");
  }
  get data(){
    const currentTime = this.player.getCurrentTime();
    const duration = this.player.getDuration();
    const volume = this.player.getVolume();
    const isPlaying = this.player.isPlaying();
    const state = this.player.getState();
    const currentTrack = this.player.getCurrentFile();
    return {
      isPlaying,
      currentTime,
      duration,
      progress: currentTime / duration,
      volume,
      state,
      currentTrack
    }
  }
}
