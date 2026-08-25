import { describe, expect, test } from "bun:test";
import sharp from "sharp";
import { EMPTY_IMAGE, loadImageFromBuffer } from "./slint-image";

describe("Slint runtime images", () => {
  test("decodes an image into RGBA ImageData without private Slint storage", async () => {
    const encoded = await sharp({
      create: {
        width: 3,
        height: 2,
        channels: 3,
        background: { r: 10, g: 20, b: 30 },
      },
    })
      .png()
      .toBuffer();

    const image = await loadImageFromBuffer(encoded);
    expect(image?.width).toBe(3);
    expect(image?.height).toBe(2);
    expect(image?.data.length).toBe(3 * 2 * 4);
    expect(image?.data[3]).toBe(255);
  });

  test("uses a valid empty image for missing artwork", () => {
    expect(EMPTY_IMAGE.width).toBe(0);
    expect(EMPTY_IMAGE.height).toBe(0);
    expect(EMPTY_IMAGE.data.length).toBe(0);
  });
});
