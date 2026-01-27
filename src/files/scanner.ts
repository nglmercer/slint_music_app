import { Glob } from "bun";
import { parseFile,type IAudioMetadata } from "music-metadata";
import { join, isAbsolute, resolve } from "node:path";

export interface Song {
    title: string;
    artist: string;
    album: string;
    duration: number;
    'cover-url': string;
    path: string; // file path to audio
}

export async function scanExternalFolder(externalPath: string): Promise<Song[]> {
    // 1. Normalize the path. 
    // If it starts with "home/...", resolve("/") prepends the root slash.
    const absolutePath = isAbsolute(externalPath) 
        ? externalPath 
        : resolve("/", externalPath);

    // 2. Instantiate Glob with the audio extensions
    const glob = new Glob("**/*.{mp3,flac,m4a,wav,ogg}");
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
                const metadata = await parseFile(fullPath);
                
                songs.push({
                    title: metadata.common.title || file,
                    artist: metadata.common.artist || "Unknown",
                    album: metadata.common.album || "Unknown",
                    duration: Math.round(metadata.format.duration || 0),
                    'cover-url': extractCover(metadata),
                    path: fullPath,
                });
            } catch (err) {
                // Skip files that aren't valid audio or are corrupted
                console.error(`Skipping (invalid metadata): ${fullPath}`);
            }
        }
    } catch (err) {
        console.error(`Failed to access directory: ${absolutePath}`, err);
    }

    return songs;
}

function extractCover(metadata: IAudioMetadata): string {
    const pic = metadata.common.picture?.[0];
    if (!pic) return "";
    return `data:${pic.format};base64,${pic.data.toString()}`;
}