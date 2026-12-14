import sharp from "sharp";
import heicConvert from "heic-convert";

export const IMAGE_NORMALIZE_MAX_BYTES = 25 * 1024 * 1024;
export const IMAGE_NORMALIZE_MAX_EDGE = 1600;
export const IMAGE_NORMALIZE_PDF_MAX_WIDTH = 900;
export const IMAGE_NORMALIZE_LIMIT_PIXELS = 80_000_000;
export const IMAGE_NORMALIZE_ERROR_MESSAGE =
  "That file isn't a photo we can attach. Use a JPG, PNG or iPhone (HEIC) photo.";

export class ImageNormalizeError extends Error {
  constructor(
    public readonly status: number = 415,
    message: string = IMAGE_NORMALIZE_ERROR_MESSAGE,
  ) {
    super(message);
    this.name = "ImageNormalizeError";
  }
}

export interface NormalizedImage {
  bytes: Buffer;
  mimeType: "image/jpeg";
  width: number;
  height: number;
  takenAt: Date | null;
}

type SniffedFormat = "jpeg" | "png" | "heic" | "avif" | "webp" | "gif" | "tiff" | "bmp";

const HEIC_BRANDS = new Set(["heic", "heix", "hevc", "hevx"]);
const HEIF_GENERIC_BRANDS = new Set(["mif1", "msf1"]);
const AVIF_BRANDS = new Set(["avif", "avis"]);

export function sniffImageFormat(buf: Buffer): SniffedFormat | null {
  if (buf.length < 12) return null;

  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpeg";

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
    buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a
  ) return "png";

  // GIF: GIF87a or GIF89a
  if (
    buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38 &&
    (buf[4] === 0x37 || buf[4] === 0x39) && buf[5] === 0x61
  ) return "gif";

  // WebP: RIFF....WEBP
  if (
    buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
    buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50
  ) return "webp";

  // TIFF: II*\0 (little-endian) or MM\0* (big-endian)
  if (
    (buf[0] === 0x49 && buf[1] === 0x49 && buf[2] === 0x2a && buf[3] === 0x00) ||
    (buf[0] === 0x4d && buf[1] === 0x4d && buf[2] === 0x00 && buf[3] === 0x2a)
  ) return "tiff";

  // BMP: BM with at least BITMAPFILEHEADER (14) + BITMAPCOREHEADER (12)
  if (buf[0] === 0x42 && buf[1] === 0x4d && buf.length >= 26) return "bmp";

  // ISO BMFF ftyp box (HEIC/HEIF/AVIF)
  if (buf[4] === 0x66 && buf[5] === 0x74 && buf[6] === 0x79 && buf[7] === 0x70) {
    const boxSize = Math.min(buf.readUInt32BE(0) || buf.length, buf.length, 256);
    const majorBrand = buf.subarray(8, 12).toString("ascii");
    const brands: string[] = [majorBrand];
    for (let offset = 16; offset + 4 <= boxSize; offset += 4) {
      brands.push(buf.subarray(offset, offset + 4).toString("ascii"));
    }
    if (brands.some(b => HEIC_BRANDS.has(b))) return "heic";
    if (brands.some(b => AVIF_BRANDS.has(b))) return "avif";
    if (brands.some(b => HEIF_GENERIC_BRANDS.has(b))) return "heic";
  }

  return null;
}

/** Parse EXIF date string "YYYY:MM:DD HH:MM:SS" with optional offset ("-07:00" / "+02:00" / "Z"). */
function parseExifDateString(raw: string, offsetRaw?: string | null): Date | null {
  const match = /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(raw.trim());
  if (!match) return null;
  const [, y, mo, d, h, mi, s] = match;
  if (y === "0000" || mo === "00" || d === "00") return null;
  const offset = offsetRaw && /^([+-]\d{2}:\d{2}|Z)$/.test(offsetRaw.trim()) ? offsetRaw.trim() : "Z";
  const parsed = new Date(`${y}-${mo}-${d}T${h}:${mi}:${s}${offset}`);
  if (!Number.isFinite(parsed.getTime())) return null;
  return parsed;
}

