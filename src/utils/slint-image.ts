// slint-image.ts - Helper para cargar imágenes en Slint desde archivos o buffers
import { private_api } from "slint-ui";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";

const { SlintImageData } = private_api;

/**
 * Carga una imagen desde un archivo y la convierte a SlintImageData
 * usando sharp para decodificar a RGBA raw
 */
export async function loadImageFromFile(
  filePath: string,
): Promise<InstanceType<typeof SlintImageData> | null> {
  if (!filePath || !existsSync(filePath)) {
    return null;
  }

  try {
    // Importar sharp dinámicamente
    const sharp = (await import("sharp")).default;

    // Leer y decodificar la imagen a RGBA raw
    const image = sharp(filePath);
    const metadata = await image.metadata();

    if (!metadata.width || !metadata.height) {
      console.warn(`Image has no dimensions: ${filePath}`);
      return null;
    }

    // Convertir a RGBA raw
    const rawBuffer = await image
      .ensureAlpha() // Asegurar canal alpha
      .raw()
      .toBuffer();

    // Crear SlintImageData con las dimensiones
    const slintImage = new SlintImageData(metadata.width, metadata.height);
    const imageData = slintImage.data;

    // Copiar los datos RGBA al buffer de SlintImageData
    rawBuffer.copy(imageData);

    console.log(
      `✅ Image loaded: ${metadata.width}x${metadata.height} from ${filePath}`,
    );
    return slintImage;
  } catch (error) {
    console.error(`Error loading image from ${filePath}:`, error);
    return null;
  }
}

/**
 * Carga una imagen desde un Buffer en memoria
 */
export async function loadImageFromBuffer(
  buffer: Buffer,
): Promise<InstanceType<typeof SlintImageData> | null> {
  if (!buffer || buffer.length === 0) {
    return null;
  }

  try {
    const sharp = (await import("sharp")).default;

    const image = sharp(buffer);
    const metadata = await image.metadata();

    if (!metadata.width || !metadata.height) {
      console.warn("Buffer image has no dimensions");
      return null;
    }

    const rawBuffer = await image.ensureAlpha().raw().toBuffer();

    const slintImage = new SlintImageData(metadata.width, metadata.height);
    const imageData = slintImage.data;

    rawBuffer.copy(imageData);

    console.log(
      `✅ Image loaded from buffer: ${metadata.width}x${metadata.height}`,
    );
    return slintImage;
  } catch (error) {
    console.error("Error loading image from buffer:", error);
    return null;
  }
}

/**
 * Crea una imagen placeholder de color sólido
 */
export function createPlaceholderImage(
  width: number,
  height: number,
  r: number,
  g: number,
  b: number,
  a: number = 255,
): InstanceType<typeof SlintImageData> {
  const slintImage = new SlintImageData(width, height);
  const data = slintImage.data;

  // Llenar con el color especificado (RGBA)
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
    data[i + 3] = a;
  }

  return slintImage;
}

export { SlintImageData };
