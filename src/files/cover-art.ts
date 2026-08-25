// cover-art.ts - Extract and persist embedded album artwork.
import * as mm from "music-metadata";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import type { ImageData } from "slint-ui";
import { loadImageFromBuffer } from "../utils/slint-image";

export const COVER_ART_CACHE_DIR = resolve(process.cwd(), "data", "covers");

export interface CoverArtData {
    data: Buffer;
    format: string;
    mimeType: string;
}

/**
 * Extrae la carátula de un archivo de audio usando music-metadata
 */
export async function extractCoverArt(filePath: string): Promise<CoverArtData | null> {
    try {
        const metadata = await mm.parseFile(filePath);
        
        // Buscar carátula en los metadatos
        const picture = metadata.common.picture?.[0];
        
        if (picture && picture.data) {
            return {
                data: Buffer.from(picture.data),
                format: picture.format || "unknown",
                mimeType: getMimeType(picture.format)
            };
        }
        
        return null;
    } catch (error) {
        console.error(`Error extracting cover art from ${filePath}:`, error);
        return null;
    }
}

/**
 * Convierte el formato de imagen a MIME type
 */
function getMimeType(format?: string): string {
    if (!format) return "image/jpeg";
    
    const format_lower = format.toLowerCase();
    
    if (format_lower.includes("png")) return "image/png";
    if (format_lower.includes("jpg") || format_lower.includes("jpeg")) return "image/jpeg";
    if (format_lower.includes("gif")) return "image/gif";
    if (format_lower.includes("bmp")) return "image/bmp";
    if (format_lower.includes("webp")) return "image/webp";
    
    return "image/jpeg";
}

/**
 * Decode embedded artwork into Slint's supported runtime image shape.
 */
export async function coverArtToImageData(
    coverArt: CoverArtData,
): Promise<ImageData | null> {
    return loadImageFromBuffer(coverArt.data);
}

/**
 * Crea una data URL desde los datos de la carátula
 */
export function coverArtToDataURL(coverArt: CoverArtData): string {
    const base64 = coverArt.data.toString("base64");
    return `data:${coverArt.mimeType};base64,${base64}`;
}

/**
 * Save artwork in the application's persistent data directory.
 *
 * The cache key is hashed so paths cannot escape the cache directory and the
 * resulting file remains valid across process restarts and OS temp cleanup.
 */
export async function saveCoverArtToCache(
    coverArt: CoverArtData,
    cacheKey: string,
): Promise<string> {
    await mkdir(COVER_ART_CACHE_DIR, { recursive: true });

    const extension = coverArt.mimeType === "image/png" ? "png" :
                      coverArt.mimeType === "image/gif" ? "gif" :
                      coverArt.mimeType === "image/bmp" ? "bmp" :
                      coverArt.mimeType === "image/webp" ? "webp" : "jpg";

    const fileName = createHash("sha256")
        .update(cacheKey)
        .update(coverArt.data)
        .digest("hex");
    const filePath = join(COVER_ART_CACHE_DIR, `${fileName}.${extension}`);
    await writeFile(filePath, coverArt.data);
    return filePath;
}

export function isPersistentCoverArtPath(filePath: string | undefined): boolean {
    if (!filePath) return false;
    const relativePath = relative(COVER_ART_CACHE_DIR, resolve(filePath));
    return relativePath !== "" && !relativePath.startsWith("..") && !relativePath.includes(":" );
}

/**
 * Extrae metadatos completos incluyendo carátula
 */
export async function extractMetadataWithCover(filePath: string): Promise<{
    title: string;
    artist: string;
    album: string;
    duration: number;
    coverArt: CoverArtData | null;
    year?: number;
    genre?: string[];
    track?: { no: number | null; of: number | null };
}> {
    try {
        const metadata = await mm.parseFile(filePath);
        const common = metadata.common;
        
        // Extraer carátula
        const picture = common.picture?.[0];
        let coverArt: CoverArtData | null = null;
        
        if (picture && picture.data) {
            coverArt = {
                data: Buffer.from(picture.data),
                format: picture.format || "unknown",
                mimeType: getMimeType(picture.format)
            };
        }
        
        return {
            title: common.title || "Unknown Title",
            artist: common.artist || "Unknown Artist",
            album: common.album || "Unknown Album",
            duration: metadata.format.duration || 0,
            coverArt,
            year: common.year,
            genre: common.genre,
            track: common.track
        };
    } catch (error) {
        console.error(`Error extracting metadata from ${filePath}:`, error);
        return {
            title: "Unknown Title",
            artist: "Unknown Artist",
            album: "Unknown Album",
            duration: 0,
            coverArt: null
        };
    }
}

/**
 * Remove cache files that are no longer referenced by stored songs.
 * This intentionally operates only inside the persistent cache directory.
 */
export async function cleanupCoverArtCache(referencedPaths: Iterable<string>): Promise<void> {
    try {
        const { readdir, unlink } = await import("node:fs/promises");
        const files = await readdir(COVER_ART_CACHE_DIR);
        const referenced = new Set(
            [...referencedPaths]
                .filter((filePath) => isPersistentCoverArtPath(filePath))
                .map((filePath) => resolve(filePath)),
        );

        for (const file of files) {
            const filePath = join(COVER_ART_CACHE_DIR, file);
            if (!referenced.has(resolve(filePath))) {
                await unlink(filePath);
            }
        }
    } catch (error) {
        // A missing cache is normal on first launch; never fail startup for it.
    }
}
