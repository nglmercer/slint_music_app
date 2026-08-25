import {
  AudioPlayer,
  createAudioPlayer,
  isFormatSupported,
} from "miniaudio_node";
import type { AudioPlayerConfig } from "miniaudio_node";
import type { Song } from "../files/scanner";
import { TrackEndReason, TrackEvents, PLAYBACK_DEFAULTS } from "./const";
import { createShuffleQueue } from "./shuffle";
import type { RepeatMode } from "./state";

type NativePlaybackState = "Stopped" | "Loaded" | "Playing" | "Paused";
export type Track = string | Buffer;
type TrackStartListener = (track: Track, index: number) => void;
type TrackEndListener = (
  track: Track,
  index: number,
  reason: TrackEndReason,
) => void;
type PlaylistEndListener = () => void;
type PlaylistListener =
  | TrackStartListener
  | TrackEndListener
  | PlaylistEndListener;

/**
 * Owns the audio engine and is the single authoritative playback path.
 * UI actions, automatic completion, and track selection all end up in
 * playCurrentTrack().
 */
export class PlaylistManager {
  private readonly player: AudioPlayer;
  private tracks: Track[] = [];
  public songs: Song[] = [];
  private currentTrackIndex = 0;
  private repeatMode: RepeatMode = "off";
  private shuffle = false;

  private monitorInterval: ReturnType<typeof setInterval> | null = null;
  private playbackGeneration = 0;
  private monitorGeneration = 0;
  private isStopping = false;
  private isTrackLoaded = false;
  private trackStarted = false;
  private trackEndEmitted = false;
  private completionHandled = false;
  private shuffleQueue: number[] = [];
  private shuffleHistory: number[] = [];
  private transitionChain: Promise<void> = Promise.resolve();

  public onTrackStart?: (track: Track, index: number) => void;
  public onTrackEnd?: (
    track: Track,
    index: number,
    reason: TrackEndReason,
  ) => void;
  public onPlaylistEnd?: () => void;
  public onPlaybackError?: (track: Track, index: number, error: unknown) => void;

  constructor(options?: AudioPlayerConfig) {
    this.player = createAudioPlayer(options);
  }

  setIndex(index: number): void {
    if (index >= 0 && index < this.tracks.length) {
      this.currentTrackIndex = Math.floor(index);
      if (this.shuffle) this.removeFromShuffleQueue(this.currentTrackIndex);
    }
  }

  async loadTracks(tracks: Track[]): Promise<void> {
    if (this.isTrackLoaded) await this.stop();
    const validTracks: Track[] = [];
    for (const track of tracks) {
      if (typeof track === "string") {
        const extension = track.split(".").pop()?.toLowerCase();
        if (extension && isFormatSupported(extension)) validTracks.push(track);
      } else if (track.length > 0) {
        validTracks.push(track);
      }
    }

    this.clearMonitorInterval();
    this.playbackGeneration += 1;
    this.tracks = validTracks;
    this.songs = [];
    this.currentTrackIndex = Math.min(
      this.currentTrackIndex,
      Math.max(0, this.tracks.length - 1),
    );
    this.resetPlaybackFlags();
    this.resetShuffleState();
  }

  async addTrack(track: Track): Promise<void> {
    if (typeof track === "string") {
      const extension = track.split(".").pop()?.toLowerCase();
      if (!extension || !isFormatSupported(extension)) {
        throw new Error(`Unsupported format or invalid extension: ${track}`);
      }

      const { stat } = await import("node:fs/promises");
      const stats = await stat(track).catch(() => null);
      if (!stats?.isFile()) {
        throw new Error(`File not found: ${track}`);
      }
    }

    this.tracks.push(track);
    if (this.shuffle) this.shuffleQueue.push(this.tracks.length - 1);
  }

  async loadSongs(songs: Song[]): Promise<void> {
    await this.replaceSongs(songs);
  }

