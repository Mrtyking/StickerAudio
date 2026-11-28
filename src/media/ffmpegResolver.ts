import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { promisify } from 'node:util';
import type { AppConfig } from '../config.js';

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);
const REQUIRED_ENCODERS = ['libopus', 'libwebp_anim', 'libwebp'];

async function runs(bin: string): Promise<boolean> {
  try {
    await execFileAsync(bin, ['-version'], { timeout: 10_000 });
    return true;
  } catch {
    return false;
  }
}

async function hasEncoders(bin: string): Promise<boolean> {
  try {
    const { stdout } = await execFileAsync(bin, ['-hide_banner', '-encoders'], {
      timeout: 15_000,
      maxBuffer: 4 * 1024 * 1024,
    });
    return REQUIRED_ENCODERS.every((enc) => stdout.includes(enc));
  } catch {
    return false;
  }
}

/**
 * ffmpeg-static downloads its binary in an install script, which hosts that run
 * `npm install --ignore-scripts` skip. Run that script on demand if the binary is missing.
 */
async function ensureFfmpegStaticBinary(): Promise<string | undefined> {
  let binPath: string | null;
  let pkgDir: string;
  try {
    binPath = require('ffmpeg-static') as string | null;
    pkgDir = path.dirname(require.resolve('ffmpeg-static/package.json'));
  } catch {
    return undefined;
  }
  if (!binPath) return undefined;
  if (fs.existsSync(binPath)) return binPath;

  const installScript = path.join(pkgDir, 'install.js');
  if (!fs.existsSync(installScript)) return undefined;
  try {
    await execFileAsync(process.execPath, [installScript], { cwd: pkgDir, timeout: 180_000 });
  } catch {
    return undefined;
  }
  if (!fs.existsSync(binPath)) return undefined;
  if (process.platform !== 'win32') {
    try {
      fs.chmodSync(binPath, 0o755);
    } catch {
      // ignore
    }
  }
  return binPath;
}

function ffprobeStaticPath(): string | undefined {
  try {
    const p = (require('ffprobe-static') as { path?: string }).path;
    return p && fs.existsSync(p) ? p : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Picks a working ffmpeg (with libopus + libwebp_anim) and ffprobe.
 * Order: configured/system binaries, then bundled ffmpeg-static / ffprobe-static.
 */
export async function resolveFfmpegBinaries(config: AppConfig): Promise<void> {
  if (!((await runs(config.ffmpegPath)) && (await hasEncoders(config.ffmpegPath)))) {
    const fallback = await ensureFfmpegStaticBinary();
    if (fallback && (await runs(fallback)) && (await hasEncoders(fallback))) {
      config.ffmpegPath = fallback;
    } else {
      throw new Error(
        'No usable FFmpeg found (needs libopus + libwebp_anim). Install ffmpeg or set FFMPEG_PATH.'
      );
    }
  }

  if (!(await runs(config.ffprobePath))) {
    const fallback = ffprobeStaticPath();
    if (fallback && (await runs(fallback))) {
      config.ffprobePath = fallback;
    } else {
      throw new Error('FFprobe not found. Install ffprobe or set FFPROBE_PATH.');
    }
  }
}
