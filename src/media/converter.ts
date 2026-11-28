import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { StickerFit } from '../config.js';
import { attachWhatsAppStickerExif, isAnimatedWebpBuffer } from './webpExif.js';

const execFileAsync = promisify(execFile);

export const MAX_STICKER_BYTES = 950_000;
export const MAX_AUDIO_BYTES = 950_000;
const FFMPEG_TIMEOUT_MS = 90_000;

export interface MediaProbeResult {
  hasVideo: boolean;
  hasAudio: boolean;
  isImage: boolean;
  width: number;
  height: number;
  durationSec: number;
  formatName: string;
}

export interface ConvertStickerOptions {
  inputBuffer: Buffer;
  inputMime?: string;
  externalAudioBuffer?: Buffer;
  includeAudio: boolean;
  packName: string;
  author: string;
  emoji: string;
  fit: StickerFit;
  maxDurationSeconds: number;
  ffmpegPath?: string;
  ffprobePath?: string;
}

export interface ConvertedStickerMedia {
  webpBuffer: Buffer;
  oggBuffer?: Buffer;
  audioDurationSeconds?: number;
  isAnimated: boolean;
  width: number;
  height: number;
}

interface WebpPreset {
  side: number;
  fps: number;
  quality: number;
}

const WEBP_PRESETS: WebpPreset[] = [
  { side: 512, fps: 15, quality: 75 },
  { side: 384, fps: 15, quality: 65 },
  { side: 320, fps: 12, quality: 60 },
  { side: 256, fps: 12, quality: 55 },
  { side: 256, fps: 10, quality: 45 },
  { side: 192, fps: 10, quality: 40 },
  { side: 160, fps: 8, quality: 35 },
  { side: 128, fps: 8, quality: 30 },
];

interface FfprobeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  duration?: string;
}

interface FfprobeOutput {
  streams?: FfprobeStream[];
  format?: {
    format_name?: string;
    duration?: string;
  };
}

function guessExtension(mime?: string): string {
  const m = (mime ?? '').toLowerCase();
  if (m.includes('webp')) return 'webp';
  if (m.includes('gif')) return 'gif';
  if (m.includes('png')) return 'png';
  if (m.includes('jpeg') || m.includes('jpg')) return 'jpg';
  if (m.includes('ogg')) return 'ogg';
  if (m.includes('mpeg') || m.includes('mp3')) return 'mp3';
  if (m.includes('quicktime')) return 'mov';
  if (m.includes('webm')) return 'webm';
  return 'mp4';
}

function buildScaleFilter(side: number, fit: StickerFit): string {
  if (fit === 'cover') {
    return `scale=w=${side}:h=${side}:force_original_aspect_ratio=increase,crop=${side}:${side},format=rgba`;
  }
  return `scale=w=${side}:h=${side}:force_original_aspect_ratio=decrease,pad=${side}:${side}:(ow-iw)/2:(oh-ih)/2:color=0x00000000,format=rgba`;
}

export async function probeMedia(filePath: string, ffprobePath = 'ffprobe'): Promise<MediaProbeResult> {
  const { stdout } = await execFileAsync(
    ffprobePath,
    ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', filePath],
    { timeout: 20_000, maxBuffer: 4 * 1024 * 1024 }
  );

  const data = JSON.parse(stdout) as FfprobeOutput;
  const streams = data.streams ?? [];
  const videoStream = streams.find((s) => s.codec_type === 'video');
  const audioStream = streams.find((s) => s.codec_type === 'audio');
  const formatName = (data.format?.format_name ?? '').toLowerCase();

  const rawDuration =
    Number.parseFloat(videoStream?.duration ?? '') ||
    Number.parseFloat(audioStream?.duration ?? '') ||
    Number.parseFloat(data.format?.duration ?? '') ||
    0;

  const isStaticImageCodec = ['mjpeg', 'png', 'bmp', 'tiff'].includes(videoStream?.codec_name ?? '');
  const isImage =
    Boolean(videoStream) &&
    (isStaticImageCodec || formatName.includes('image2') || formatName.includes('png_pipe') || formatName.includes('jpeg_pipe')) &&
    rawDuration <= 0.1;

  return {
    hasVideo: Boolean(videoStream),
    hasAudio: Boolean(audioStream),
    isImage,
    width: videoStream?.width ?? 512,
    height: videoStream?.height ?? 512,
    durationSec: Number.isFinite(rawDuration) ? rawDuration : 0,
    formatName,
  };
}

