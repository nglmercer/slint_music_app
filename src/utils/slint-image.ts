// slint-image.ts - Runtime image helpers for Slint.
import type { ImageData } from "slint-ui";
import { stat } from "node:fs/promises";

/** A valid empty Slint image used whenever artwork is unavailable. */
export const EMPTY_IMAGE: ImageData = {
  width: 0,
  height: 0,
  data: new Uint8Array(0),
};

async function decodeImage(
  input: string | Buffer,
  maxDimension = 0,
): Promise<ImageData | null> {
  try {
    const sharp = (await import("sharp")).default;
    const pipeline = sharp(input).ensureAlpha();
    if (maxDimension > 0) {
      pipeline.resize({
        width: maxDimension,
        height: maxDimension,
        fit: "inside",
        withoutEnlargement: true,
      });
    }

    const { data, info } = await pipeline
      .raw()
      .toBuffer({ resolveWithObject: true });

    if (
      !Number.isInteger(info.width) ||
      !Number.isInteger(info.height) ||
      info.width <= 0 ||
      info.height <= 0 ||
      data.length !== info.width * info.height * 4
    ) {
      return null;
    }

    return {
      width: info.width,
      height: info.height,
      data: new Uint8Array(data),
    };
  } catch (error) {
    console.error("Error decoding image:", error);
    return null;
  }
}

export async function loadImageFromFile(
  filePath: string,
  maxDimension = 0,
): Promise<ImageData | null> {
  if (!filePath) {
    return null;
  }

  try {
    const fileStats = await stat(filePath);
    if (!fileStats.isFile()) {
      return null;
    }
  } catch (error) {
    return null;
  }

  const image = await decodeImage(filePath, maxDimension);
  if (!image) {
    console.warn(`Unable to decode image: ${filePath}`);
  }
  return image;
}

export async function loadImageFromBuffer(
  buffer: Buffer | Uint8Array,
  maxDimension = 0,
): Promise<ImageData | null> {
  if (!buffer || buffer.length === 0) {
    return null;
  }

  return decodeImage(Buffer.from(buffer), maxDimension);
}

export function createPlaceholderImage(
  width: number,
  height: number,
  r: number,
  g: number,
  b: number,
  a: number = 255,
): ImageData {
  const data = new Uint8Array(Math.max(0, width * height * 4));
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
    data[i + 3] = a;
  }

  return { width, height, data };
}
