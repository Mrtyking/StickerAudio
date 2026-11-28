import { Writable } from 'node:stream';
import pino from 'pino';

interface PinoLogEntry {
  level?: number;
  time?: number;
  scope?: string;
  msg?: string;
  err?: unknown;
  [key: string]: unknown;
}

function levelLabel(level = 30): string {
  if (level >= 60) return 'FATAL';
  if (level >= 50) return 'ERROR';
  if (level >= 40) return 'WARN ';
  if (level >= 30) return 'INFO ';
  return 'DEBUG';
}

/** Extracts a concise, single-line root cause from any Error, Boom, DiscordAPIError, or FFmpeg error. */
export function formatErrorSummary(err: unknown): string {
  if (!err) return 'Unknown error';
  if (typeof err === 'string') return err.split(/\r?\n/)[0]?.trim() || 'Unknown error';
  if (typeof err !== 'object') return String(err);

  const obj = err as Record<string, unknown>;
  const rawMessage =
    typeof obj.message === 'string'
      ? obj.message
      : typeof (obj.err as Record<string, unknown> | undefined)?.message === 'string'
        ? String((obj.err as Record<string, unknown>).message)
        : 'Unexpected error';

  // Keep only the first meaningful line (strips multi-line FFmpeg banners or stack dumps).
  const firstLine =
    rawMessage
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length > 0 && !l.startsWith('Command failed:')) ??
    rawMessage.split(/\r?\n/)[0]?.trim() ??
    'Unexpected error';

  const cleanMsg = firstLine.length > 160 ? `${firstLine.slice(0, 157)}...` : firstLine;

  const details: string[] = [];
  const boomCode = (obj.output as { statusCode?: unknown } | undefined)?.statusCode;
  if (obj.code !== undefined && obj.code !== '') {
    details.push(`code ${String(obj.code)}`);
  } else if (boomCode !== undefined) {
    details.push(`code ${String(boomCode)}`);
  }
  if (typeof obj.status === 'number') {
    details.push(`HTTP ${obj.status}`);
  }

  return details.length > 0 ? `${cleanMsg} [${details.join(', ')}]` : cleanMsg;
}

function formatTime(epochMs?: number): string {
  const d = epochMs ? new Date(epochMs) : new Date();
  return d.toISOString().slice(11, 19);
}

/** Creates a clean, single-line, ANSI-free production logger grouped by module scope. */
export function createAppLogger(level = 'info'): pino.Logger {
  const stream = new Writable({
    write(chunk: Buffer | string, _encoding, callback) {
      try {
        const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
        for (const line of text.split(/\r?\n/)) {
          if (!line.trim()) continue;
          const entry = JSON.parse(line) as PinoLogEntry;
          const lvl = entry.level ?? 30;
          const tag = levelLabel(lvl);
          const scope = (entry.scope ?? 'SYSTEM').toUpperCase().padEnd(8, ' ');
          const baseMsg = (entry.msg ?? '').replace(/\s+/g, ' ').trim();
          const errPart = entry.err ? formatErrorSummary(entry.err) : '';

          const fullLine =
            baseMsg && errPart
              ? `[${formatTime(entry.time)}] ${tag} [${scope}] ${baseMsg} — ${errPart}\n`
              : `[${formatTime(entry.time)}] ${tag} [${scope}] ${baseMsg || errPart}\n`;

          if (lvl >= 50) {
            process.stderr.write(fullLine);
          } else {
            process.stdout.write(fullLine);
          }
        }
      } catch {
        // Fallback if non-JSON chunk arrives
      }
      callback();
    },
  });

  return pino({ level }, stream);
}

/** Silent logger for third-party internals (Baileys Signal/WebSocket noise). */
export function createSilentLogger(): pino.Logger {
  return pino({ level: 'silent' });
}
