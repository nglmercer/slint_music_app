# Slint Music Player

A desktop music player built with Rust and Slint. Rust owns the production
runtime: audio playback, persistence, scanning, artwork, settings, and
concurrency. The Slint files remain the shared UI layer.

## Features

- Play, pause, seek, volume, mute, shuffle, and repeat one/all/off.
- Persistent playlist, playback position, settings, and legacy `data/` migration.
- Recursive folder scanning with embedded cover-art extraction and caching.
- Responsive player, queue, search, settings, dialogs, and accessible controls.
- English, Spanish, and system language options through Slint `@tr()`.
- Purple, pink, and green semantic accent themes.

## Requirements

- Rust 1.92 or newer.
- A desktop target supported by Slint 1.17.1.
- An available system audio output for playback.

## Install and run

```bash
cargo run --release
```

The equivalent package command is:

```bash
bun run start
```

## UI preview

Bun/TypeScript is intentionally limited to a design-only preview. The package
script runs that preview with Node's TypeScript support so Slint's NAPI module
has a compatible host. It loads the Slint window without storage, scanning,
audio, or production callbacks, which makes quick component styling and live
editing convenient:

```bash
bun install
bun run preview
bun run preview:watch
```

The preview is not an alternate application runtime.

## Verification

```bash
cargo fmt --check
cargo check
cargo test
bun run typecheck
```

The checked-in `.mo` catalogs are loaded by the Rust binary.

## Translations

Translatable UI text is marked with Slint's native `@tr()` macro. Source and
compiled Spanish/English catalogs live under `translations/`. The selected
language is persisted and applied on the next launch.

## User data

Application state is stored in the platform user-data directory:

- Windows: `%APPDATA%/SlintMusicPlayer/`
- macOS: `~/Library/Application Support/SlintMusicPlayer/`
- Linux: `$XDG_DATA_HOME/slint-music-player/`, or `~/.local/share/slint-music-player/`

On first launch, JSON state from the old repository-local `data/` directory is
copied only when the destination does not already contain that key.

## Project structure

```text
src/
├── main.rs                 Rust production entrypoint
├── app.rs                  Slint controller, workers, persistence wiring
├── playlist.rs             Rodio playback and transition state machine
├── scanner.rs              Audio discovery and metadata
├── cover_art.rs            Artwork extraction and cache safety
├── storage.rs              Platform data paths and migration
├── player_state.rs         Persisted playback-state normalization
├── settings.rs             Preferences and semantic theme application
├── ui/                     Slint globals, components, and views
└── preview/index.ts        Design-only Bun/TypeScript preview
```

## Known limitations

- The Library view is currently a placeholder; the playlist is the working
  library surface.
- Language changes are persisted immediately and fully initialize on the next
  launch; native locale behavior can vary by operating system.
