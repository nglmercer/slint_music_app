import { mkdir } from "node:fs/promises";
import { join } from "node:path";

interface TranslationEntry {
  id: string;
  value: string;
}

const COMPONENT_CONTEXTS = [
  "MainWindow",
  "AppShell",
  "AppHeader",
  "EmptyState",
  "SearchField",
  "IconButton",
  "ProgressBar",
  "VolumeControl",
  "ConfirmDialog",
  "TrackMenu",
  "SongItem",
  "TrackInfo",
  "AlbumArt",
  "TimeDisplay",
  "Playlist",
  "SearchView",
  "PlaybackControls",
  "PlayerView",
  "ThemeSelector",
  "LanguageSelector",
  "SettingsView",
  "LibraryView",
];

function decodePoString(value: string): string {
  const slash = String.fromCharCode(92);
  const octalEscape = new RegExp(`${slash}${slash}([0-7]{1,3})`, "g");
  return JSON.parse(value.replace(octalEscape, (_match, octal: string) => {
    return String.fromCharCode(92) + "u" + Number.parseInt(octal, 8).toString(16).padStart(4, "0");
  }));
}

function parsePo(content: string): TranslationEntry[] {
  const entries: TranslationEntry[] = [];
  const pattern = /^msgid\s+("(?:\\.|[^"])*")\r?\nmsgstr\s+("(?:\\.|[^"])*")/gm;
  for (const match of content.matchAll(pattern)) {
    const id = decodePoString(match[1]!);
    const value = decodePoString(match[2]!);
    if (id !== "") entries.push({ id, value: value || id });
  }
  return entries;
}

function createMo(entries: TranslationEntry[]): Buffer {
  const sorted = [...entries].sort((left, right) => left.id.localeCompare(right.id));
  const count = sorted.length;
  const originalTableOffset = 28;
  const translationTableOffset = originalTableOffset + count * 8;
  let dataOffset = translationTableOffset + count * 8;
  const originalBytes = sorted.map((entry) => Buffer.from(`${entry.id}\0`, "utf8"));
  const translationBytes = sorted.map((entry) => Buffer.from(`${entry.value}\0`, "utf8"));
  const originalOffsets: Array<[number, number]> = [];
  const translationOffsets: Array<[number, number]> = [];

  for (const bytes of originalBytes) {
    originalOffsets.push([bytes.length - 1, dataOffset]);
    dataOffset += bytes.length;
  }
  for (const bytes of translationBytes) {
    translationOffsets.push([bytes.length - 1, dataOffset]);
    dataOffset += bytes.length;
  }

  const output = Buffer.alloc(dataOffset);
  output.writeUInt32LE(0x950412de, 0);
  output.writeUInt32LE(0, 4);
  output.writeUInt32LE(count, 8);
  output.writeUInt32LE(originalTableOffset, 12);
  output.writeUInt32LE(translationTableOffset, 16);
  output.writeUInt32LE(0, 20);
  output.writeUInt32LE(0, 24);

  sorted.forEach((_entry, index) => {
    const originalOffset = originalTableOffset + index * 8;
    output.writeUInt32LE(originalOffsets[index]![0], originalOffset);
    output.writeUInt32LE(originalOffsets[index]![1], originalOffset + 4);
    const translationOffset = translationTableOffset + index * 8;
    output.writeUInt32LE(translationOffsets[index]![0], translationOffset);
    output.writeUInt32LE(translationOffsets[index]![1], translationOffset + 4);
  });

  for (let index = 0; index < count; index += 1) {
    originalBytes[index]!.copy(output, originalOffsets[index]![1]);
    translationBytes[index]!.copy(output, translationOffsets[index]![1]);
  }

  return output;
}

const root = join(import.meta.dir, "..", "translations");
for (const locale of ["en", "es"]) {
  const poPath = join(root, locale, "LC_MESSAGES", "slint_music_app.po");
  const moPath = join(root, locale, "LC_MESSAGES", "slint_music_app.mo");
  const entries = parsePo(await Bun.file(poPath).text());
  const contextualEntries = entries.flatMap((entry) => {
    if (entry.id.includes(String.fromCharCode(4))) return [entry];
    return [
      entry,
      ...COMPONENT_CONTEXTS.map((context) => ({
        id: `${context}${String.fromCharCode(4)}${entry.id}`,
        value: entry.value,
      })),
    ];
  });
  await mkdir(join(root, locale, "LC_MESSAGES"), { recursive: true });
  await Bun.write(moPath, createMo(contextualEntries));
  console.log(`compiled ${locale}: ${entries.length} messages (${contextualEntries.length} catalog entries)`);
}