  /**
   * Replace metadata without needlessly interrupting the currently playing
   * file when an external folder is appended to the playlist.
   */
  async replaceSongs(songs: Song[]): Promise<void> {
    await this.enqueueTransition(() => this.replaceSongsInternal(songs));
  }

  private async replaceSongsInternal(songs: Song[]): Promise<void> {
    const oldCurrentPath = this.songs[this.currentTrackIndex]?.path;
    const preserveCurrentPlayback =
      this.isTrackLoaded &&
      typeof oldCurrentPath === "string" &&
      oldCurrentPath === songs[this.currentTrackIndex]?.path;
    const wasTrackStarted = this.trackStarted;

    if (!preserveCurrentPlayback && this.isTrackLoaded) {
      this.stopImmediately();
    }

    this.clearMonitorInterval();
    this.playbackGeneration += 1;
    this.songs = [...songs];
    this.tracks = songs.map((song) => song.path);
    this.currentTrackIndex = Math.min(
      this.currentTrackIndex,
      Math.max(0, this.tracks.length - 1),
    );
    if (preserveCurrentPlayback) {
      this.isStopping = false;
      this.isTrackLoaded = true;
      this.trackStarted = wasTrackStarted;
      this.trackEndEmitted = false;
      this.completionHandled = false;
      if (this.trackStarted) this.monitorPlayback(this.playbackGeneration);
    } else {
      this.resetPlaybackFlags();
    }
    this.resetShuffleState();
  }

  getCurrentTrackMetadata(): Song | null {
    return this.getTrackMetadata(this.currentTrackIndex);
  }

  getTrackMetadata(index: number): Song | null {
    return index >= 0 && index < this.songs.length
      ? this.songs[index] ?? null
      : null;
  }

  /** Load and start the selected track exactly once. */
  async playCurrentTrack(seekToSeconds?: number): Promise<void> {
    if (this.tracks.length === 0) return;

    const track = this.tracks[this.currentTrackIndex];
    if (track === undefined) return;

    this.isStopping = false;
    this.clearMonitorInterval();
    this.stopNativePlayerForTransition();

    const generation = ++this.playbackGeneration;
    this.isTrackLoaded = false;
    this.trackStarted = false;
    this.trackEndEmitted = false;
    this.completionHandled = false;

    try {
      if (typeof track === "string") {
        this.player.loadFile(track);
      } else {
        this.player.loadBuffer(Array.from(track));
      }

      this.player.play();
      this.isTrackLoaded = true;
      this.trackStarted = true;

      try {
        this.onTrackStart?.(track, this.currentTrackIndex);
      } catch (error) {
        console.error("Track-start listener failed:", error);
      }

      const seek = this.validSeekSeconds(seekToSeconds);
      if (seek > 0) this.scheduleSeek(generation, seek);
      this.monitorPlayback(generation);
    } catch (error) {
      this.isTrackLoaded = false;
      this.trackStarted = false;
      this.clearMonitorInterval();
      console.error("Playback failed:", error);
      try {
        this.onPlaybackError?.(track, this.currentTrackIndex, error);
      } catch (listenerError) {
        console.error("Playback-error listener failed:", listenerError);
      }
    }
  }

  private validSeekSeconds(value: number | undefined): number {
    return typeof value === "number" && Number.isFinite(value) && value > 0
      ? value
      : 0;
  }

  private scheduleSeek(generation: number, seekToSeconds: number): void {
    setTimeout(() => {
      if (generation !== this.playbackGeneration || !this.isTrackLoaded) return;

      try {
        const duration = this.player.getDuration();
        if (duration > 0) {
          this.player.seekTo(Math.min(Math.round(seekToSeconds), Math.floor(duration)));
        }
      } catch (error) {
        console.error("Unable to restore playback position:", error);
      }
    }, PLAYBACK_DEFAULTS.SEEK_DELAY_MS);
  }

