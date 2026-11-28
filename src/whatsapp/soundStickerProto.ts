import { normalizeMessageContent, proto } from '@whiskeysockets/baileys';
import protobuf from 'protobufjs';

const { Reader, Writer } = protobuf;

export const AUDIO_STICKER_FIELD = 134;
export const STICKER_PREMIUM_FIELD = 24;
export const STICKER_EMOJIS_FIELD = 25;
export const STICKER_AUDIO_FIELD = 26;

export interface SoundStickerMessage extends proto.Message.IStickerMessage {
  _soundStickerAudio?: proto.Message.IAudioMessage;
  _soundStickerEmoji?: string;
  _soundStickerPremium?: number;
}

export interface AudioStickerMessageWrapper {
  message?: proto.IMessage | null;
}

export type ExtendedMessage = proto.IMessage & {
  audioStickerMessage?: AudioStickerMessageWrapper | null;
};

let patchInstalled = false;

function decodeAudioStickerWrapper(rawBytes: Uint8Array): AudioStickerMessageWrapper | undefined {
  const fpReader = Reader.create(rawBytes);
  while (fpReader.pos < fpReader.len) {
    const tag = fpReader.uint32();
    const fieldNo = tag >>> 3;
    const wireType = tag & 7;
    if (fieldNo === 1 && wireType === 2) {
      const innerMsg = proto.Message.decode(fpReader, fpReader.uint32());
      return { message: innerMsg };
    }
    fpReader.skipType(wireType);
  }
  return undefined;
}

function scanStickerExtraFields(rawBytes: Uint8Array, target: SoundStickerMessage): void {
  const scan = Reader.create(rawBytes);
  while (scan.pos < scan.len) {
    const tag = scan.uint32();
    const fieldNo = tag >>> 3;
    const wireType = tag & 7;
    if (fieldNo === STICKER_PREMIUM_FIELD && wireType === 0) {
      target._soundStickerPremium = scan.int32();
    } else if (fieldNo === STICKER_EMOJIS_FIELD && wireType === 2) {
      target._soundStickerEmoji = scan.string();
    } else if (fieldNo === STICKER_AUDIO_FIELD && wireType === 2) {
      target._soundStickerAudio = proto.Message.AudioMessage.decode(scan, scan.uint32());
    } else {
      scan.skipType(wireType);
    }
  }
}

/**
 * Installs an idempotent encode/decode patch on Baileys WAProto so WhatsApp
 * Sound Stickers (Message field 134 -> StickerMessage + AudioMessage field 26)
 * serialize cleanly on send and deserialize cleanly on receive.
 */
export function installSoundStickerProtoPatch(): void {
  if (patchInstalled) return;
  patchInstalled = true;

  const StickerMessage = proto.Message.StickerMessage;
  const Message = proto.Message;

  const origStickerEncode = StickerMessage.encode.bind(StickerMessage);
  const origStickerDecode = StickerMessage.decode.bind(StickerMessage);
  const origMessageEncode = Message.encode.bind(Message);
  const origMessageDecode = Message.decode.bind(Message);

  StickerMessage.encode = function patchedStickerEncode(
    message: proto.Message.IStickerMessage,
    writer?: protobuf.Writer
  ): protobuf.Writer {
    const w = writer ?? Writer.create();
    origStickerEncode(message, w);

    const soundSticker = message as SoundStickerMessage | null | undefined;
    if (soundSticker?._soundStickerAudio) {
      w.uint32((STICKER_PREMIUM_FIELD << 3) | 0).int32(soundSticker._soundStickerPremium ?? 0);
      if (soundSticker._soundStickerEmoji) {
        w.uint32((STICKER_EMOJIS_FIELD << 3) | 2).string(soundSticker._soundStickerEmoji);
      }
      const audioWriter = w.uint32((STICKER_AUDIO_FIELD << 3) | 2).fork();
      proto.Message.AudioMessage.encode(soundSticker._soundStickerAudio, audioWriter);
      audioWriter.ldelim();
    }
    return w;
  };

  StickerMessage.decode = function patchedStickerDecode(
    input: protobuf.Reader | Uint8Array,
    length?: number
  ): proto.Message.StickerMessage {
    const reader = input instanceof Reader ? input : Reader.create(input);
    const end = length === undefined ? reader.len : reader.pos + length;
    const rawSlice = reader.buf.subarray(reader.pos, end);
    const decoded = origStickerDecode(reader, length);
    scanStickerExtraFields(rawSlice, decoded as SoundStickerMessage);
    return decoded;
  };

  Message.encode = function patchedMessageEncode(
    message: proto.IMessage,
    writer?: protobuf.Writer
  ): protobuf.Writer {
    const w = writer ?? Writer.create();
    const extMsg = message as ExtendedMessage | null | undefined;
    const soundSticker = extMsg?.stickerMessage as SoundStickerMessage | null | undefined;
    const explicitAudioSticker = extMsg?.audioStickerMessage?.message;

    if (soundSticker?._soundStickerAudio) {
      const rest: Record<string, unknown> = { ...message };
      delete rest.stickerMessage;
      origMessageEncode(rest as proto.IMessage, w);

      const fpWriter = w.uint32((AUDIO_STICKER_FIELD << 3) | 2).fork();
      const innerWriter = fpWriter.uint32((1 << 3) | 2).fork();
      const stickerWriter = innerWriter.uint32((26 << 3) | 2).fork();
      StickerMessage.encode(soundSticker, stickerWriter);
      stickerWriter.ldelim();
      innerWriter.ldelim();
      fpWriter.ldelim();
      return w;
    }

    if (explicitAudioSticker) {
      const rest: Record<string, unknown> = { ...message };
      delete rest.audioStickerMessage;
      origMessageEncode(rest as proto.IMessage, w);

      const fpWriter = w.uint32((AUDIO_STICKER_FIELD << 3) | 2).fork();
      const innerWriter = fpWriter.uint32((1 << 3) | 2).fork();
      Message.encode(explicitAudioSticker, innerWriter);
      innerWriter.ldelim();
      fpWriter.ldelim();
      return w;
    }

    return origMessageEncode(message, w);
  };

  Message.decode = function patchedMessageDecode(
    input: protobuf.Reader | Uint8Array,
    length?: number
  ): proto.Message {
    const reader = input instanceof Reader ? input : Reader.create(input);
    const end = length === undefined ? reader.len : reader.pos + length;
    const rawSlice = reader.buf.subarray(reader.pos, end);
    const decoded = origMessageDecode(reader, length);

    const scan = Reader.create(rawSlice);
    while (scan.pos < scan.len) {
      const tag = scan.uint32();
      const fieldNo = tag >>> 3;
      const wireType = tag & 7;
      if (fieldNo === AUDIO_STICKER_FIELD && wireType === 2) {
        const wrapper = decodeAudioStickerWrapper(scan.bytes());
        if (wrapper) {
          (decoded as ExtendedMessage).audioStickerMessage = wrapper;
        }
      } else {
        scan.skipType(wireType);
      }
    }

    return decoded;
  };
}

