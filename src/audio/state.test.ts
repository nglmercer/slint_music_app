import { describe, expect, test } from "bun:test";
import { normalizePersistedPlayerState } from "./state";

describe("persisted player state", () => {
  test("migrates the legacy snake_case shape and clamps values", () => {
    const state = normalizePersistedPlayerState(
      {
        current_index: -4,
        current_time: 12,
        volume: 2,
        is_muted: true,
        is_shuffle: true,
        is_repeat: true,
      },
      3,
    );

    expect(state.currentIndex).toBe(0);
    expect(state.currentTime).toBe(12);
    expect(state.volume).toBe(1);
    expect(state.isMuted).toBe(true);
    expect(state.shuffle).toBe(true);
    expect(state.repeatMode).toBe("one");
    expect(state.version).toBe(1);
  });

  test("migrates the playlist-manager loop shape and validates an empty playlist", () => {
    const state = normalizePersistedPlayerState(
      { currentTrackIndex: 99, currentTime: -5, volume: 0.25, loop: true },
      0,
    );

    expect(state.currentIndex).toBe(0);
    expect(state.currentTime).toBe(0);
    expect(state.volume).toBe(0.25);
    expect(state.repeatMode).toBe("all");
  });
});