  /**
   * Only a stopped player at the end of a started track is completion.
   * Loaded, paused, and startup states are deliberately ignored.
   */
  private monitorPlayback(generation: number): void {
    this.clearMonitorInterval();
    this.monitorGeneration = generation;

    this.monitorInterval = setInterval(() => {
      if (
        this.isStopping ||
        generation !== this.playbackGeneration ||
        this.monitorGeneration !== generation ||
        !this.trackStarted
      ) {
        return;
      }

      try {
        const state = String(this.player.getState()) as NativePlaybackState;
        if (state !== "Stopped") return;

        const duration = this.player.getDuration();
        const currentTime = this.player.getCurrentTime();
        const reachedEnd =
          duration > 0 &&
          Number.isFinite(currentTime) &&
          currentTime >= Math.max(0, duration - 0.25);
        if (!reachedEnd || this.completionHandled) return;

        this.completionHandled = true;
        this.clearMonitorInterval();
        this.notifyTrackEnd(TrackEndReason.COMPLETED);
        void this.advanceAfterCompletion(generation);
      } catch (error) {
        console.error("Playback monitor failed:", error);
        this.clearMonitorInterval();
      }
    }, PLAYBACK_DEFAULTS.MONITOR_INTERVAL_MS);
  }

  private async advanceAfterCompletion(generation: number): Promise<void> {
    await this.enqueueTransition(async () => {
      if (generation !== this.playbackGeneration || this.isStopping) return;

      if (this.repeatMode === "one") {
        await this.playCurrentTrack();
        return;
      }

      await this.advanceToNext(false);
    });
  }

  private async advanceToNext(emitManualEnd: boolean): Promise<void> {
    if (this.tracks.length === 0) return;

    this.clearMonitorInterval();
    if (emitManualEnd) this.notifyTrackEnd(TrackEndReason.MANUAL);
    this.stopNativePlayerForTransition();

    const nextIndex = this.pickNextIndex();
    if (nextIndex === null) {
      this.isTrackLoaded = false;
      this.trackStarted = false;
      this.playbackGeneration += 1;
      try {
        this.onPlaylistEnd?.();
      } catch (error) {
        console.error("Playlist-end listener failed:", error);
      }
      return;
    }

    if (this.shuffle && nextIndex !== this.currentTrackIndex) {
      this.shuffleHistory.push(this.currentTrackIndex);
    }
    this.currentTrackIndex = nextIndex;
    await this.playCurrentTrack();
  }

  private pickNextIndex(): number | null {
    if (this.shuffle) {
      if (this.shuffleQueue.length === 0 && this.repeatMode === "all") {
        this.resetShuffleQueue();
      }
      const next = this.shuffleQueue.shift();
      return next === undefined ? null : next;
    }

    if (this.currentTrackIndex + 1 < this.tracks.length) {
      return this.currentTrackIndex + 1;
    }
    return this.repeatMode === "all" ? 0 : null;
  }

  async nextTrack(): Promise<void> {
    await this.enqueueTransition(() => this.advanceToNext(true));
  }

  async previousTrack(): Promise<void> {
    await this.enqueueTransition(() => this.previousTrackInternal());
  }

  private async previousTrackInternal(): Promise<void> {
    if (this.tracks.length === 0) return;

    this.clearMonitorInterval();
    this.notifyTrackEnd(TrackEndReason.MANUAL);
    this.stopNativePlayerForTransition();

    let previousIndex: number;
    if (this.shuffle && this.shuffleHistory.length > 0) {
      previousIndex = this.shuffleHistory.pop()!;
      this.removeFromShuffleQueue(previousIndex);
      this.shuffleQueue.unshift(this.currentTrackIndex);
    } else if (this.currentTrackIndex > 0) {
      previousIndex = this.currentTrackIndex - 1;
    } else {
      previousIndex = this.repeatMode === "all" ? this.tracks.length - 1 : 0;
    }

    this.currentTrackIndex = previousIndex;
    await this.playCurrentTrack();
  }

