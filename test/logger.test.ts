import assert from 'node:assert/strict';
import test from 'node:test';
import { formatErrorSummary } from '../src/logger.js';

test('formatErrorSummary condenses Discord, Boom, and multi-line FFmpeg errors into one line', () => {
  const discordErr = Object.assign(new Error('Missing Access\n    at handleErrors (/app/Shared.ts:148:10)'), {
    code: 50001,
    status: 403,
  });
  assert.equal(formatErrorSummary(discordErr), 'Missing Access [code 50001, HTTP 403]');

  const boomErr = Object.assign(new Error('Connection Closed'), {
    output: { statusCode: 428 },
  });
  assert.equal(formatErrorSummary(boomErr), 'Connection Closed [code 428]');

  const ffmpegErr = new Error('Command failed: ffmpeg -i input.mp4\nInvalid data found when processing input\n');
  assert.equal(formatErrorSummary(ffmpegErr), 'Invalid data found when processing input');
});