/** Minimal zero-dependency EXIF TIFF IFD parser for DateTimeOriginal / CreateDate / DateTime. */
export function extractExifTakenAt(exifBuffer: Buffer | null | undefined): Date | null {
  if (!exifBuffer || exifBuffer.length < 14) return null;
  // Strip optional "Exif\0\0" prefix
  let base = 0;
  if (
    exifBuffer[0] === 0x45 && exifBuffer[1] === 0x78 && exifBuffer[2] === 0x69 &&
    exifBuffer[3] === 0x66 && exifBuffer[4] === 0x00 && exifBuffer[5] === 0x00
  ) {
    base = 6;
  }
  if (base + 8 > exifBuffer.length) return null;

  const endian = exifBuffer.subarray(base, base + 2).toString("ascii");
  if (endian !== "II" && endian !== "MM") return null;
  const le = endian === "II";
  const u16 = (off: number) => (le ? exifBuffer.readUInt16LE(off) : exifBuffer.readUInt16BE(off));
  const u32 = (off: number) => (le ? exifBuffer.readUInt32LE(off) : exifBuffer.readUInt32BE(off));

  if (u16(base + 2) !== 0x002a) return null;
  const ifd0Offset = u32(base + 4);

  const readAscii = (type: number, count: number, valueOffsetPos: number): string | null => {
    if (type !== 2 || count <= 0 || count > 256) return null;
    const start = count <= 4 ? valueOffsetPos : base + u32(valueOffsetPos);
    if (start < base || start + count > exifBuffer.length) return null;
    return exifBuffer.subarray(start, start + count).toString("ascii").replace(/\0+$/, "").trim();
  };

  const scanIfd = (relOffset: number) => {
    const abs = base + relOffset;
    if (relOffset <= 0 || abs + 2 > exifBuffer.length) return { tags: new Map<number, string>(), exifIfdOffset: 0 };
    const entries = Math.min(u16(abs), 256);
    const tags = new Map<number, string>();
    let exifIfdOffset = 0;
    for (let i = 0; i < entries; i++) {
      const entry = abs + 2 + i * 12;
      if (entry + 12 > exifBuffer.length) break;
      const tag = u16(entry);
      const type = u16(entry + 2);
      const count = u32(entry + 4);
      if (tag === 0x8769 && (type === 4 || type === 3) && count === 1) {
        exifIfdOffset = type === 4 ? u32(entry + 8) : u16(entry + 8);
      } else if (tag === 0x9003 || tag === 0x9004 || tag === 0x0132 || tag === 0x9011 || tag === 0x9012 || tag === 0x9010) {
        const val = readAscii(type, count, entry + 8);
        if (val) tags.set(tag, val);
      }
    }
    return { tags, exifIfdOffset };
  };

  const ifd0 = scanIfd(ifd0Offset);
  const exifIfd = ifd0.exifIfdOffset ? scanIfd(ifd0.exifIfdOffset) : { tags: new Map<number, string>(), exifIfdOffset: 0 };

  const dateOriginal = exifIfd.tags.get(0x9003);
  if (dateOriginal) {
    const parsed = parseExifDateString(dateOriginal, exifIfd.tags.get(0x9011));
    if (parsed) return parsed;
  }
  const createDate = exifIfd.tags.get(0x9004);
  if (createDate) {
    const parsed = parseExifDateString(createDate, exifIfd.tags.get(0x9012));
    if (parsed) return parsed;
  }
  const dateTime = ifd0.tags.get(0x0132);
  if (dateTime) {
    const parsed = parseExifDateString(dateTime, exifIfd.tags.get(0x9010));
    if (parsed) return parsed;
  }
  return null;
}

/** Locate an embedded Exif\0\0 block inside a HEIC/ISO-BMFF container when needed. */
function extractHeicExifTakenAt(buf: Buffer): Date | null {
  const marker = Buffer.from([0x45, 0x78, 0x69, 0x66, 0x00, 0x00]);
  let idx = buf.indexOf(marker);
  while (idx !== -1 && idx + 14 < buf.length) {
    const parsed = extractExifTakenAt(buf.subarray(idx, Math.min(buf.length, idx + 65536)));
    if (parsed) return parsed;
    idx = buf.indexOf(marker, idx + 6);
  }
  return null;
}