  async goToTrack(index: number, seekToSeconds?: number): Promise<void> {
    if (index < 0 || index >= this.tracks.length || !Number.isInteger(index)) {
      throw new Error(`Invalid track index: ${index}`);
    }

    await this.enqueueTransition(async () => {
      const previousIndex = this.currentTrackIndex;
      const hadCurrentTrack = this.trackStarted;
      this.clearMonitorInterval();
      this.notifyTrackEnd(TrackEndReason.MANUAL);
      this.stopNativePlayerForTransition();
      if (this.shuffle && hadCurrentTrack && previousIndex !== index) {
        // A manual selection becomes the new history cursor. Remove stale
        // occurrences of the selected track before recording the old one.
        this.shuffleHistory = this.shuffleHistory.filter(
          (historyIndex) => historyIndex !== index,
        );
        if (this.shuffleHistory.at(-1) !== previousIndex) {
          this.shuffleHistory.push(previousIndex);
        }
      }
      this.currentTrackIndex = index;
      if (this.shuffle) this.removeFromShuffleQueue(index);
      await this.playCurrentTrack(seekToSeconds);
    });
  }

  pause(): void {
    void this.enqueueTransition(async () => {
      this.pauseImmediately();
    });
  }

  private pauseImmediately(): void {
    try {
      if (this.isTrackLoaded) this.player.pause();
      this.clearMonitorInterval();
    } catch (error) {
      console.error("Failed to pause:", error);
    }
  }

  async resume(seekToSeconds?: number): Promise<void> {
    await this.enqueueTransition(() => this.resumeInternal(seekToSeconds));
  }

  private async resumeInternal(seekToSeconds?: number): Promise<void> {
    if (this.tracks.length === 0) return;

    this.isStopping = false;
    try {
      const state = String(this.player.getState()) as NativePlaybackState;
      if (this.isTrackLoaded && state !== "Stopped") {
        this.player.play();
        this.monitorPlayback(this.playbackGeneration);
        return;
      }
    } catch (error) {
      console.error("Failed to resume playback:", error);
    }

    await this.playCurrentTrack(seekToSeconds);
  }

  async stop(): Promise<void> {
    await this.enqueueTransition(async () => {
      this.stopImmediately();
    });
  }

  private stopImmediately(): void {
    this.isStopping = true;
    this.clearMonitorInterval();
    this.playbackGeneration += 1;
    this.notifyTrackEnd(TrackEndReason.STOPPED);

    if (this.isTrackLoaded) {
      try {
        this.player.stop();
      } catch (error) {
        console.error("Failed to stop playback:", error);
      }
    }

    this.isTrackLoaded = false;
    this.trackStarted = false;
  }

  async skip(): Promise<void> {
    await this.enqueueTransition(() => this.advanceToNext(true));
  }

  removeTrack(index: number): Track | null {
    if (index < 0 || index >= this.tracks.length) return null;

    const removingCurrentTrack = index === this.currentTrackIndex;
    if (removingCurrentTrack) this.stopImmediately();

    const [removed] = this.tracks.splice(index, 1);
    this.songs.splice(index, 1);
    if (this.shuffle) {
      this.shuffleQueue = this.shuffleQueue
        .filter((queueIndex) => queueIndex !== index)
        .map((queueIndex) => (queueIndex > index ? queueIndex - 1 : queueIndex));
      this.shuffleHistory = this.shuffleHistory
        .filter((historyIndex) => historyIndex !== index)
        .map((historyIndex) => (historyIndex > index ? historyIndex - 1 : historyIndex));
    }

    if (this.tracks.length === 0) {
      this.currentTrackIndex = 0;
    } else if (index < this.currentTrackIndex) {
      this.currentTrackIndex -= 1;
    } else if (this.currentTrackIndex >= this.tracks.length) {
      this.currentTrackIndex = this.tracks.length - 1;
    }

    return removed ?? null;
  }

  setRepeatMode(mode: RepeatMode): void {
    this.repeatMode = mode;
  }

