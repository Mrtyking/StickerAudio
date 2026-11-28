import assert from 'node:assert/strict';
import test from 'node:test';
import { encodeWAMessage, generateWAMessageFromContent, proto } from '@whiskeysockets/baileys';
import protobuf from 'protobufjs';
import {
  AUDIO_STICKER_FIELD,
  extractSoundStickerAudio,
  installSoundStickerProtoPatch,
  isAuxiliaryAssociatedMessage,
  STICKER_AUDIO_FIELD,
  STICKER_EMOJIS_FIELD,
  STICKER_PREMIUM_FIELD,
  unwrapExtendedMessageContent,
  type SoundStickerMessage,
} from '../src/whatsapp/soundStickerProto.js';

const { Reader } = protobuf;

function listWireFields(bytes: Uint8Array): Array<{ fieldNo: number; wireType: number; raw?: Uint8Array }> {
  const reader = Reader.create(bytes);
  const fields: Array<{ fieldNo: number; wireType: number; raw?: Uint8Array }> = [];
  while (reader.pos < reader.len) {
    const tag = reader.uint32();
    const fieldNo = tag >>> 3;
    const wireType = tag & 7;
    if (wireType === 2) {
      fields.push({ fieldNo, wireType, raw: reader.bytes() });
    } else {
      reader.skipType(wireType);
      fields.push({ fieldNo, wireType });
    }
  }
  return fields;
}

test('installSoundStickerProtoPatch encodes and decodes Sound Stickers cleanly', () => {
  installSoundStickerProtoPatch();
  // Calling twice must remain idempotent.
  installSoundStickerProtoPatch();

  const sticker: SoundStickerMessage = proto.Message.StickerMessage.create({
    url: 'https://mmg.whatsapp.net/v/t62.15575-24/sticker.enc',
    directPath: '/v/t62.15575-24/sticker.enc',
    mimetype: 'image/webp',
    width: 512,
    height: 512,
    isAnimated: true,
    fileLength: 45000,
    mediaKey: Buffer.alloc(32, 1),
    fileSha256: Buffer.alloc(32, 2),
    fileEncSha256: Buffer.alloc(32, 3),
  });
  sticker._soundStickerPremium = 0;
  sticker._soundStickerEmoji = '🔊';
  sticker._soundStickerAudio = proto.Message.AudioMessage.create({
    url: 'https://mmg.whatsapp.net/v/t62.6214-24/audio.enc',
    directPath: '/v/t62.6214-24/audio.enc',
    mimetype: 'audio/ogg; codecs=opus',
    seconds: 4,
    fileLength: 18000,
    mediaKey: Buffer.alloc(32, 4),
    fileSha256: Buffer.alloc(32, 5),
    fileEncSha256: Buffer.alloc(32, 6),
  });

  const waMsg = generateWAMessageFromContent(
    '120363000000000001@g.us',
    {
      stickerMessage: sticker,
      messageContextInfo: { messageSecret: Buffer.alloc(32, 9) },
    },
    { userJid: '5215512345678@s.whatsapp.net' }
  );

  const wireBytes = proto.Message.encode(waMsg.message!).finish();
  const topFields = listWireFields(wireBytes);

  // Must NOT emit top-level field 26; must emit field 134 and preserve field 35 (messageContextInfo).
  assert.equal(topFields.some((f) => f.fieldNo === 26), false);
  assert.equal(topFields.some((f) => f.fieldNo === 35), true);

  const field134 = topFields.find((f) => f.fieldNo === AUDIO_STICKER_FIELD);
  assert.ok(field134?.raw, 'Expected field 134 audioStickerMessage');

  const fpFields = listWireFields(field134.raw);
  const innerField1 = fpFields.find((f) => f.fieldNo === 1);
  assert.ok(innerField1?.raw, 'Expected FutureProofMessage.message field 1');

  const innerMsgFields = listWireFields(innerField1.raw);
  const stickerField26 = innerMsgFields.find((f) => f.fieldNo === 26);
  assert.ok(stickerField26?.raw, 'Expected inner stickerMessage field 26');

  const stickerFields = listWireFields(stickerField26.raw);
  assert.equal(stickerFields.some((f) => f.fieldNo === STICKER_PREMIUM_FIELD), true);
  assert.equal(stickerFields.some((f) => f.fieldNo === STICKER_EMOJIS_FIELD), true);
  assert.equal(stickerFields.some((f) => f.fieldNo === STICKER_AUDIO_FIELD), true);

  // Round-trip decode
  const decoded = proto.Message.decode(wireBytes);
  const unwrapped = unwrapExtendedMessageContent(decoded);
  assert.ok(unwrapped?.stickerMessage, 'Expected unwrapped stickerMessage');
  assert.equal(unwrapped.stickerMessage.mimetype, 'image/webp');
  assert.equal(unwrapped.stickerMessage.isAnimated, true);

  const audio = extractSoundStickerAudio(decoded);
  assert.ok(audio, 'Expected embedded audioMessage');
  assert.equal(audio.mimetype, 'audio/ogg; codecs=opus');
  assert.equal(audio.seconds, 4);

  // encodeWAMessage smoke check
  const padded = encodeWAMessage(waMsg.message!);
  assert.ok(padded.length > wireBytes.length);
});