const ALBUM_ASSOCIATION = proto.MessageAssociation.AssociationType.MEDIA_ALBUM;
const DUAL_UPLOAD_ASSOCIATIONS = new Set<number>([
  proto.MessageAssociation.AssociationType.HD_VIDEO_DUAL_UPLOAD,
  proto.MessageAssociation.AssociationType.HD_IMAGE_DUAL_UPLOAD,
  proto.MessageAssociation.AssociationType.MOTION_PHOTO,
  proto.MessageAssociation.AssociationType.HEVC_VIDEO_DUAL_UPLOAD,
  proto.MessageAssociation.AssociationType.STICKER_ANNOTATION,
  proto.MessageAssociation.AssociationType.EVENT_COVER_IMAGE,
]);

/**
 * Detects secondary WhatsApp message stanzas produced for a single user upload —
 * specifically HD/HEVC video dual uploads (`HD_VIDEO_DUAL_UPLOAD`, `HEVC_VIDEO_DUAL_UPLOAD`),
 * HD photo dual uploads, Live/Motion photo streams, and message caption edits —
 * while still allowing genuine multi-item `MEDIA_ALBUM` items.
 */
export function isAuxiliaryAssociatedMessage(
  content: proto.IMessage | null | undefined
): boolean {
  let current: proto.IMessage | null | undefined = content;
  let sawAssociatedChildWrapper = false;
  let sawMediaAlbumType = false;

  for (let i = 0; i < 8 && current; i++) {
    if (current.editedMessage) {
      return true;
    }

    const assoc = current.messageContextInfo?.messageAssociation;
    if (assoc) {
      const assocType = Number(assoc.associationType ?? 0);
      if (assocType === ALBUM_ASSOCIATION) {
        sawMediaAlbumType = true;
      } else if (DUAL_UPLOAD_ASSOCIATIONS.has(assocType) || Boolean(assoc.parentMessageKey?.id)) {
        return true;
      }
    }

    if (current.associatedChildMessage) {
      sawAssociatedChildWrapper = true;
      current = current.associatedChildMessage.message;
      continue;
    }
    if (current.deviceSentMessage?.message) {
      current = current.deviceSentMessage.message;
      continue;
    }
    if (current.ephemeralMessage?.message) {
      current = current.ephemeralMessage.message;
      continue;
    }
    if (current.viewOnceMessage?.message) {
      current = current.viewOnceMessage.message;
      continue;
    }
    if (current.viewOnceMessageV2?.message) {
      current = current.viewOnceMessageV2.message;
      continue;
    }
    if (current.viewOnceMessageV2Extension?.message) {
      current = current.viewOnceMessageV2Extension.message;
      continue;
    }
    if (current.documentWithCaptionMessage?.message) {
      current = current.documentWithCaptionMessage.message;
      continue;
    }
    break;
  }

  return sawAssociatedChildWrapper && !sawMediaAlbumType;
}

/**
 * Unwraps ephemeral/viewOnce wrappers AND WhatsApp's field-134 audioStickerMessage wrapper.
 */
export function unwrapExtendedMessageContent(
  content: proto.IMessage | null | undefined
): proto.IMessage | undefined {
  let current: proto.IMessage | undefined = content ?? undefined;
  for (let i = 0; i < 6 && current; i++) {
    current = normalizeMessageContent(current);
    const ext = current as ExtendedMessage | undefined;
    if (ext?.audioStickerMessage?.message) {
      current = ext.audioStickerMessage.message;
      continue;
    }
    break;
  }
  return current;
}

/**
 * Extracts embedded audio metadata from a received Sound Sticker if present.
 */
export function extractSoundStickerAudio(
  content: proto.IMessage | null | undefined
): proto.Message.IAudioMessage | undefined {
  const unwrapped = unwrapExtendedMessageContent(content);
  const sticker = unwrapped?.stickerMessage as SoundStickerMessage | null | undefined;
  return sticker?._soundStickerAudio;
}