  getRepeatMode(): RepeatMode {
    return this.repeatMode;
  }

  setLoop(enabled: boolean): void {
    this.setRepeatMode(enabled ? "all" : "off");
  }

  setShuffle(enabled: boolean): void {
    this.shuffle = enabled;
    this.shuffleHistory = [];
    if (enabled) this.resetShuffleQueue();
    else this.shuffleQueue = [];
  }

  isShuffleEnabled(): boolean {
    return this.shuffle;
  }

  setVolume(volume: number): void {
    if (!Number.isFinite(volume)) return;
    const normalized = Math.min(1, Math.max(0, volume));
    try {
      this.player.setVolume(normalized);
    } catch (error) {
      console.error("Failed to set volume:", error);
    }
  }

  async seek(position: number): Promise<void> {
    if (this.tracks.length === 0 || !Number.isFinite(position)) return;

    const duration = this.getDuration();
    if (duration <= 0) return;

    const normalized = Math.min(1, Math.max(0, position));
    try {
      this.player.seekTo(Math.round(duration * normalized));
    } catch (error) {
      console.error("Failed to seek:", error);
    }
  }

  async seekSeconds(seconds: number): Promise<void> {
    if (this.tracks.length === 0 || !Number.isFinite(seconds)) return;

    const duration = this.getDuration();
    if (duration <= 0) return;

    try {
      this.player.seekTo(Math.round(Math.min(duration, Math.max(0, seconds))));
    } catch (error) {
      console.error("Failed to seek:", error);
    }
  }

  getCurrentTime(): number {
    try {
      const currentTime = this.player.getCurrentTime();
      return Number.isFinite(currentTime) ? Math.max(0, currentTime) : 0;
    } catch {
      return 0;
    }
  }

  getDuration(): number {
    try {
      const duration = this.player.getDuration();
      return Number.isFinite(duration) ? Math.max(0, duration) : 0;
    } catch {
      return 0;
    }
  }

  getProgress(): number {
    const duration = this.getDuration();
    if (!Number.isFinite(duration) || duration <= 0) return 0;
    return Math.min(1, Math.max(0, this.getCurrentTime() / duration));
  }

  getVolume(): number {
    try {
      const volume = this.player.getVolume();
      return Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : 0;
    } catch {
      return 0;
    }
  }

  getCurrentIndex(): number {
    return this.currentTrackIndex;
  }

  getTotalTracks(): number {
    return this.tracks.length;
  }

  hasLoadedTrack(): boolean {
    return this.isTrackLoaded;
  }

  isPlaying(): boolean {
    try {
      return this.player.isPlaying();
    } catch {
      return false;
    }
  }

  getStatus() {
    const currentTrack = this.tracks[this.currentTrackIndex];
    return {
      totalTracks: this.tracks.length,
      currentTrack: this.tracks.length === 0 ? 0 : this.currentTrackIndex + 1,
      currentTrackPath:
        typeof currentTrack === "string" ? currentTrack : currentTrack ? "Buffer" : null,
      repeatMode: this.repeatMode,
      shuffle: this.shuffle,
      volume: this.getVolume(),
      isStopping: this.isStopping,
    };
  }

  /** Exposes a snapshot for diagnostics and deterministic playlist tests. */
  getUpcomingShuffleQueue(): number[] {
    return [...this.shuffleQueue];
  }

  /** Exposes a snapshot of the previous-track history. */
  getShuffleHistory(): number[] {
    return [...this.shuffleHistory];
  }

  on(
    event: TrackEvents.TRACK_START,
    callback: (track: Track, index: number) => void,
  ): void;
  on(
    event: TrackEvents.TRACK_END,
    callback: (track: Track, index: number, reason: TrackEndReason) => void,
  ): void;
  on(event: TrackEvents.PLAYLIST_END, callback: () => void): void;
  on(event: TrackEvents, callback: PlaylistListener): void {
    switch (event) {
      case TrackEvents.TRACK_START:
        this.onTrackStart = callback as (track: Track, index: number) => void;
        break;
      case TrackEvents.TRACK_END:
        this.onTrackEnd = callback as (
          track: Track,
          index: number,
          reason: TrackEndReason,
        ) => void;
        break;
      case TrackEvents.PLAYLIST_END:
        this.onPlaylistEnd = callback as () => void;
        break;
    }
  }