/** Pure-JS uncompressed BMP decoder fallback (24-bit, 32-bit, and 8-bit palette). */
function decodeBmpToRgba(buf: Buffer): { data: Buffer; width: number; height: number } {
  if (buf.length < 54 || buf[0] !== 0x42 || buf[1] !== 0x4d) {
    throw new ImageNormalizeError();
  }
  const pixelOffset = buf.readUInt32LE(10);
  const dibSize = buf.readUInt32LE(14);
  if (dibSize < 40 || 14 + dibSize > buf.length) throw new ImageNormalizeError();

  const width = buf.readInt32LE(18);
  const rawHeight = buf.readInt32LE(22);
  const planes = buf.readUInt16LE(26);
  const bpp = buf.readUInt16LE(28);
  const compression = buf.readUInt32LE(30);

  const topDown = rawHeight < 0;
  const height = Math.abs(rawHeight);
  if (width <= 0 || height <= 0 || planes !== 1) throw new ImageNormalizeError();
  if (width * height > IMAGE_NORMALIZE_LIMIT_PIXELS) throw new ImageNormalizeError();
  if (compression !== 0 && !(compression === 3 && bpp === 32)) throw new ImageNormalizeError();
  if (bpp !== 24 && bpp !== 32 && bpp !== 8) throw new ImageNormalizeError();

  const rowStride = Math.floor((bpp * width + 31) / 32) * 4;
  if (pixelOffset + rowStride * height > buf.length) throw new ImageNormalizeError();

  let palette: Buffer | null = null;
  if (bpp === 8) {
    const paletteStart = 14 + dibSize;
    const paletteLen = pixelOffset - paletteStart;
    if (paletteLen < 4) throw new ImageNormalizeError();
    palette = buf.subarray(paletteStart, pixelOffset);
  }

  const rgba = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    const srcRow = topDown ? y : height - 1 - y;
    const srcBase = pixelOffset + srcRow * rowStride;
    const dstBase = y * width * 4;
    if (bpp === 24) {
      for (let x = 0; x < width; x++) {
        const s = srcBase + x * 3;
        const d = dstBase + x * 4;
        rgba[d] = buf[s + 2];
        rgba[d + 1] = buf[s + 1];
        rgba[d + 2] = buf[s];
        rgba[d + 3] = 255;
      }
    } else if (bpp === 32) {
      for (let x = 0; x < width; x++) {
        const s = srcBase + x * 4;
        const d = dstBase + x * 4;
        rgba[d] = buf[s + 2];
        rgba[d + 1] = buf[s + 1];
        rgba[d + 2] = buf[s];
        rgba[d + 3] = buf[s + 3] === 0 ? 255 : buf[s + 3];
      }
    } else if (bpp === 8 && palette) {
      for (let x = 0; x < width; x++) {
        const idx = buf[srcBase + x] * 4;
        const d = dstBase + x * 4;
        if (idx + 3 < palette.length) {
          rgba[d] = palette[idx + 2];
          rgba[d + 1] = palette[idx + 1];
          rgba[d + 2] = palette[idx];
          rgba[d + 3] = 255;
        } else {
          rgba[d] = 0; rgba[d + 1] = 0; rgba[d + 2] = 0; rgba[d + 3] = 255;
        }
      }
    }
  }
  return { data: rgba, width, height };
}

export interface NormalizeImageOptions {
  /** Max dimension on the long edge (default 1600). */
  maxEdge?: number;
  /** Optional max width constraint (e.g. 900 for PDF embedding). */
  maxWidth?: number;
  /** JPEG output quality (default 85). */
  quality?: number;
}

/**
 * Shared server-side photo intake (IC18 / SB5):
 * - Sniffs format from bytes (never filename or browser MIME)
 * - Accepts JPEG, PNG, HEIC/HEIF, WebP, AVIF, GIF (first frame), TIFF, BMP up to 25 MB
 * - Rotates upright from EXIF, extracts takenAt, strips all metadata (including GPS)
 * - Outputs JPEG ≤ 1600 px on the long side (or maxWidth when specified for PDFs)
 */
