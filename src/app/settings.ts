import { join } from "node:path";
import type { RgbaColor } from "slint-ui";

export type Accent = "purple" | "pink" | "green";
export type Language = "system" | "en" | "es";

export const APP_SETTINGS_VERSION = 1 as const;

export interface AppSettings {
  version: typeof APP_SETTINGS_VERSION;
  accent: Accent;
  language: Language;
}

export const DEFAULT_APP_SETTINGS: AppSettings = {
  version: APP_SETTINGS_VERSION,
  accent: "purple",
  language: "system",
};

export interface AccentThemeTarget {
  accent: RgbaColor;
  accent_hover: RgbaColor;
  accent_muted: RgbaColor;
  focus_ring: RgbaColor;
  selection: RgbaColor;
}

const ACCENT_TOKENS: Record<Accent, {
  accent: string;
  accent_hover: string;
  accent_muted: string;
  focus_ring: string;
}> = {
  purple: {
    accent: "#6366f1",
    accent_hover: "#4f46e5",
    accent_muted: "#6366f140",
    focus_ring: "#818cf8",
  },
  pink: {
    accent: "#ec4899",
    accent_hover: "#db2777",
    accent_muted: "#ec489940",
    focus_ring: "#f472b6",
  },
  green: {
    accent: "#10b981",
    accent_hover: "#059669",
    accent_muted: "#10b98140",
    focus_ring: "#34d399",
  },
};

function parseColor(value: string): RgbaColor {
  const hex = value.slice(1);
  const channel = (offset: number): number =>
    Number.parseInt(hex.slice(offset, offset + 2), 16);

  return {
    red: channel(0),
    green: channel(2),
    blue: channel(4),
    alpha: hex.length >= 8 ? channel(6) : 255,
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : null;
}

function normalizeAccent(value: unknown): Accent {
  return value === "pink" || value === "green" || value === "purple"
    ? value
    : DEFAULT_APP_SETTINGS.accent;
}

function normalizeLanguage(value: unknown): Language {
  return value === "en" || value === "es" || value === "system"
    ? value
    : DEFAULT_APP_SETTINGS.language;
}

export function normalizeAppSettings(value: unknown): AppSettings {
  const record = asRecord(value) ?? {};
  return {
    version: APP_SETTINGS_VERSION,
    accent: normalizeAccent(record.accent),
    language: normalizeLanguage(record.language),
  };
}

export function applyAccentTheme(
  theme: AccentThemeTarget,
  accent: Accent,
): void {
  const tokens = ACCENT_TOKENS[accent];
  theme.accent = parseColor(tokens.accent);
  theme.accent_hover = parseColor(tokens.accent_hover);
  theme.accent_muted = parseColor(tokens.accent_muted);
  theme.focus_ring = parseColor(tokens.focus_ring);
  theme.selection = parseColor(tokens.accent_muted);
}

export function translationDirectory(): string {
  return join(import.meta.dir, "..", "..", "translations");
}

/**
 * gettext uses the process locale when Slint evaluates @tr(). Set the locale
 * before initTranslations and UI loading; changing it later takes effect on
 * the next application launch.
 */
export function prepareTranslationLocale(language: Language): void {
  if (language === "system") return;

  process.env.LANGUAGE = language;
  process.env.LC_ALL = language;
  process.env.LC_MESSAGES = language;
  process.env.LANG = language;
}