  removeListener(event: TrackEvents): void {
    if (event === TrackEvents.TRACK_START) this.onTrackStart = undefined;
    if (event === TrackEvents.TRACK_END) this.onTrackEnd = undefined;
    if (event === TrackEvents.PLAYLIST_END) this.onPlaylistEnd = undefined;
  }

  async dispose(): Promise<void> {
    await this.stop();
    this.tracks = [];
    this.songs = [];
    this.onTrackStart = undefined;
    this.onTrackEnd = undefined;
    this.onPlaylistEnd = undefined;
    this.onPlaybackError = undefined;
  }

  get data() {
    let currentTime = 0;
    let duration = 0;
    let volume = 0;
    let isPlaying = false;
    let state: NativePlaybackState = "Stopped";
    let currentTrack: string | null = null;

    try {
      currentTime = this.player.getCurrentTime();
      duration = this.player.getDuration();
      volume = this.player.getVolume();
      isPlaying = this.player.isPlaying();
      state = String(this.player.getState()) as NativePlaybackState;
      currentTrack = this.player.getCurrentFile();
    } catch (error) {
      console.error("Unable to read playback state:", error);
    }

    const safeTime = Number.isFinite(currentTime) ? Math.max(0, currentTime) : 0;
    const safeDuration = Number.isFinite(duration) ? Math.max(0, duration) : 0;
    return {
      isPlaying,
      currentTime: safeTime,
      duration: safeDuration,
      progress: safeDuration > 0 ? Math.min(1, safeTime / safeDuration) : 0,
      volume: Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : 0,
      state,
      currentTrack,
    };
  }

  getCurrentCoverArtPath(): string {
    return this.getCurrentTrackMetadata()?.coverArtPath ?? "";
  }

  private clearMonitorInterval(): void {
    if (this.monitorInterval !== null) {
      clearInterval(this.monitorInterval);
      this.monitorInterval = null;
    }
  }

  private enqueueTransition(operation: () => Promise<void>): Promise<void> {
    const transition = this.transitionChain.then(operation, operation);
    this.transitionChain = transition.catch((error) => {
      console.error("Playback transition failed:", error);
    });
    return transition;
  }

  private stopNativePlayerForTransition(): void {
    if (!this.isTrackLoaded) return;
    try {
      this.player.stop();
    } catch (error) {
      console.error("Failed to stop previous track:", error);
    }
    this.isTrackLoaded = false;
  }

  private notifyTrackEnd(reason: TrackEndReason): void {
    if (!this.trackStarted || this.trackEndEmitted) return;

    const track = this.tracks[this.currentTrackIndex];
    this.trackEndEmitted = true;
    this.trackStarted = false;
    if (track === undefined) return;

    try {
      this.onTrackEnd?.(track, this.currentTrackIndex, reason);
    } catch (error) {
      console.error("Track-end listener failed:", error);
    }
  }

  private resetPlaybackFlags(): void {
    this.isStopping = false;
    this.isTrackLoaded = false;
    this.trackStarted = false;
    this.trackEndEmitted = false;
    this.completionHandled = false;
  }

  private resetShuffleState(): void {
    this.shuffleHistory = [];
    if (this.shuffle) this.resetShuffleQueue();
    else this.shuffleQueue = [];
  }

  private resetShuffleQueue(): void {
    this.shuffleQueue = createShuffleQueue(
      this.tracks.length,
      this.currentTrackIndex,
    );
  }

  private removeFromShuffleQueue(index: number): void {
    this.shuffleQueue = this.shuffleQueue.filter((queueIndex) => queueIndex !== index);
  }
}
