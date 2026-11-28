import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';
import type { AppConfig } from '../config.js';

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);

async function works(bin: string): Promise<boolean> {
  try {
    await execFileAsync(bin, ['-version'], { timeout: 10_000 });
    return true;
  } catch {
    return false;
  }
}

function bundled(moduleName: string, pick: (m: unknown) => string | null | undefined): string | undefined {
  try {
    return pick(require(moduleName)) ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * Makes sure ffmpeg/ffprobe are runnable. Uses the system binaries (or FFMPEG_PATH) when available,
 * otherwise falls back to the bundled ffmpeg-static / ffprobe-static binaries (useful on bot hosting panels).
 */
export async function resolveFfmpegBinaries(config: AppConfig): Promise<void> {
  if (!(await works(config.ffmpegPath))) {
    const fallback = bundled('ffmpeg-static', (m) => m as string);
    if (fallback && (await works(fallback))) config.ffmpegPath = fallback;
    else throw new Error('FFmpeg not found. Install ffmpeg or set FFMPEG_PATH.');
  }
  if (!(await works(config.ffprobePath))) {
    const fallback = bundled('ffprobe-static', (m) => (m as { path?: string }).path);
    if (fallback && (await works(fallback))) config.ffprobePath = fallback;
    else throw new Error('FFprobe not found. Install ffprobe or set FFPROBE_PATH.');
  }

  const { stdout } = await execFileAsync(config.ffmpegPath, ['-hide_banner', '-encoders'], {
    timeout: 15_000,
    maxBuffer: 4 * 1024 * 1024,
  });
  for (const enc of ['libopus', 'libwebp_anim', 'libwebp']) {
    if (!stdout.includes(enc)) {
      throw new Error(`FFmpeg at "${config.ffmpegPath}" is missing the "${enc}" encoder.`);
    }
  }
}
