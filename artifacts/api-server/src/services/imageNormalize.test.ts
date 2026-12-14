import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  IMAGE_NORMALIZE_ERROR_MESSAGE,
  IMAGE_NORMALIZE_MAX_BYTES,
  IMAGE_NORMALIZE_MAX_EDGE,
  IMAGE_NORMALIZE_PDF_MAX_WIDTH,
  ImageNormalizeError,
  normalizeImageForPdf,
  normalizeUploadedImage,
} from "./imageNormalize";

const fixturesDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "__fixtures__", "images");
const loadFixture = (name: string) => readFile(path.join(fixturesDir, name));

describe("normalizeUploadedImage (IC18 §B0)", () => {
  const validFormats = [
    "sample.heic",
    "heic-named-jpg.jpg",
    "sample.png",
    "sample.webp",
    "sample.avif",
    "sample.gif",
    "sample.tiff",
    "sample.bmp",
    "sample-large.jpg",
  ];

  for (const filename of validFormats) {
    it(`normalizes ${filename} to upright JPEG <= ${IMAGE_NORMALIZE_MAX_EDGE}px with metadata stripped`, async () => {
      const raw = await loadFixture(filename);
      const result = await normalizeUploadedImage(raw);
      expect(result.mimeType).toBe("image/jpeg");
      expect(result.bytes.length).toBeGreaterThan(0);
      expect(result.width).toBeGreaterThan(0);
      expect(result.height).toBeGreaterThan(0);
      expect(Math.max(result.width, result.height)).toBeLessThanOrEqual(IMAGE_NORMALIZE_MAX_EDGE);

      const outMeta = await sharp(result.bytes).metadata();
      expect(outMeta.format).toBe("jpeg");
      expect(outMeta.width).toBe(result.width);
      expect(outMeta.height).toBe(result.height);
      expect(outMeta.exif).toBeUndefined();
      expect(outMeta.orientation).toBeUndefined();
    });
  }

  it("rotates EXIF-oriented JPEG upright, extracts takenAt, and strips EXIF and GPS", async () => {
    const raw = await loadFixture("sample-exif-rotated-gps.jpg");
    const inMeta = await sharp(raw).metadata();
    expect(inMeta.width).toBe(200);
    expect(inMeta.height).toBe(100);
    expect(inMeta.orientation).toBe(6);
    expect(inMeta.exif).toBeDefined();

    const result = await normalizeUploadedImage(raw);
    expect(result.mimeType).toBe("image/jpeg");
    // Orientation=6 rotates 90 degrees CW: 200x100 becomes 100x200
    expect(result.width).toBe(100);
    expect(result.height).toBe(200);
    expect(result.takenAt).toBeInstanceOf(Date);
    expect(result.takenAt?.toISOString()).toBe("2026-11-15T21:30:00.000Z");

    const outMeta = await sharp(result.bytes).metadata();
    expect(outMeta.exif).toBeUndefined();
    expect(outMeta.orientation).toBeUndefined();
    expect(result.bytes.includes(Buffer.from("iPhone"))).toBe(false);
    expect(result.bytes.includes(Buffer.from("GPS"))).toBe(false);
  });

  it("resizes large images to <= 1600px on screen and <= 900px wide for PDF", async () => {
    const raw = await loadFixture("sample-large.jpg");
    const screen = await normalizeUploadedImage(raw);
    expect(screen.width).toBe(1600);
    expect(screen.height).toBe(800);

    const pdfBytes = await normalizeImageForPdf(raw);
    const pdfMeta = await sharp(pdfBytes).metadata();
    expect(pdfMeta.format).toBe("jpeg");
    expect(pdfMeta.width).toBeLessThanOrEqual(IMAGE_NORMALIZE_PDF_MAX_WIDTH);
    expect(pdfMeta.width).toBe(900);
  });

  it.each(["sample.pdf", "sample.txt", "corrupt.jpg"])(
    "rejects %s with 415 and the required user-facing message",
    async (filename) => {
      const raw = await loadFixture(filename);
      await expect(normalizeUploadedImage(raw)).rejects.toMatchObject({
        name: "ImageNormalizeError",
        status: 415,
        message: IMAGE_NORMALIZE_ERROR_MESSAGE,
      });
    },
  );

  it("rejects buffers larger than 25 MB with 415 and the required message", async () => {
    const oversized = Buffer.alloc(IMAGE_NORMALIZE_MAX_BYTES + 1);
    oversized[0] = 0xff;
    oversized[1] = 0xd8;
    oversized[2] = 0xff;
    try {
      await normalizeUploadedImage(oversized);
      expect.fail("Expected ImageNormalizeError");
    } catch (err) {
      expect(err).toBeInstanceOf(ImageNormalizeError);
      expect((err as ImageNormalizeError).status).toBe(415);
      expect((err as ImageNormalizeError).message).toBe(IMAGE_NORMALIZE_ERROR_MESSAGE);
    }
  });
});
