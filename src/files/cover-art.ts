// cover-art.ts - Módulo para extraer y procesar carátulas de audio
import * as mm from "music-metadata";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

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
 * Convierte la carátula a un buffer RGBA para Slint
 * Slint puede cargar imágenes desde buffers de memoria
 */
export function coverArtToImageData(coverArt: CoverArtData): {
    width: number;
    height: number;
    data: Uint8Array;
    mimeType: string;
} | null {
    try {
        // Para Slint, podemos pasar directamente el buffer como data URL
        // o crear un archivo temporal
        return {
            width: 0, // Se determinará al cargar
            height: 0,
            data: new Uint8Array(coverArt.data),
            mimeType: coverArt.mimeType
        };
    } catch (error) {
        console.error("Error converting cover art to image data:", error);
        return null;
    }
}

/**
 * Crea una data URL desde los datos de la carátula
 */
export function coverArtToDataURL(coverArt: CoverArtData): string {
    const base64 = coverArt.data.toString("base64");
    return `data:${coverArt.mimeType};base64,${base64}`;
}

/**
 * Guarda la carátula como archivo temporal y retorna la ruta
 */
export async function saveCoverArtToTemp(coverArt: CoverArtData, songId: string): Promise<string> {
    const os = await import("node:os");
    const path = await import("node:path");
    const fs = await import("node:fs/promises");
    
    const tempDir = path.join(os.tmpdir(), "musicapp-covers");
    
    // Crear directorio si no existe
    try {
        await fs.mkdir(tempDir, { recursive: true });
    } catch (e) {
        // Ignorar si ya existe
    }
    
    const extension = coverArt.mimeType === "image/png" ? "png" :
                      coverArt.mimeType === "image/gif" ? "gif" :
                      coverArt.mimeType === "image/bmp" ? "bmp" :
                      coverArt.mimeType === "image/webp" ? "webp" : "jpg";
    
    const filePath = path.join(tempDir, `${songId}.${extension}`);
    await fs.writeFile(filePath, coverArt.data);
    
    return filePath;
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
 * Limpia las carátulas temporales antiguas
 */
export async function cleanupTempCovers(maxAgeMs: number = 24 * 60 * 60 * 1000): Promise<void> {
    try {
        const os = await import("node:os");
        const path = await import("node:path");
        const fs = await import("node:fs/promises");
        
        const tempDir = path.join(os.tmpdir(), "musicapp-covers");
        
        const files = await fs.readdir(tempDir);
        const now = Date.now();
        
        for (const file of files) {
            const filePath = path.join(tempDir, file);
            const stats = await fs.stat(filePath);
            
            if (now - stats.mtimeMs > maxAgeMs) {
                await fs.unlink(filePath);
            }
        }
    } catch (error) {
        // Ignorar errores de limpieza
    }
}
