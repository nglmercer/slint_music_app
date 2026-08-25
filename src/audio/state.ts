export type RepeatMode = "off" | "one" | "all";

export const PERSISTED_PLAYER_STATE_VERSION = 1 as const;

/**
 * The only shape written to the player-state storage key.
 *
 * Keep this independent from Slint's property naming convention. Slint uses
 * snake_case in JavaScript while persisted data uses the explicit camelCase
 * names below.
 */
export interface PersistedPlayerState {
  version: typeof PERSISTED_PLAYER_STATE_VERSION;
  currentIndex: number;
  currentTime: number;
  volume: number;
  isMuted: boolean;
  shuffle: boolean;
  repeatMode: RepeatMode;
  timestamp: number;
}

export const DEFAULT_PERSISTED_PLAYER_STATE: Omit<
  PersistedPlayerState,
  "timestamp"
> = {
  version: PERSISTED_PLAYER_STATE_VERSION,
  currentIndex: 0,
  currentTime: 0,
  volume: 0.7,
  isMuted: false,
  shuffle: false,
  repeatMode: "off",
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : null;
}

function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function booleanValue(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

function normalizeRepeatMode(record: Record<string, unknown>): RepeatMode {
  const repeatMode = record.repeatMode;
  if (repeatMode === "off" || repeatMode === "one" || repeatMode === "all") {
    return repeatMode;
  }

  // Migrate the two boolean formats used by previous versions.
  if (record.is_repeat_all === true || record.isRepeatAll === true) {
    return "all";
  }
  if (record.is_repeat === true || record.isRepeat === true) {
    return "one";
  }
  if (record.loop === true) {
    return "all";
  }

  return "off";
}

/**
 * Read current and legacy player-state objects safely.
 *
 * This is deliberately tolerant: a malformed or old file should reset only
 * the invalid fields instead of producing NaN, undefined, or -1 in the UI.
 */
export function normalizePersistedPlayerState(
  value: unknown,
  playlistLength: number,
): PersistedPlayerState {
  const record = asRecord(value) ?? {};
  const maximumIndex = Math.max(0, Math.floor(playlistLength) - 1);

  const rawIndex = finiteNumber(
    record.currentIndex ?? record.current_index ?? record.currentTrackIndex,
    DEFAULT_PERSISTED_PLAYER_STATE.currentIndex,
  );
  const rawTime = finiteNumber(
    record.currentTime ?? record.current_time,
    DEFAULT_PERSISTED_PLAYER_STATE.currentTime,
  );
  const rawVolume = finiteNumber(
    record.volume,
    DEFAULT_PERSISTED_PLAYER_STATE.volume,
  );
  const rawTimestamp = finiteNumber(record.timestamp, Date.now());

  return {
    version: PERSISTED_PLAYER_STATE_VERSION,
    currentIndex: clamp(Math.floor(rawIndex), 0, maximumIndex),
    currentTime: Math.max(0, rawTime),
    volume: clamp(rawVolume, 0, 1),
    isMuted: booleanValue(
      record.isMuted ?? record.is_muted,
      DEFAULT_PERSISTED_PLAYER_STATE.isMuted,
    ),
    shuffle: booleanValue(
      record.shuffle ?? record.is_shuffle,
      DEFAULT_PERSISTED_PLAYER_STATE.shuffle,
    ),
    repeatMode: normalizeRepeatMode(record),
    timestamp: rawTimestamp > 0 ? rawTimestamp : Date.now(),
  };
}
