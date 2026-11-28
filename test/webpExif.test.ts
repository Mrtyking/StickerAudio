import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { convertToStickerMedia, probeMedia } from '../src/media/converter.js';
import {
  attachWhatsAppStickerExif,
  isAnimatedWebpBuffer,
  readWhatsAppStickerExif,
} from '../src/media/webpExif.js';

const execFileAsync = promisify(execFile);

function makeChunk(fourcc: string, data: Buffer): Buffer {
  const pad = data.length % 2;
  const out = Buffer.alloc(8 + data.length + pad);
  out.write(fourcc, 0, 4, 'ascii');
  out.writeUInt32LE(data.length, 4);
  data.copy(out, 8);
  return out;
}

function makeSyntheticRiffWebp(chunks: Array<{ fourcc: string; data: Buffer }>): Buffer {
  const body = Buffer.concat([
    Buffer.from('WEBP', 'ascii'),
    ...chunks.map((c) => makeChunk(c.fourcc, c.data)),
  ]);
  const hdr = Buffer.alloc(8);
  hdr.write('RIFF', 0, 4, 'ascii');
  hdr.writeUInt32LE(body.length, 4);
  return Buffer.concat([hdr, body]);
}

test('attachWhatsAppStickerExif synthesizes VP8X and embeds sound-sha256 on static WebP', () => {
  // Minimal VP8 frame header with keyframe signature 9d 01 2a and 512x512 dimensions.
  const vp8 = Buffer.alloc(16);
  vp8[3] = 0x9d;
  vp8[4] = 0x01;
  vp8[5] = 0x2a;
  vp8.writeUInt16LE(512, 6);
  vp8.writeUInt16LE(512, 8);

  const syntheticStatic = makeSyntheticRiffWebp([{ fourcc: 'VP8 ', data: vp8 }]);
  const soundHash = crypto.createHash('sha256').update('test-audio').digest('base64');

  const tagged = attachWhatsAppStickerExif(syntheticStatic, {
    packName: 'StickerAudio',
    author: 'Mrtyking',
    emojis: ['🔊'],
    soundSha256: soundHash,
  });

  assert.equal(tagged.subarray(0, 4).toString('ascii'), 'RIFF');
  assert.equal(tagged.subarray(8, 12).toString('ascii'), 'WEBP');
  assert.equal(tagged.subarray(12, 16).toString('ascii'), 'VP8X');
  assert.equal((tagged[20]! & 0x08) !== 0, true);

  const parsed = readWhatsAppStickerExif(tagged);
  assert.ok(parsed);
  assert.equal(parsed['sticker-pack-name'], 'StickerAudio');
  assert.equal(parsed['sticker-pack-publisher'], 'Mrtyking');
  assert.equal(parsed['sound-sha256'], soundHash);
  assert.deepEqual(parsed.emojis, ['🔊']);
});

test('convertToStickerMedia converts synthetic video with audio into animated WebP + single-stream Ogg/Opus', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'stickeraudio-test-'));
  try {
    const sampleMp4 = path.join(tmpDir, 'sample.mp4');
    await execFileAsync('ffmpeg', [
      '-y',
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc=duration=2:size=640x360:rate=24',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=2',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      sampleMp4,
    ]);

    const inputBuffer = await fs.readFile(sampleMp4);
    const converted = await convertToStickerMedia({
      inputBuffer,
      inputMime: 'video/mp4',
      includeAudio: true,
      packName: 'StickerAudio',
      author: 'Mrtyking',
      emoji: '🔊',
      fit: 'contain',
      maxDurationSeconds: 10,
    });

    assert.equal(converted.isAnimated, true);
    assert.equal(isAnimatedWebpBuffer(converted.webpBuffer), true);
    assert.ok(converted.webpBuffer.length <= 950_000);
    assert.ok(converted.oggBuffer && converted.oggBuffer.length > 0 && converted.oggBuffer.length <= 950_000);

    const expectedAudioHash = crypto.createHash('sha256').update(converted.oggBuffer!).digest('base64');
    const exif = readWhatsAppStickerExif(converted.webpBuffer);
    assert.ok(exif);
    assert.equal(exif['sound-sha256'], expectedAudioHash);
    assert.equal(exif['sticker-pack-name'], 'StickerAudio');
    assert.equal(exif['sticker-pack-publisher'], 'Mrtyking');

    const oggFile = path.join(tmpDir, 'out.ogg');
    await fs.writeFile(oggFile, converted.oggBuffer!);
    const probedAudio = await probeMedia(oggFile);
    assert.equal(probedAudio.hasAudio, true);
    assert.equal(probedAudio.hasVideo, false);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('convertToStickerMedia falls back cleanly for silent video/GIF and supports image + external audio', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'stickeraudio-test2-'));
  try {
    const silentMp4 = path.join(tmpDir, 'silent.mp4');
    await execFileAsync('ffmpeg', [
      '-y',
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc=duration=1.5:size=320x320:rate=15',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      silentMp4,
    ]);

    const silentConverted = await convertToStickerMedia({
      inputBuffer: await fs.readFile(silentMp4),
      inputMime: 'video/mp4',
      includeAudio: true,
      packName: 'StickerAudio',
      author: 'Mrtyking',
      emoji: '🔊',
      fit: 'cover',
      maxDurationSeconds: 10,
    });
    assert.equal(silentConverted.isAnimated, true);
    assert.equal(silentConverted.oggBuffer, undefined);
    const silentExif = readWhatsAppStickerExif(silentConverted.webpBuffer);
    assert.equal(silentExif?.['sound-sha256'], undefined);

    const pngPath = path.join(tmpDir, 'img.png');
    const wavPath = path.join(tmpDir, 'sound.wav');
    await execFileAsync('ffmpeg', [
      '-y',
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=c=blue:s=300x300',
      '-frames:v',
      '1',
      pngPath,
    ]);
    await execFileAsync('ffmpeg', [
      '-y',
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=520:duration=1.5',
      wavPath,
    ]);

    const combo = await convertToStickerMedia({
      inputBuffer: await fs.readFile(pngPath),
      inputMime: 'image/png',
      externalAudioBuffer: await fs.readFile(wavPath),
      includeAudio: true,
      packName: 'StickerAudio',
      author: 'Mrtyking',
      emoji: '🔊',
      fit: 'contain',
      maxDurationSeconds: 10,
    });
    assert.equal(combo.isAnimated, true);
    assert.ok(combo.oggBuffer && combo.oggBuffer.length > 0);
    assert.ok(readWhatsAppStickerExif(combo.webpBuffer)?.['sound-sha256']);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