async function encodeOggOpus(
  inputPath: string,
  outPath: string,
  durationSec: number,
  ffmpegPath: string
): Promise<{ oggBuffer: Buffer; seconds: number }> {
  const safeDuration = Math.max(1, durationSec);
  const idealBitrate = Math.max(12_000, Math.min(32_000, Math.floor((880_000 * 8) / safeDuration)));
  const bitrates = Array.from(new Set([idealBitrate, 24_000, 16_000, 12_000])).sort((a, b) => b - a);

  for (const bitrate of bitrates) {
    await execFileAsync(
      ffmpegPath,
      [
        '-y',
        '-v',
        'error',
        '-i',
        inputPath,
        '-t',
        safeDuration.toFixed(3),
        '-vn',
        '-sn',
        '-dn',
        '-map',
        '0:a:0',
        '-map_metadata',
        '-1',
        '-c:a',
        'libopus',
        '-ac',
        '1',
        '-ar',
        '48000',
        '-b:a',
        String(bitrate),
        '-vbr',
        'on',
        '-application',
        'audio',
        outPath,
      ],
      { timeout: FFMPEG_TIMEOUT_MS }
    );

    const oggBuffer = await fs.readFile(outPath);
    if (oggBuffer.length <= MAX_AUDIO_BYTES) {
      return { oggBuffer, seconds: Math.max(1, Math.round(safeDuration)) };
    }
  }

  throw new Error('No se pudo comprimir el audio por debajo de 1 MB para WhatsApp');
}

async function encodeAnimatedWebp(
  inputPath: string,
  outPath: string,
  durationSec: number,
  fit: StickerFit,
  ffmpegPath: string,
  exifOptions: { packName: string; author: string; emoji: string; soundSha256?: string }
): Promise<{ webpBuffer: Buffer; side: number }> {
  const startIdx = durationSec <= 5 ? 0 : durationSec <= 10 ? 1 : 3;

  for (let i = startIdx; i < WEBP_PRESETS.length; i++) {
    const preset = WEBP_PRESETS[i]!;
    const vf = `fps=${preset.fps},${buildScaleFilter(preset.side, fit)}`;
    await execFileAsync(
      ffmpegPath,
      [
        '-y',
        '-v',
        'error',
        '-i',
        inputPath,
        '-t',
        Math.max(0.5, durationSec).toFixed(3),
        '-vf',
        vf,
        '-c:v',
        'libwebp_anim',
        '-lossless',
        '0',
        '-compression_level',
        '4',
        '-q:v',
        String(preset.quality),
        '-loop',
        '0',
        '-an',
        outPath,
      ],
      { timeout: FFMPEG_TIMEOUT_MS }
    );

    const rawWebp = await fs.readFile(outPath);
    const tagged = attachWhatsAppStickerExif(rawWebp, {
      packName: exifOptions.packName,
      author: exifOptions.author,
      emojis: exifOptions.emoji ? [exifOptions.emoji] : [],
      soundSha256: exifOptions.soundSha256,
    });
    if (tagged.length <= MAX_STICKER_BYTES) {
      return { webpBuffer: tagged, side: preset.side };
    }
  }

  throw new Error('El video es demasiado pesado para ajustarse al límite de 1 MB por sticker');
}

async function encodeStaticWebp(
  inputPath: string,
  outPath: string,
  fit: StickerFit,
  ffmpegPath: string,
  exifOptions: { packName: string; author: string; emoji: string; soundSha256?: string },
  forceAnimatedForSound: boolean,
  audioDurationSec: number
): Promise<{ webpBuffer: Buffer; isAnimated: boolean }> {
  if (forceAnimatedForSound) {
    // WhatsApp sound stickers on mobile expect an animated WebP container.
    const loopDur = Math.max(1, Math.min(3, audioDurationSec));
    const vf = `loop=loop=-1:size=1:start=0,fps=4,${buildScaleFilter(512, fit)}`;
    await execFileAsync(
      ffmpegPath,
      [
        '-y',
        '-v',
        'error',
        '-i',
        inputPath,
        '-t',
        loopDur.toFixed(3),
        '-vf',
        vf,
        '-c:v',
        'libwebp_anim',
        '-lossless',
        '0',
        '-compression_level',
        '4',
        '-q:v',
        '75',
        '-loop',
        '0',
        '-an',
        outPath,
      ],
      { timeout: FFMPEG_TIMEOUT_MS }
    );
    const rawWebp = await fs.readFile(outPath);
    const tagged = attachWhatsAppStickerExif(rawWebp, {
      packName: exifOptions.packName,
      author: exifOptions.author,
      emojis: exifOptions.emoji ? [exifOptions.emoji] : [],
      soundSha256: exifOptions.soundSha256,
    });
    if (tagged.length <= MAX_STICKER_BYTES) {
      return { webpBuffer: tagged, isAnimated: true };
    }
  }

  for (const quality of [80, 65, 50, 35]) {
    await execFileAsync(
      ffmpegPath,
      [
        '-y',
        '-v',
        'error',
        '-i',
        inputPath,
        '-frames:v',
        '1',
        '-vf',
        buildScaleFilter(512, fit),
        '-c:v',
        'libwebp',
        '-lossless',
        '0',
        '-compression_level',
        '4',
        '-q:v',
        String(quality),
        '-an',
        outPath,
      ],
      { timeout: FFMPEG_TIMEOUT_MS }
    );

    const rawWebp = await fs.readFile(outPath);
    const tagged = attachWhatsAppStickerExif(rawWebp, {
      packName: exifOptions.packName,
      author: exifOptions.author,
      emojis: exifOptions.emoji ? [exifOptions.emoji] : [],
      soundSha256: exifOptions.soundSha256,
    });
    if (tagged.length <= MAX_STICKER_BYTES) {
      return { webpBuffer: tagged, isAnimated: false };
    }
  }

  throw new Error('La imagen es demasiado pesada para convertirse en sticker');
}

