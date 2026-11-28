import crypto from 'node:crypto';

export interface WhatsAppStickerExifOptions {
  packName: string;
  author: string;
  emojis?: string[];
  soundSha256?: string;
}

export interface WhatsAppStickerMetadata {
  'sticker-pack-id': string;
  'sticker-pack-name'?: string;
  'sticker-pack-publisher'?: string;
  emojis: string[];
  'sound-sha256'?: string;
}

interface WebpChunk {
  fourcc: string;
  data: Buffer;
}

export function deterministicPackId(packName: string, author: string): string {
  if (!packName && !author) {
    return crypto.randomUUID();
  }
  const hash = crypto.createHash('sha256').update(`stickeraudio|${packName}|${author}`).digest();
  const hex = hash.subarray(0, 16).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export function buildWhatsAppExifChunk(options: WhatsAppStickerExifOptions): Buffer {
  const packName = options.packName.trim().slice(0, 128);
  const author = options.author.trim().slice(0, 128);
  const meta: WhatsAppStickerMetadata = {
    'sticker-pack-id': deterministicPackId(packName, author),
    emojis: options.emojis && options.emojis.length > 0 ? options.emojis : ['🔊'],
  };
  if (packName) meta['sticker-pack-name'] = packName;
  if (author) meta['sticker-pack-publisher'] = author;
  if (options.soundSha256) meta['sound-sha256'] = options.soundSha256;

  const jsonBytes = Buffer.from(JSON.stringify(meta), 'utf8');
  const tiffHeader = Buffer.alloc(26);
  // Big-endian TIFF header ("MM", 42) with one tag 0x5741 ("WA") holding UTF-8 JSON.
  tiffHeader.set([0x4d, 0x4d, 0x00, 0x2a], 0);
  tiffHeader.writeUInt32BE(8, 4);
  tiffHeader.writeUInt16BE(1, 8);
  tiffHeader.writeUInt16BE(0x5741, 10);
  tiffHeader.writeUInt16BE(7, 12);
  tiffHeader.writeUInt32BE(jsonBytes.length, 14);
  tiffHeader.writeUInt32BE(26, 18);
  tiffHeader.writeUInt32BE(0, 22);

  return Buffer.concat([tiffHeader, jsonBytes]);
}

function readWebpChunks(webpBuffer: Buffer): WebpChunk[] {
  if (
    webpBuffer.length < 12 ||
    webpBuffer.toString('ascii', 0, 4) !== 'RIFF' ||
    webpBuffer.toString('ascii', 8, 12) !== 'WEBP'
  ) {
    throw new Error('Invalid WebP RIFF container');
  }

  const chunks: WebpChunk[] = [];
  let offset = 12;
  while (offset + 8 <= webpBuffer.length) {
    const fourcc = webpBuffer.toString('ascii', offset, offset + 4);
    const size = webpBuffer.readUInt32LE(offset + 4);
    const dataStart = offset + 8;
    const dataEnd = dataStart + size;
    if (dataEnd > webpBuffer.length) {
      throw new Error(`Truncated WebP chunk "${fourcc}"`);
    }
    chunks.push({ fourcc, data: Buffer.from(webpBuffer.subarray(dataStart, dataEnd)) });
    offset = dataEnd + (size % 2);
  }
  return chunks;
}

function encodeWebpChunk(fourcc: string, data: Buffer): Buffer {
  const pad = data.length % 2;
  const out = Buffer.alloc(8 + data.length + pad);
  out.write(fourcc, 0, 4, 'ascii');
  out.writeUInt32LE(data.length, 4);
  data.copy(out, 8);
  return out;
}

function inferStaticDimensions(chunks: WebpChunk[]): { width: number; height: number; hasAlpha: boolean } {
  const hasAlphaChunk = chunks.some((c) => c.fourcc === 'ALPH');
  const vp8 = chunks.find((c) => c.fourcc === 'VP8 ');
  if (vp8 && vp8.data.length >= 10 && vp8.data[3] === 0x9d && vp8.data[4] === 0x01 && vp8.data[5] === 0x2a) {
    const width = vp8.data.readUInt16LE(6) & 0x3fff;
    const height = vp8.data.readUInt16LE(8) & 0x3fff;
    return { width, height, hasAlpha: hasAlphaChunk };
  }

  const vp8l = chunks.find((c) => c.fourcc === 'VP8L');
  if (vp8l && vp8l.data.length >= 5 && vp8l.data[0] === 0x2f) {
    const bits = vp8l.data.readUInt32LE(1);
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >> 14) & 0x3fff) + 1;
    const hasAlpha = hasAlphaChunk || ((bits >> 28) & 1) === 1;
    return { width, height, hasAlpha };
  }

  return { width: 512, height: 512, hasAlpha: hasAlphaChunk };
}

function writeUint24LE(buf: Buffer, offset: number, value: number): void {
  buf[offset] = value & 0xff;
  buf[offset + 1] = (value >> 8) & 0xff;
  buf[offset + 2] = (value >> 16) & 0xff;
}

/**
 * Inserts or replaces the WhatsApp sticker EXIF chunk (tag 0x5741) inside a WebP buffer,
 * ensuring the VP8X header exists and sets the EXIF flag bit (0x08).
 */
export function attachWhatsAppStickerExif(
  webpBuffer: Buffer,
  options: WhatsAppStickerExifOptions
): Buffer {
  const chunks = readWebpChunks(webpBuffer).filter((c) => c.fourcc !== 'EXIF');
  const vp8x = chunks.find((c) => c.fourcc === 'VP8X');

  if (vp8x && vp8x.data.length >= 1) {
    const updated = Buffer.from(vp8x.data);
    updated[0] |= 0x08;
    vp8x.data = updated;
  } else {
    const { width, height, hasAlpha } = inferStaticDimensions(chunks);
    const vp8xData = Buffer.alloc(10);
    vp8xData[0] = 0x08 | (hasAlpha ? 0x10 : 0);
    writeUint24LE(vp8xData, 4, Math.max(0, width - 1));
    writeUint24LE(vp8xData, 7, Math.max(0, height - 1));
    chunks.unshift({ fourcc: 'VP8X', data: vp8xData });
  }

  const exifData = buildWhatsAppExifChunk(options);
  chunks.push({ fourcc: 'EXIF', data: exifData });

  const encodedChunks = chunks.map((c) => encodeWebpChunk(c.fourcc, c.data));
  const payload = Buffer.concat([Buffer.from('WEBP', 'ascii'), ...encodedChunks]);
  const riffHeader = Buffer.alloc(8);
  riffHeader.write('RIFF', 0, 4, 'ascii');
  riffHeader.writeUInt32LE(payload.length, 4);
  return Buffer.concat([riffHeader, payload]);
}

/**
 * Reads WhatsApp's EXIF JSON payload from a WebP sticker (useful for inspection and tests).
 */
export function readWhatsAppStickerExif(webpBuffer: Buffer): WhatsAppStickerMetadata | undefined {
  const chunks = readWebpChunks(webpBuffer);
  const exif = chunks.find((c) => c.fourcc === 'EXIF');
  if (!exif || exif.data.length < 26) return undefined;
  const jsonText = exif.data.subarray(26).toString('utf8');
  return JSON.parse(jsonText) as WhatsAppStickerMetadata;
}

/**
 * Checks whether a WebP buffer contains an ANIM chunk (animated WebP).
 */
export function isAnimatedWebpBuffer(webpBuffer: Buffer): boolean {
  try {
    return readWebpChunks(webpBuffer).some((c) => c.fourcc === 'ANIM');
  } catch {
    return false;
  }
}