test('regular silent stickers still encode on top-level field 26', () => {
  installSoundStickerProtoPatch();

  const wireBytes = proto.Message.encode({
    stickerMessage: {
      mimetype: 'image/webp',
      width: 512,
      height: 512,
      isAnimated: false,
    },
  }).finish();

  const topFields = listWireFields(wireBytes);
  assert.equal(topFields.some((f) => f.fieldNo === 26), true);
  assert.equal(topFields.some((f) => f.fieldNo === AUDIO_STICKER_FIELD), false);
});

test('Sound Sticker preserves senderKeyDistributionMessage and deviceSentMessage wrapping', () => {
  installSoundStickerProtoPatch();

  const sticker: SoundStickerMessage = proto.Message.StickerMessage.create({
    url: 'https://mmg.whatsapp.net/v/t62.15575-24/s.enc',
    directPath: '/v/t62.15575-24/s.enc',
    mimetype: 'image/webp',
    width: 512,
    height: 512,
    isAnimated: true,
    mediaKey: Buffer.alloc(32, 1),
    fileSha256: Buffer.alloc(32, 2),
    fileEncSha256: Buffer.alloc(32, 3),
  });
  sticker._soundStickerPremium = 0;
  sticker._soundStickerAudio = proto.Message.AudioMessage.create({
    url: 'https://mmg.whatsapp.net/v/t62.6214-24/a.enc',
    directPath: '/v/t62.6214-24/a.enc',
    mimetype: 'audio/ogg; codecs=opus',
    seconds: 2,
    mediaKey: Buffer.alloc(32, 4),
    fileSha256: Buffer.alloc(32, 5),
    fileEncSha256: Buffer.alloc(32, 6),
  });

  const groupWire = proto.Message.encode({
    stickerMessage: sticker,
    senderKeyDistributionMessage: {
      groupId: '120363000000000001@g.us',
      axolotlSenderKeyDistributionMessage: Buffer.from([1, 2, 3, 4]),
    },
  }).finish();

  const groupTop = listWireFields(groupWire);
  assert.equal(groupTop.some((f) => f.fieldNo === 2), true, 'Expected SKDM field 2');
  assert.equal(groupTop.some((f) => f.fieldNo === AUDIO_STICKER_FIELD), true, 'Expected field 134');

  const decodedGroup = proto.Message.decode(groupWire);
  assert.equal(decodedGroup.senderKeyDistributionMessage?.groupId, '120363000000000001@g.us');
  assert.equal(extractSoundStickerAudio(decodedGroup)?.seconds, 2);

  const dsmWire = proto.Message.encode({
    deviceSentMessage: {
      destinationJid: '120363000000000001@g.us',
      message: { stickerMessage: sticker },
    },
  }).finish();

  const decodedDsm = proto.Message.decode(dsmWire);
  assert.equal(decodedDsm.deviceSentMessage?.destinationJid, '120363000000000001@g.us');
  assert.equal(extractSoundStickerAudio(decodedDsm.deviceSentMessage?.message)?.mimetype, 'audio/ogg; codecs=opus');
});

test('isAuxiliaryAssociatedMessage filters HD/HEVC dual-upload child videos while allowing SD parent and albums', () => {
  // Normal SD parent video must pass (returns false)
  assert.equal(
    isAuxiliaryAssociatedMessage({
      videoMessage: { mimetype: 'video/mp4', seconds: 10 },
    }),
    false
  );

  // iPhone HD_VIDEO_DUAL_UPLOAD wrapped in associatedChildMessage must be skipped (returns true)
  assert.equal(
    isAuxiliaryAssociatedMessage({
      associatedChildMessage: {
        message: {
          videoMessage: { mimetype: 'video/mp4', seconds: 10 },
        },
      },
      messageContextInfo: {
        messageAssociation: {
          associationType: proto.MessageAssociation.AssociationType.HD_VIDEO_DUAL_UPLOAD,
          parentMessageKey: { id: 'PARENT_MSG_1' },
        },
      },
    }),
    true
  );

  // iPhone HEVC_VIDEO_DUAL_UPLOAD inside ephemeralMessage must be skipped (returns true)
  assert.equal(
    isAuxiliaryAssociatedMessage({
      ephemeralMessage: {
        message: {
          associatedChildMessage: {
            message: {
              videoMessage: { mimetype: 'video/mp4', seconds: 10 },
              messageContextInfo: {
                messageAssociation: {
                  associationType: proto.MessageAssociation.AssociationType.HEVC_VIDEO_DUAL_UPLOAD,
                  parentMessageKey: { id: 'PARENT_MSG_2' },
                },
              },
            },
          },
        },
      },
    }),
    true
  );

  // Genuine multi-video album item (MEDIA_ALBUM) must be allowed (returns false)
  assert.equal(
    isAuxiliaryAssociatedMessage({
      associatedChildMessage: {
        message: {
          videoMessage: { mimetype: 'video/mp4', seconds: 6 },
        },
      },
      messageContextInfo: {
        messageAssociation: {
          associationType: proto.MessageAssociation.AssociationType.MEDIA_ALBUM,
          parentMessageKey: { id: 'ALBUM_PARENT_1' },
        },
      },
    }),
    false
  );

  // Caption edit must be skipped (returns true)
  assert.equal(
    isAuxiliaryAssociatedMessage({
      editedMessage: {
        message: {
          videoMessage: { mimetype: 'video/mp4', caption: 'editado' },
        },
      },
    }),
    true
  );
});
