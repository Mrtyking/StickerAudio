export type SocialPlatform = 'tiktok' | 'instagram';

export interface DetectedSocialUrl {
  platform: SocialPlatform;
  url: string;
}

export interface DownloadedSocialVideo {
  platform: SocialPlatform;
  buffer: Buffer;
  mime: string;
}

const MAX_SOCIAL_VIDEO_BYTES = 45 * 1024 * 1024;
const API_TIMEOUT_MS = 20_000;
const DOWNLOAD_TIMEOUT_MS = 35_000;

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

const TIKTOK_URL_REGEX =
  /https?:\/\/(?:(?:www|vm|vt|m)\.)?tiktok\.com\/[^\s<>"{}|\\^`[\]]+/i;

const INSTAGRAM_URL_REGEX =
  /https?:\/\/(?:www\.)?(?:instagram\.com|instagr\.am)\/(?:reels?|p|tv|share\/reels?|share\/p)\/[^\s<>"{}|\\^`[\]]+/i;

/** Detects a TikTok or Instagram video/reel link inside a chat message. */
export function extractSocialVideoUrl(text: string): DetectedSocialUrl | undefined {
  if (!text) return undefined;

  const ttMatch = text.match(TIKTOK_URL_REGEX);
  if (ttMatch?.[0]) {
    return { platform: 'tiktok', url: cleanTrailingPunctuation(ttMatch[0]) };
  }

  const igMatch = text.match(INSTAGRAM_URL_REGEX);
  if (igMatch?.[0]) {
    return { platform: 'instagram', url: cleanTrailingPunctuation(igMatch[0]) };
  }

  return undefined;
}

function cleanTrailingPunctuation(rawUrl: string): string {
  return rawUrl.replace(/[),.!;?]+$/, '');
}

export function extractInstagramShortcode(url: string): string | undefined {
  const match = url.match(/\/(?:reels?|p|tv)\/([A-Za-z0-9_-]{5,32})/i);
  return match?.[1];
}

export function unescapeEmbeddedUrl(raw: string): string {
  return raw
    .replace(/\\\\\//g, '/')
    .replace(/\\\//g, '/')
    .replace(/\\u0026/gi, '&')
    .replace(/\\u0025/gi, '%')
    .replace(/&amp;/gi, '&')
    .trim();
}

async function fetchVideoBufferWithLimit(videoUrl: string, referer?: string): Promise<Buffer> {
  const res = await fetch(videoUrl, {
    headers: {
      'User-Agent': BROWSER_UA,
      ...(referer ? { Referer: referer } : {}),
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
  });

  if (!res.ok) {
    throw new Error(`Descarga fallida (HTTP ${res.status})`);
  }

  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('text/html') || contentType.includes('application/json')) {
    throw new Error('El servidor devolvió una página en lugar de un archivo de video');
  }

  const contentLength = Number.parseInt(res.headers.get('content-length') || '0', 10);
  if (contentLength > MAX_SOCIAL_VIDEO_BYTES) {
    throw new Error('El video supera el límite máximo permitido de 45 MB');
  }

  if (!res.body) {
    throw new Error('Respuesta de video vacía');
  }

  const chunks: Buffer[] = [];
  let total = 0;
  const reader = res.body.getReader();

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > MAX_SOCIAL_VIDEO_BYTES) {
        await reader.cancel();
        throw new Error('El video supera el límite máximo permitido de 45 MB');
      }
      chunks.push(Buffer.from(value));
    }
  }

  const buffer = Buffer.concat(chunks, total);
  if (buffer.length < 2048) {
    throw new Error('El archivo descargado es demasiado pequeño o inválido');
  }

  const headAscii = buffer.subarray(0, 32).toString('utf8').trimStart().toLowerCase();
  if (headAscii.startsWith('<!doctype') || headAscii.startsWith('<html')) {
    throw new Error('No se pudo obtener el flujo directo MP4 del enlace');
  }

  return buffer;
}

interface TikWmResponse {
  code?: number;
  msg?: string;
  data?: {
    play?: string;
    hdplay?: string;
    size?: number;
    hd_size?: number;
    images?: unknown[];
  };
}

function resolveTikWmMediaUrl(candidate: string | undefined): string | undefined {
  if (!candidate) return undefined;
  const trimmed = candidate.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) return trimmed;
  return `https://www.tikwm.com${trimmed.startsWith('/') ? '' : '/'}${trimmed}`;
}

