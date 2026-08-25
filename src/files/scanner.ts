import { Glob } from "bun";
import { AudioDecoder, getAudioMetadata, isFormatSupported } from "miniaudio_node";
import { join, isAbsolute, resolve } from "node:path";
import { readFile, stat } from "node:fs/promises";
import {
    extractCoverArt,
    isPersistentCoverArtPath,
    saveCoverArtToCache,
    type CoverArtData,
} from "./cover-art";

export interface Song {
    title: string;
    artist: string;
    album: string;
    duration: number;
    path: string; // file path to audio
    sampleRate: number;
    channels: number;
    coverArtPath?: string;
}

type LegacySong = Partial<Song> & {
    "cover-url"?: unknown;
    coverArtPath?: unknown;
};

function finiteOr(value: unknown, fallback: number): number {
    return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/** Convert saved legacy metadata into the current storage model. */
export function normalizeSong(value: unknown): Song | null {
    if (typeof value !== "object" || value === null) return null;
    const raw = value as LegacySong;
    if (typeof raw.path !== "string" || raw.path.length === 0) return null;

    const legacyCoverPath =
        typeof raw.coverArtPath === "string"
            ? raw.coverArtPath
            : typeof raw["cover-url"] === "string"
                ? raw["cover-url"]
                : undefined;

    return {
        title: typeof raw.title === "string" && raw.title !== "Unknown Title" ? raw.title : "",
        artist: typeof raw.artist === "string" && raw.artist !== "Unknown Artist" ? raw.artist : "",
        album: typeof raw.album === "string" && raw.album !== "Unknown Album" ? raw.album : "",
        duration: Math.max(0, Math.round(finiteOr(raw.duration, 0))),
        path: raw.path,
        sampleRate: Math.max(0, Math.round(finiteOr(raw.sampleRate, 0))),
        channels: Math.max(0, Math.round(finiteOr(raw.channels, 0))),
        coverArtPath: legacyCoverPath || undefined,
    };
}

async function fileExists(filePath: string | undefined): Promise<boolean> {
    if (!filePath) return false;
    try {
        return (await stat(filePath)).isFile();
    } catch {
        return false;
    }
}

function mimeTypeForPath(filePath: string): string {
    const extension = filePath.split(".").pop()?.toLowerCase();
    return extension === "png" ? "image/png" :
        extension === "gif" ? "image/gif" :
        extension === "bmp" ? "image/bmp" :
        extension === "webp" ? "image/webp" :
        "image/jpeg";
}

/**
 * Repair old temp paths and missing cache files from the original audio file.
 * The returned object never persists an OS temporary path.
 */
export async function repairSongArtwork(song: Song): Promise<Song> {
    if (await fileExists(song.coverArtPath) && isPersistentCoverArtPath(song.coverArtPath)) {
        return song;
    }

    if (await fileExists(song.path)) {
        const extracted = await extractCoverArt(song.path);
        if (extracted) {
            try {
                return {
                    ...song,
                    coverArtPath: await saveCoverArtToCache(extracted, song.path),
                };
            } catch (error) {
                console.error(`Unable to repair cover art for ${song.path}:`, error);
            }
        }
    }

    // If the source audio was removed, migrate a still-existing legacy image
    // one time so the app can continue to display it from persistent storage.
    if (await fileExists(song.coverArtPath)) {
        try {
            const legacyData = await readFile(song.coverArtPath!);
            const legacyCover: CoverArtData = {
                data: legacyData,
                format: "legacy",
                mimeType: mimeTypeForPath(song.coverArtPath!),
            };
            return {
                ...song,
                coverArtPath: await saveCoverArtToCache(legacyCover, song.path),
            };
        } catch {
            // Treat an unreadable legacy cover as missing.
        }
    }

    return { ...song, coverArtPath: undefined };
}

export async function repairStoredSongs(songs: unknown): Promise<{
    songs: Song[];
    changed: boolean;
}> {
    if (!Array.isArray(songs)) return { songs: [], changed: false };

    const normalized = songs
        .map(normalizeSong)
        .filter((song): song is Song => song !== null);
    const repaired = await Promise.all(normalized.map(repairSongArtwork));

    return {
        songs: repaired,
        changed: JSON.stringify(repaired) !== JSON.stringify(songs),
    };
}

export async function scanExternalFolder(
    externalPath: string,
    onSongFound?: (count: number) => void,
): Promise<Song[]> {
    // 1. Normalize the path returned by the folder picker.
    const absolutePath = isAbsolute(externalPath) 
        ? externalPath 
        : resolve(externalPath);

    // 2. Instantiate Glob with the audio extensions
    // Let the decoder decide support so uppercase extensions are included too.
    const glob = new Glob("**/*");
    const songs: Song[] = [];

    try {
        // 3. Use 'cwd' in scan options to point to the absolute music folder
        // We set 'onlyFiles: true' to ignore directories
        const scanner = glob.scan({ 
            cwd: absolutePath, 
            onlyFiles: true,
            absolute: false // We keep it false so 'file' is the relative path from the music folder
        });

        for await (const file of scanner) {
            const fullPath = join(absolutePath, file);
            
            try {
                if (!isAudioFileSupported(fullPath)) continue;

                // Use the library's AudioDecoder to get accurate audio properties
                const decoder = new AudioDecoder(fullPath);
                
                // Get duration from the decoder
                const duration = decoder.getDuration();
                
                // Get audio metadata from library (placeholder, but provides structure)
                const metadata = getAudioMetadata(fullPath);
                
                // Extract filename-based metadata as fallback
                const fileName = file.replace(/\.[^/.]+$/, "");
                const title = metadata.title || formatTitle(fileName);
                const artist = metadata.artist || extractArtist(fileName);
                const album = metadata.album || extractAlbum(fileName);

                // Extract embedded artwork with music-metadata.
                let coverArtPath: string | undefined;
                const coverArt = await extractCoverArt(fullPath);
                if (coverArt) {
                    try {
                        coverArtPath = await saveCoverArtToCache(coverArt, fullPath);
                    } catch (coverError) {
                        console.error(`Unable to cache cover art for ${fullPath}:`, coverError);
                    }
                }

                songs.push({
                    title,
                    artist,
                    album,
                    duration: Number.isFinite(duration) ? Math.max(0, Math.round(duration)) : 0,
                    path: fullPath,
                    sampleRate: Number.isFinite(decoder.getSampleRate()) ? Math.max(0, Math.round(decoder.getSampleRate())) : 0,
                    channels: Number.isFinite(decoder.getChannels()) ? Math.max(0, Math.round(decoder.getChannels())) : 0,
                    coverArtPath,
                });
                onSongFound?.(songs.length);
            } catch (err) {
                // Skip files that aren't valid audio or are corrupted
                console.error(`Skipping (invalid audio): ${fullPath}`, err);
            }
        }
    } catch (err) {
        console.error(`Failed to access directory: ${absolutePath}`, err);
        throw new Error(`Unable to scan directory: ${absolutePath}`, { cause: err });
    }

    return songs;
}

/**
 * Scan a single audio file and return its metadata using library methods
 */
export async function scanSingleFile(filePath: string): Promise<Song | null> {
    try {
        const absolutePath = isAbsolute(filePath) ? filePath : resolve(filePath);
        const decoder = new AudioDecoder(absolutePath);
        const metadata = getAudioMetadata(absolutePath);
        
        const fileName = absolutePath.split(/[\\/]/).pop()?.replace(/\.[^/.]+$/, "") || "";
        
        // Extract embedded artwork.
        let coverArtPath: string | undefined;
        const coverArt = await extractCoverArt(absolutePath);
        if (coverArt) {
            try {
                coverArtPath = await saveCoverArtToCache(coverArt, absolutePath);
            } catch (coverError) {
                console.error(`Unable to cache cover art for ${absolutePath}:`, coverError);
            }
        }
        
        return {
            title: metadata.title || formatTitle(fileName),
            artist: metadata.artist || "",
            album: metadata.album || "",
            duration: Number.isFinite(decoder.getDuration()) ? Math.max(0, Math.round(decoder.getDuration())) : 0,
            path: absolutePath,
            sampleRate: Number.isFinite(decoder.getSampleRate()) ? Math.max(0, Math.round(decoder.getSampleRate())) : 0,
            channels: Number.isFinite(decoder.getChannels()) ? Math.max(0, Math.round(decoder.getChannels())) : 0,
            coverArtPath
        };
    } catch (err) {
        console.error(`Failed to scan file: ${filePath}`, err);
        return null;
    }
}

/**
 * Format file name into a title (remove underscores, hyphens, etc.)
 */
function formatTitle(fileName: string): string {
    return fileName
        .replace(/[-_]/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .split(" ")
        .map(word => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
        .join(" ");
}

/**
 * Try to extract artist from filename (common patterns)
 */
function extractArtist(fileName: string): string {
    // Pattern: "Artist - Title" or "Artist_Title"
    const patterns = [
        /^([^-\_]+)[\-\_](.+)$/,
    ];
    
    for (const pattern of patterns) {
        const match = fileName.match(pattern);
        if (match && match[1]!.trim().length > 0) {
            return match[1]!.trim();
        }
    }
    
    return "";
}

/**
 * Try to extract album from filename (less common pattern)
 */
function extractAlbum(fileName: string): string {
    // If we have "Artist - Album - Title" pattern
    const match = fileName.match(/^([^-\_]+)[\-\_]([^-\_]+)[\-\_](.+)$/);
    if (match && match[2]!.trim().length > 0) {
        return match[2]!.trim();
    }
    
    return "";
}

/**
 * Validate if a file is a supported audio format using the library
 */
export function isAudioFileSupported(filePath: string): boolean {
    const extension = filePath.split(".").pop()?.toLowerCase();
    if (!extension) return false;
    return isFormatSupported(extension);
}
