# Slint Music Player

A small desktop music player built with Bun, TypeScript, Slint, and
`miniaudio_node`. The audio backend remains deliberately simple while the UI
is organized into reusable Slint components and routed views.

## Features

- Play, pause, seek, volume, mute, shuffle, and repeat one/all/off.
- Persistent playlist and playback position.
- Folder scanning with embedded cover-art extraction.
- Responsive player and queue layout for small and large windows.
- Virtualized playlist/search lists and bounded artwork thumbnails.
- English, Spanish, and system language options through Slint `@tr()`.
- Purple, pink, and green semantic accent themes.
- Keyboard-focusable controls, accessible labels, dialogs, and track menus.

## Requirements

- Bun 1.4.0 or newer.
- A desktop target supported by Slint 1.17.1.
- Native runtime support for `miniaudio_node` and the bundled RFD folder picker.

## Install and run

```bash
bun install
bun run start
```

For development:

```bash
bun run dev
```

## Verification

```bash
bun run check
bun run translations:compile
```

`bun run check` runs the TypeScript compiler and the Bun test suite. The CI
workflow performs the same checks after a frozen-lockfile install.

## Translations

Translatable UI text is marked with Slint's native `@tr()` macro. Source and
Spanish translations live under `translations/`; the compile script writes the
runtime `.mo` catalogs expected by `slint.initTranslations()`.

```bash
bun run translations:extract
bun run translations:compile
```

The selected language is stored in app settings and is applied before the UI
loads on the next launch. The native folder picker receives its translated
title from the Slint callback.

## User data

Application state is stored in the platform user-data directory rather than
the installation directory:

- Windows: `%APPDATA%/SlintMusicPlayer/`
- macOS: `~/Library/Application Support/SlintMusicPlayer/`
- Linux: `$XDG_DATA_HOME/slint-music-player/`, or `~/.local/share/slint-music-player/`

The first launch migrates existing JSON state from the old repository-local
`data/` directory without overwriting newer user data.

## Project structure

```text
src/
├── app/                  bootstrap and application settings
├── audio/                playback engine, state migration, shuffle logic
├── files/                scanning, storage, and cover-art cache
├── rfd/                  generated native folder-picker binding
├── ui/
│   ├── globals/          semantic theme and application/player state
│   ├── components/       reusable controls, dialogs, player, and playlist UI
│   └── views/            settings and library views
└── utils/                Slint image decoding helpers
```

## Known limitations

- The Library view is currently a placeholder; the playlist is the working
  library surface.
- Language changes are persisted immediately and fully initialize on the next
  launch; native locale behavior can vary by operating system.
- The RFD and miniaudio native binaries must be available for the target
  platform when packaging.
