import { copyFile, mkdir, unlink } from "node:fs/promises";
import { homedir, platform } from "node:os";
import path from "node:path";

const APPLICATION_DIRECTORY_NAME = "SlintMusicPlayer";

/** Resolve the platform user-data directory used by packaged desktop builds. */
export function getApplicationDataDirectory(): string {
  if (platform() === "win32") {
    return path.join(
      process.env.APPDATA ?? path.join(homedir(), "AppData", "Roaming"),
      APPLICATION_DIRECTORY_NAME,
    );
  }

  if (platform() === "darwin") {
    return path.join(
      homedir(),
      "Library",
      "Application Support",
      APPLICATION_DIRECTORY_NAME,
    );
  }

  return path.join(
    process.env.XDG_DATA_HOME ?? path.join(homedir(), ".local", "share"),
    "slint-music-player",
  );
}

/** The pre-refactor location retained for a non-destructive migration. */
export function getLegacyDataDirectory(): string {
  return path.resolve(process.cwd(), "data");
}

export class JSONStorage {
  private readonly storageDir: string;

  constructor(folderName?: string) {
    this.storageDir = folderName
      ? path.isAbsolute(folderName)
        ? folderName
        : path.resolve(process.cwd(), folderName)
      : getApplicationDataDirectory();
  }

  private getPath(key: string): string {
    return path.join(this.storageDir, key.endsWith(".json") ? key : `${key}.json`);
  }

  getDataDirectory(): string {
    return this.storageDir;
  }

  /**
   * Saves data to a JSON file.
   */
  async set(key: string, value: unknown): Promise<void> {
    const filePath = this.getPath(key);
    const content = JSON.stringify(value, null, 2);

    await mkdir(this.storageDir, { recursive: true });
    await Bun.write(filePath, content);
  }

  /**
   * Retrieves and parses data. Returns null if not found.
   */
  async get<T>(key: string): Promise<T | null> {
    const file = Bun.file(this.getPath(key));

    if (!(await file.exists())) {
      return null;
    }

    try {
      return await file.json();
    } catch (error) {
      console.error(`Unable to read stored JSON for ${key}:`, error);
      return null;
    }
  }

  /**
   * Checks if a key exists.
   */
  async has(key: string): Promise<boolean> {
    return await Bun.file(this.getPath(key)).exists();
  }

  /**
   * Removes a file/key from storage.
   */
  async remove(key: string): Promise<void> {
    try {
      await unlink(this.getPath(key));
    } catch (error: unknown) {
      const code =
        typeof error === "object" && error !== null && "code" in error
          ? error.code
          : undefined;
      if (code !== "ENOENT") throw error;
    }
  }

  /**
   * Clears all files in the storage directory.
   */
  async clear(): Promise<void> {
    const { rm } = await import("node:fs/promises");
    await rm(this.storageDir, { recursive: true, force: true });
  }

  /**
   * Copy legacy JSON files into the new user-data directory only when the new
   * location does not already contain that key. Existing user data wins.
   */
  async migrateFrom(legacyDirectory: string): Promise<void> {
    const sourceDirectory = path.resolve(legacyDirectory);
    if (sourceDirectory === this.storageDir) return;

    for (const key of ["player_state", "songs", "app_settings"]) {
      const destination = this.getPath(key);
      const source = path.join(sourceDirectory, `${key}.json`);
      if ((await Bun.file(destination).exists()) || !(await Bun.file(source).exists())) {
        continue;
      }

      await mkdir(this.storageDir, { recursive: true });
      await copyFile(source, destination);
    }
  }
}

// Export a default instance for easy use
export const storage = new JSONStorage();
