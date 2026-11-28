import crypto from 'node:crypto';
import {
  generateWAMessageFromContent,
  prepareWAMessageMedia,
  type WAMessage,
  type WASocket,
} from '@whiskeysockets/baileys';
import type { ILogger } from '@whiskeysockets/baileys/lib/Utils/logger.js';
import type { ConvertedStickerMedia } from '../media/converter.js';
import type { ExtendedMessage, SoundStickerMessage } from './soundStickerProto.js';

export interface SendStickerOptions {
  quoted?: WAMessage;
  ephemeralExpiration?: number;
  emoji: string;
  logger?: ILogger;
}

/**
 * Sends either a native WhatsApp Sound Sticker (field 134 audioStickerMessage
 * containing StickerMessage + field 26 AudioMessage) or a standard sticker.
 * Uploads audio and WebP concurrently for minimum latency.
 */
export async function sendConvertedSticker(
  sock: WASocket,
  jid: string,
  media: ConvertedStickerMedia,
  options: SendStickerOptions
): Promise<WAMessage | undefined> {
  if (!media.oggBuffer) {
    return sock.sendMessage(
      jid,
      {
        sticker: media.webpBuffer,
        isAnimated: media.isAnimated,
        width: media.width,
        height: media.height,
      },
      {
        quoted: options.quoted,
        ephemeralExpiration: options.ephemeralExpiration,
      }
    );
  }

  const userJid = sock.user?.id;
  if (!userJid) {
    throw new Error('No hay sesión activa de WhatsApp para enviar el sticker');
  }

  // Upload Ogg/Opus audio and animated WebP sticker to WhatsApp servers in parallel.
  const [audioPrepared, stickerPrepared] = await Promise.all([
    prepareWAMessageMedia(
      {
        audio: media.oggBuffer,
        mimetype: 'audio/ogg; codecs=opus',
        ptt: false,
        seconds: media.audioDurationSeconds ?? 1,
      },
      {
        upload: sock.waUploadToServer,
        logger: options.logger,
        jid,
      }
    ),
    prepareWAMessageMedia(
      {
        sticker: media.webpBuffer,
        isAnimated: media.isAnimated,
        width: media.width,
        height: media.height,
      },
      {
        upload: sock.waUploadToServer,
        logger: options.logger,
        jid,
      }
    ),
  ]);

  const audioMsg = audioPrepared.audioMessage;
  if (!audioMsg) {
    throw new Error('No se pudo subir la pista de audio Ogg/Opus');
  }
  delete audioMsg.ptt;

  const stickerMsg = stickerPrepared.stickerMessage as SoundStickerMessage | null | undefined;
  if (!stickerMsg) {
    throw new Error('No se pudo subir el sticker WebP');
  }

  stickerMsg.stickerSentTs = Date.now();
  stickerMsg.isAnimated = media.isAnimated;
  stickerMsg.width = media.width;
  stickerMsg.height = media.height;
  stickerMsg._soundStickerPremium = 0;
  if (options.emoji) {
    stickerMsg._soundStickerEmoji = options.emoji;
  }
  stickerMsg._soundStickerAudio = audioMsg;

  const messagePayload: ExtendedMessage = {
    stickerMessage: stickerMsg,
    messageContextInfo: {
      messageSecret: crypto.randomBytes(32),
    },
  };

  const fullMsg = generateWAMessageFromContent(jid, messagePayload, {
    userJid,
    quoted: options.quoted,
    ephemeralExpiration: options.ephemeralExpiration,
  });

  if (!fullMsg.message || !fullMsg.key.id) {
    throw new Error('No se pudo construir el mensaje de Sticker con Sonido');
  }

  await sock.relayMessage(jid, fullMsg.message, {
    messageId: fullMsg.key.id,
  });

  return fullMsg;
}
