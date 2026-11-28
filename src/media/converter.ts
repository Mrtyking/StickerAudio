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
  videoDurationSec: number;
  audioDurationSec: number;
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
  scaleSide: number;
  fps: number;
  quality: number;
}

// High-definition smooth 512x512 presets utilizing WhatsApp's ~950 KB sticker budget.
const WEBP_PRESETS: WebpPreset[] = [
  { scaleSide: 512, fps: 24, quality: 82 },
  { scaleSide: 512, fps: 20, quality: 75 },
  { scaleSide: 512, fps: 16, quality: 66 },
  { scaleSide: 512, fps: 14, quality: 56 },
  { scaleSide: 512, fps: 12, quality: 46 },
  { scaleSide: 512, fps: 10, quality: 36 },
  { scaleSide: 384, fps: 10, quality: 34 },
  { scaleSide: 320, fps: 10, quality: 30 },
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

function buildScaleFilter(scaleSide: number, fit: StickerFit): string {
  const base =
    fit === 'cover'
      ? `scale=w=${scaleSide}:h=${scaleSide}:force_original_aspect_ratio=increase:flags=lanczos,crop=${scaleSide}:${scaleSide}`
      : `scale=w=${scaleSide}:h=${scaleSide}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${scaleSide}:${scaleSide}:(ow-iw)/2:(oh-ih)/2:color=0x00000000`;
  const finalCanvas = scaleSide === 512 ? base : `${base},scale=512:512:flags=lanczos`;
  return `${finalCanvas},format=rgba`;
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

  const videoDurationSec = Number.parseFloat(videoStream?.duration ?? '') || 0;
  const audioDurationSec = Number.parseFloat(audioStream?.duration ?? '') || 0;
  const formatDurationSec = Number.parseFloat(data.format?.duration ?? '') || 0;
  const rawDuration = videoDurationSec || audioDurationSec || formatDurationSec || 0;

  const isStaticImageCodec = ['mjpeg', 'png', 'bmp', 'tiff'].includes(videoStream?.codec_name ?? '');
  const isImage =
    Boolean(videoStream) &&
    (isStaticImageCodec ||
      formatName.includes('image2') ||
      formatName.includes('png_pipe') ||
      formatName.includes('jpeg_pipe')) &&
    rawDuration <= 0.1;

  return {
    hasVideo: Boolean(videoStream),
    hasAudio: Boolean(audioStream),
    isImage,
    width: videoStream?.width ?? 512,
    height: videoStream?.height ?? 512,
    durationSec: Number.isFinite(rawDuration) ? rawDuration : 0,
    videoDurationSec: Number.isFinite(videoDurationSec) ? videoDurationSec : 0,
    audioDurationSec: Number.isFinite(audioDurationSec) ? audioDurationSec : 0,
    formatName,
  };
}

async function encodeOggOpus(
  inputPath: string,
  outPath: string,
  durationSec: number,
  ffmpegPath: string
): Promise<{ oggBuffer: Buffer; seconds: number }> {
  const safeDuration = Math.max(0.5, durationSec);
  const durStr = safeDuration.toFixed(3);
  // High-clarity 64 kbps 48 kHz Opus for crisp music/vocals locked to exact visual duration.
  const idealBitrate = Math.max(16_000, Math.min(64_000, Math.floor((880_000 * 8) / safeDuration)));
  const bitrates = Array.from(new Set([idealBitrate, 48_000, 32_000, 20_000, 14_000])).sort(
    (a, b) => b - a
  );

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
        durStr,
        '-vn',
        '-sn',
        '-dn',
        '-map',
        '0:a:0',
        '-map_metadata',
        '-1',
        '-af',
        `aresample=async=1:first_pts=0,apad=whole_dur=${durStr}`,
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
        '-compression_level',
        '10',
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

async function encodeRawAnimatedWebp(
  inputPath: string,
  outPath: string,
  durationSec: number,
  fit: StickerFit,
  ffmpegPath: string
): Promise<{ rawWebp: Buffer; side: number }> {
  const safeDuration = Math.max(0.5, durationSec);
  const durStr = safeDuration.toFixed(3);
  const startIdx = safeDuration <= 5 ? 0 : safeDuration <= 9 ? 1 : safeDuration <= 12 ? 2 : 3;
  const maxRawBytes = MAX_STICKER_BYTES - 512;

  for (let i = startIdx; i < WEBP_PRESETS.length; i++) {
    const preset = WEBP_PRESETS[i]!;
    // Reset PTS to 0 and pace frames evenly so animation stays locked in rhythm with the audio track.
    const vf = `setpts=PTS-STARTPTS,fps=${preset.fps}:round=near,${buildScaleFilter(preset.scaleSide, fit)}`;
    await execFileAsync(
      ffmpegPath,
      [
        '-y',
        '-v',
        'error',
        '-threads',
        '0',
        '-i',
        inputPath,
        '-t',
        durStr,
        '-vf',
        vf,
        '-c:v',
        'libwebp_anim',
        '-lossless',
        '0',
        '-compression_level',
        '3',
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
    if (rawWebp.length <= maxRawBytes) {
      return { rawWebp, side: 512 };
    }
  }

  throw new Error('El video es demasiado pesado para ajustarse al límite de 1 MB por sticker');
}

async function encodeRawStaticWebp(
  inputPath: string,
  outPath: string,
  fit: StickerFit,
  ffmpegPath: string,
  forceAnimatedForSound: boolean,
  audioDurationSec: number
): Promise<{ rawWebp: Buffer; isAnimated: boolean }> {
  const maxRawBytes = MAX_STICKER_BYTES - 512;

  if (forceAnimatedForSound) {
    const loopDur = Math.max(1, Math.min(3, audioDurationSec));
    const vf = `loop=loop=-1:size=1:start=0,fps=4,${buildScaleFilter(512, fit)}`;
    await execFileAsync(
      ffmpegPath,
      [
        '-y',
        '-v',
        'error',
        '-threads',
        '0',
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
        '2',
        '-q:v',
        '78',
        '-loop',
        '0',
        '-an',
        outPath,
      ],
      { timeout: FFMPEG_TIMEOUT_MS }
    );
    const rawWebp = await fs.readFile(outPath);
    if (rawWebp.length <= maxRawBytes) {
      return { rawWebp, isAnimated: true };
    }
  }

  for (const quality of [85, 70, 55, 40]) {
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
        '3',
        '-q:v',
        String(quality),
        '-an',
        outPath,
      ],
      { timeout: FFMPEG_TIMEOUT_MS }
    );

    const rawWebp = await fs.readFile(outPath);
    if (rawWebp.length <= maxRawBytes) {
      return { rawWebp, isAnimated: false };
    }
  }

  throw new Error('La imagen es demasiado pesada para convertirse en sticker');
}

/**
 * Converts a video, GIF, image, or existing WebP into a high-definition WhatsApp sticker
 * with synchronized Ogg/Opus audio, running both FFmpeg pipelines in parallel.
 */
export async function convertToStickerMedia(options: ConvertStickerOptions): Promise<ConvertedStickerMedia> {
  const ffmpegPath = options.ffmpegPath || 'ffmpeg';
  const ffprobePath = options.ffprobePath || 'ffprobe';
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'stickeraudio-'));

  try {
    const inputExt = guessExtension(options.inputMime);
    const inputPath = path.join(tmpDir, `input.${inputExt}`);
    const writeTasks: Array<Promise<unknown>> = [fs.writeFile(inputPath, options.inputBuffer)];

    let extAudioPath: string | undefined;
    if (options.externalAudioBuffer) {
      extAudioPath = path.join(tmpDir, 'external-audio.bin');
      writeTasks.push(fs.writeFile(extAudioPath, options.externalAudioBuffer));
    }
    await Promise.all(writeTasks);

    const isInputWebp = options.inputMime?.toLowerCase().includes('webp') ?? false;
    const [probe, extAudioProbe] = await Promise.all([
      isInputWebp
        ? Promise.resolve<MediaProbeResult>({
            hasVideo: true,
            hasAudio: false,
            isImage: !isAnimatedWebpBuffer(options.inputBuffer),
            width: 512,
            height: 512,
            durationSec: 0,
            videoDurationSec: 0,
            audioDurationSec: 0,
            formatName: 'webp',
          })
        : probeMedia(inputPath, ffprobePath),
      extAudioPath ? probeMedia(extAudioPath, ffprobePath) : Promise.resolve(undefined),
    ]);

    const audioSourcePath = options.includeAudio
      ? extAudioProbe?.hasAudio
        ? extAudioPath
        : probe.hasAudio
          ? inputPath
          : undefined
      : undefined;

    // Lock visual and audio durations together when derived from the same video so rhythm stays synchronized.
    const sameSourceSyncDur =
      !extAudioProbe?.hasAudio && probe.videoDurationSec > 0
        ? probe.videoDurationSec
        : probe.durationSec;

    const clampedVisualDur = Math.min(
      options.maxDurationSeconds,
      sameSourceSyncDur > 0 ? sameSourceSyncDur : options.maxDurationSeconds
    );

    const rawAudioDur = extAudioProbe?.hasAudio ? extAudioProbe.durationSec : sameSourceSyncDur;
    const clampedAudioDur = Math.min(
      options.maxDurationSeconds,
      rawAudioDur > 0 ? rawAudioDur : clampedVisualDur
    );

    const oggPath = path.join(tmpDir, 'audio.ogg');
    const outWebpPath = path.join(tmpDir, 'sticker.webp');

    const audioTask = audioSourcePath
      ? encodeOggOpus(audioSourcePath, oggPath, clampedAudioDur, ffmpegPath)
      : Promise.resolve(undefined);

    const visualTask: Promise<{ rawWebp: Buffer; side: number; isAnimated: boolean }> =
      isInputWebp && options.inputBuffer.length <= MAX_STICKER_BYTES - 512
        ? Promise.resolve({
            rawWebp: options.inputBuffer,
            side: 512,
            isAnimated: isAnimatedWebpBuffer(options.inputBuffer),
          })
        : probe.isImage
          ? encodeRawStaticWebp(
              inputPath,
              outWebpPath,
              options.fit,
              ffmpegPath,
              Boolean(audioSourcePath),
              clampedAudioDur
            ).then((r) => ({ rawWebp: r.rawWebp, side: 512, isAnimated: r.isAnimated }))
          : encodeRawAnimatedWebp(
              inputPath,
              outWebpPath,
              clampedVisualDur,
              options.fit,
              ffmpegPath
            ).then((r) => ({ rawWebp: r.rawWebp, side: r.side, isAnimated: true }));

    const [audioRes, visualRes] = await Promise.all([audioTask, visualTask]);

    const oggBuffer = audioRes?.oggBuffer;
    const audioDurationSeconds = audioRes?.seconds;
    const soundSha256 = oggBuffer
      ? crypto.createHash('sha256').update(oggBuffer).digest('base64')
      : undefined;

    const taggedWebp = attachWhatsAppStickerExif(visualRes.rawWebp, {
      packName: options.packName,
      author: options.author,
      emojis: options.emoji ? [options.emoji] : [],
      soundSha256,
    });

    return {
      webpBuffer: taggedWebp,
      oggBuffer,
      audioDurationSeconds,
      isAnimated: visualRes.isAnimated,
      width: visualRes.side,
      height: visualRes.side,
    };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}