/**
 * Converts a video, GIF, image, or existing WebP into a WhatsApp-compliant sticker
 * (plus Ogg/Opus audio track and sound-sha256 EXIF linkage when audio is present).
 */
export async function convertToStickerMedia(options: ConvertStickerOptions): Promise<ConvertedStickerMedia> {
  const ffmpegPath = options.ffmpegPath || 'ffmpeg';
  const ffprobePath = options.ffprobePath || 'ffprobe';
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'stickeraudio-'));

  try {
    const inputExt = guessExtension(options.inputMime);
    const inputPath = path.join(tmpDir, `input.${inputExt}`);
    await fs.writeFile(inputPath, options.inputBuffer);

    let extAudioPath: string | undefined;
    let extAudioProbe: MediaProbeResult | undefined;
    if (options.externalAudioBuffer) {
      extAudioPath = path.join(tmpDir, 'external-audio.bin');
      await fs.writeFile(extAudioPath, options.externalAudioBuffer);
      extAudioProbe = await probeMedia(extAudioPath, ffprobePath);
    }

    const isInputWebp = options.inputMime?.toLowerCase().includes('webp') ?? false;
    const probe = isInputWebp
      ? {
          hasVideo: true,
          hasAudio: false,
          isImage: !isAnimatedWebpBuffer(options.inputBuffer),
          width: 512,
          height: 512,
          durationSec: 0,
          formatName: 'webp',
        }
      : await probeMedia(inputPath, ffprobePath);

    let oggBuffer: Buffer | undefined;
    let audioDurationSeconds: number | undefined;
    let soundSha256: string | undefined;

    if (options.includeAudio) {
      const audioSourcePath = extAudioProbe?.hasAudio
        ? extAudioPath
        : probe.hasAudio
          ? inputPath
          : undefined;
      const sourceDuration = extAudioProbe?.hasAudio
        ? extAudioProbe.durationSec
        : probe.durationSec;

      if (audioSourcePath) {
        const clampedAudioDur = Math.min(
          options.maxDurationSeconds,
          sourceDuration > 0 ? sourceDuration : options.maxDurationSeconds
        );
        const oggPath = path.join(tmpDir, 'audio.ogg');
        const audioRes = await encodeOggOpus(audioSourcePath, oggPath, clampedAudioDur, ffmpegPath);
        oggBuffer = audioRes.oggBuffer;
        audioDurationSeconds = audioRes.seconds;
        soundSha256 = crypto.createHash('sha256').update(oggBuffer).digest('base64');
      }
    }

    const exifOptions = {
      packName: options.packName,
      author: options.author,
      emoji: options.emoji,
      soundSha256,
    };

    if (isInputWebp && options.inputBuffer.length <= MAX_STICKER_BYTES - 512) {
      const tagged = attachWhatsAppStickerExif(options.inputBuffer, {
        packName: exifOptions.packName,
        author: exifOptions.author,
        emojis: exifOptions.emoji ? [exifOptions.emoji] : [],
        soundSha256,
      });
      return {
        webpBuffer: tagged,
        oggBuffer,
        audioDurationSeconds,
        isAnimated: isAnimatedWebpBuffer(tagged),
        width: 512,
        height: 512,
      };
    }

    const outWebpPath = path.join(tmpDir, 'sticker.webp');
    if (probe.isImage) {
      const staticRes = await encodeStaticWebp(
        inputPath,
        outWebpPath,
        options.fit,
        ffmpegPath,
        exifOptions,
        Boolean(oggBuffer),
        audioDurationSeconds ?? 3
      );
      return {
        webpBuffer: staticRes.webpBuffer,
        oggBuffer,
        audioDurationSeconds,
        isAnimated: staticRes.isAnimated,
        width: 512,
        height: 512,
      };
    }

    const clampedVisualDur = Math.min(
      options.maxDurationSeconds,
      probe.durationSec > 0 ? probe.durationSec : options.maxDurationSeconds
    );
    const animRes = await encodeAnimatedWebp(
      inputPath,
      outWebpPath,
      clampedVisualDur,
      options.fit,
      ffmpegPath,
      exifOptions
    );

    return {
      webpBuffer: animRes.webpBuffer,
      oggBuffer,
      audioDurationSeconds,
      isAnimated: true,
      width: animRes.side,
      height: animRes.side,
    };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}
