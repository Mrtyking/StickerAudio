import assert from 'node:assert/strict';
import test from 'node:test';
import {
  extractInstagramShortcode,
  extractSocialVideoUrl,
  unescapeEmbeddedUrl,
} from '../src/media/socialDownloader.js';

test('extractSocialVideoUrl detects TikTok and Instagram links inside text and strips trailing punctuation', () => {
  assert.deepEqual(
    extractSocialVideoUrl('mira este meme https://vm.tiktok.com/ZMrAbCdEf/).'),
    {
      platform: 'tiktok',
      url: 'https://vm.tiktok.com/ZMrAbCdEf/',
    }
  );

  assert.deepEqual(
    extractSocialVideoUrl('https://www.tiktok.com/@creator/video/7106594312292453675?is_from_webapp=1'),
    {
      platform: 'tiktok',
      url: 'https://www.tiktok.com/@creator/video/7106594312292453675?is_from_webapp=1',
    }
  );

  assert.deepEqual(
    extractSocialVideoUrl('https://www.instagram.com/reel/DKPtUL_S9Nh/?igsh=abc123!'),
    {
      platform: 'instagram',
      url: 'https://www.instagram.com/reel/DKPtUL_S9Nh/?igsh=abc123',
    }
  );

  assert.deepEqual(
    extractSocialVideoUrl('https://www.instagram.com/share/reel/BB123xyz'),
    {
      platform: 'instagram',
      url: 'https://www.instagram.com/share/reel/BB123xyz',
    }
  );

  assert.equal(extractSocialVideoUrl('https://example.com/video.mp4'), undefined);
  assert.equal(extractSocialVideoUrl('https://www.instagram.com/username/'), undefined);
  assert.equal(extractSocialVideoUrl('hola grupo como estan'), undefined);
});

test('extractInstagramShortcode and unescapeEmbeddedUrl parse Instagram embed streams cleanly', () => {
  assert.equal(
    extractInstagramShortcode('https://www.instagram.com/reel/DKPtUL_S9Nh/?igsh=123'),
    'DKPtUL_S9Nh'
  );
  assert.equal(
    extractInstagramShortcode('https://www.instagram.com/p/C9abc_123-Z/'),
    'C9abc_123-Z'
  );

  const rawEscaped = 'https:\\\\/\\\\/scontent.cdninstagram.com\\\\/v\\\\/clip.mp4?efg=1\\u0026oe=2&amp;oh=3';
  assert.equal(
    unescapeEmbeddedUrl(rawEscaped),
    'https://scontent.cdninstagram.com/v/clip.mp4?efg=1&oe=2&oh=3'
  );
});
