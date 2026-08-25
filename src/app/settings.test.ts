import { describe, expect, test } from "bun:test";
import {
  applyAccentTheme,
  DEFAULT_APP_SETTINGS,
  normalizeAppSettings,
  prepareTranslationLocale,
} from "./settings";

describe("application settings", () => {
  test("returns versioned defaults for malformed data", () => {
    expect(normalizeAppSettings(null)).toEqual(DEFAULT_APP_SETTINGS);
    expect(normalizeAppSettings({ accent: "orange", language: "fr" })).toEqual(
      DEFAULT_APP_SETTINGS,
    );
  });

  test("keeps supported accent and language values", () => {
    expect(normalizeAppSettings({ accent: "green", language: "es" })).toEqual({
      version: 1,
      accent: "green",
      language: "es",
    });
  });

  test("applies every derived accent token as an RGBA color", () => {
    const theme = {
      accent: { red: 0, green: 0, blue: 0, alpha: 255 },
      accent_hover: { red: 0, green: 0, blue: 0, alpha: 255 },
      accent_muted: { red: 0, green: 0, blue: 0, alpha: 255 },
      focus_ring: { red: 0, green: 0, blue: 0, alpha: 255 },
      selection: { red: 0, green: 0, blue: 0, alpha: 255 },
    };

    applyAccentTheme(theme, "pink");

    expect(theme.accent).toEqual({ red: 236, green: 72, blue: 153, alpha: 255 });
    expect(theme.accent_muted.alpha).toBe(64);
    expect(theme.selection).toEqual(theme.accent_muted);
  });

  test("prepares gettext for an explicit locale", () => {
    prepareTranslationLocale("es");
    expect(process.env.LANGUAGE).toBe("es");
    expect(process.env.LC_ALL).toBe("es");
    expect(process.env.LC_MESSAGES).toBe("es");
  });
});