export async function normalizeUploadedImage(
  buffer: Buffer,
  options: NormalizeImageOptions = {},
): Promise<NormalizedImage> {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0 || buffer.length > IMAGE_NORMALIZE_MAX_BYTES) {
    throw new ImageNormalizeError(415, IMAGE_NORMALIZE_ERROR_MESSAGE);
  }

  const sniffed = sniffImageFormat(buffer);
  if (!sniffed) {
    throw new ImageNormalizeError(415, IMAGE_NORMALIZE_ERROR_MESSAGE);
  }

  const maxEdge = options.maxEdge ?? IMAGE_NORMALIZE_MAX_EDGE;
  const maxWidth = options.maxWidth;
  const quality = options.quality ?? 85;

  let working = buffer;
  let takenAt: Date | null = null;

  if (sniffed === "heic") {
    takenAt = extractHeicExifTakenAt(buffer);
    try {
      working = Buffer.from(await heicConvert({ buffer, format: "JPEG", quality: 0.92 }));
    } catch {
      throw new ImageNormalizeError(415, IMAGE_NORMALIZE_ERROR_MESSAGE);
    }
  }

  const resizeOpts = maxWidth
    ? { width: maxWidth, height: maxEdge, fit: "inside" as const, withoutEnlargement: true }
    : { width: maxEdge, height: maxEdge, fit: "inside" as const, withoutEnlargement: true };

  if (sniffed === "bmp") {
    // Try sharp first; fall back to pure-JS BMP decoder if libvips lacks BMP support.
    try {
      const meta = await sharp(working, { limitInputPixels: IMAGE_NORMALIZE_LIMIT_PIXELS }).metadata();
      if (meta.exif && !takenAt) takenAt = extractExifTakenAt(meta.exif);
      const out = await sharp(working, { limitInputPixels: IMAGE_NORMALIZE_LIMIT_PIXELS })
        .rotate()
        .resize(resizeOpts)
        .flatten({ background: "#ffffff" })
        .jpeg({ quality })
        .toBuffer({ resolveWithObject: true });
      return { bytes: out.data, mimeType: "image/jpeg", width: out.info.width, height: out.info.height, takenAt };
    } catch {
      try {
        const decoded = decodeBmpToRgba(working);
        const out = await sharp(decoded.data, {
          raw: { width: decoded.width, height: decoded.height, channels: 4 },
          limitInputPixels: IMAGE_NORMALIZE_LIMIT_PIXELS,
        })
          .resize(resizeOpts)
          .flatten({ background: "#ffffff" })
          .jpeg({ quality })
          .toBuffer({ resolveWithObject: true });
        return { bytes: out.data, mimeType: "image/jpeg", width: out.info.width, height: out.info.height, takenAt };
      } catch (err) {
        if (err instanceof ImageNormalizeError) throw err;
        throw new ImageNormalizeError(415, IMAGE_NORMALIZE_ERROR_MESSAGE);
      }
    }
  }

  try {
    const meta = await sharp(working, { limitInputPixels: IMAGE_NORMALIZE_LIMIT_PIXELS }).metadata();
    if (!takenAt && meta.exif) {
      takenAt = extractExifTakenAt(meta.exif);
    }
    const out = await sharp(working, { limitInputPixels: IMAGE_NORMALIZE_LIMIT_PIXELS })
      .rotate()
      .resize(resizeOpts)
      .flatten({ background: "#ffffff" })
      .jpeg({ quality })
      .toBuffer({ resolveWithObject: true });
    return {
      bytes: out.data,
      mimeType: "image/jpeg",
      width: out.info.width,
      height: out.info.height,
      takenAt,
    };
  } catch (err) {
    if (err instanceof ImageNormalizeError) throw err;
    throw new ImageNormalizeError(415, IMAGE_NORMALIZE_ERROR_MESSAGE);
  }
}

/** Re-encode any supported image buffer to a JPEG ≤ 900 px wide for PDF embedding. */
export async function normalizeImageForPdf(buffer: Buffer): Promise<Buffer> {
  const result = await normalizeUploadedImage(buffer, {
    maxWidth: IMAGE_NORMALIZE_PDF_MAX_WIDTH,
    maxEdge: IMAGE_NORMALIZE_MAX_EDGE,
    quality: 82,
  });
  return result.bytes;
}