async function downloadFromTikWm(tiktokUrl: string): Promise<Buffer> {
  const body = new URLSearchParams({ url: tiktokUrl, hd: '1' });
  const res = await fetch('https://www.tikwm.com/api/', {
    method: 'POST',
    headers: {
      'User-Agent': BROWSER_UA,
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      Accept: 'application/json',
    },
    body,
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
  });

  if (!res.ok) {
    throw new Error(`TikWM HTTP ${res.status}`);
  }

  const json = (await res.json()) as TikWmResponse;
  if (json.code !== 0 || !json.data) {
    throw new Error(json.msg || 'No se pudo extraer el video de TikTok');
  }

  if (Array.isArray(json.data.images) && json.data.images.length > 0 && !json.data.play) {
    throw new Error('Ese enlace de TikTok es un carrusel de fotos; envía un enlace de video');
  }

  const candidates: string[] = [];
  const hdUrl = resolveTikWmMediaUrl(json.data.hdplay);
  const sdUrl = resolveTikWmMediaUrl(json.data.play);

  if (hdUrl && (!json.data.hd_size || json.data.hd_size <= MAX_SOCIAL_VIDEO_BYTES)) {
    candidates.push(hdUrl);
  }
  if (sdUrl && !candidates.includes(sdUrl)) {
    candidates.push(sdUrl);
  }

  if (candidates.length === 0) {
    throw new Error('No se encontró pista de video sin marca de agua para ese TikTok');
  }

  let lastErr: unknown;
  for (const mediaUrl of candidates) {
    try {
      return await fetchVideoBufferWithLimit(mediaUrl, 'https://www.tikwm.com/');
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('No se pudo descargar el video de TikTok');
}

async function downloadFromTiooTikTok(tiktokUrl: string): Promise<Buffer> {
  const endpoint = `https://backend1.tioo.eu.org/ttdl?url=${encodeURIComponent(tiktokUrl)}`;
  const res = await fetch(endpoint, {
    headers: { 'User-Agent': BROWSER_UA, Accept: 'application/json' },
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Fallback TikTok HTTP ${res.status}`);

  const data = (await res.json()) as { video?: string[] | string };
  const videoUrl = Array.isArray(data.video) ? data.video[0] : data.video;
  if (!videoUrl || typeof videoUrl !== 'string') {
    throw new Error('Fallback de TikTok sin URL de video');
  }
  return fetchVideoBufferWithLimit(videoUrl);
}

async function resolveInstagramShareRedirect(url: string): Promise<string> {
  if (!/\/share\//i.test(url)) return url;
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: { 'User-Agent': BROWSER_UA },
      redirect: 'follow',
      signal: AbortSignal.timeout(10_000),
    });
    return res.url || url;
  } catch {
    return url;
  }
}

async function downloadFromInstagramEmbed(igUrl: string): Promise<Buffer> {
  const shortcode = extractInstagramShortcode(igUrl);
  if (!shortcode) {
    throw new Error('No se detectó el código del Reel/Post de Instagram');
  }

  const embedUrl = `https://www.instagram.com/p/${shortcode}/embed/captioned/`;
  const res = await fetch(embedUrl, {
    headers: {
      'User-Agent': BROWSER_UA,
      Accept: 'text/html,application/xhtml+xml',
      'Accept-Language': 'en-US,en;q=0.9',
    },
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
  });

  if (!res.ok) {
    throw new Error(`Instagram embed HTTP ${res.status}`);
  }

  const html = await res.text();
  const match = html.match(/\\?"video_url\\?"\s*:\s*\\?"(https?:[^"\\]+(?:\\+[^"\\]+)*)\\?"/);
  if (!match?.[1]) {
    throw new Error('Instagram embed sin URL directa');
  }

  const directVideoUrl = unescapeEmbeddedUrl(match[1]);
  return fetchVideoBufferWithLimit(directVideoUrl, 'https://www.instagram.com/');
}

async function downloadFromTiooInstagram(igUrl: string): Promise<Buffer> {
  const endpoint = `https://backend1.tioo.eu.org/igdl?url=${encodeURIComponent(igUrl)}`;
  const res = await fetch(endpoint, {
    headers: { 'User-Agent': BROWSER_UA, Accept: 'application/json' },
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
  });

  if (!res.ok) {
    throw new Error(`Instagram API HTTP ${res.status}`);
  }

  const items = (await res.json()) as Array<{ url?: string }> | { result?: Array<{ url?: string }> };
  const list = Array.isArray(items) ? items : Array.isArray(items?.result) ? items.result : [];
  const firstUrl = list.find((item) => typeof item?.url === 'string' && item.url.startsWith('http'))?.url;

  if (!firstUrl) {
    throw new Error('No se encontró un video público en ese enlace de Instagram');
  }

  return fetchVideoBufferWithLimit(firstUrl);
}

/** Downloads a watermark-free HD MP4 buffer from a public TikTok or Instagram link. */
export async function downloadSocialVideo(
  target: DetectedSocialUrl
): Promise<DownloadedSocialVideo> {
  if (target.platform === 'tiktok') {
    try {
      const buffer = await downloadFromTikWm(target.url);
      return { platform: 'tiktok', buffer, mime: 'video/mp4' };
    } catch (primaryErr) {
      if (
        primaryErr instanceof Error &&
        primaryErr.message.includes('carrusel de fotos')
      ) {
        throw primaryErr;
      }
      const buffer = await downloadFromTiooTikTok(target.url).catch(() => {
        throw primaryErr instanceof Error
          ? primaryErr
          : new Error('No se pudo descargar el video de TikTok (verifica que sea público)');
      });
      return { platform: 'tiktok', buffer, mime: 'video/mp4' };
    }
  }

  const resolvedUrl = await resolveInstagramShareRedirect(target.url);
  try {
    const buffer = await downloadFromInstagramEmbed(resolvedUrl);
    return { platform: 'instagram', buffer, mime: 'video/mp4' };
  } catch {
    const buffer = await downloadFromTiooInstagram(resolvedUrl);
    return { platform: 'instagram', buffer, mime: 'video/mp4' };
  }
}
