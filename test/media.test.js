import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, mkdtemp, open, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { inspectVideo, MediaError } from '../src/media.js';

const execute = promisify(execFile);
const ffmpeg = process.env.HEAR_GAME_FFMPEG_PATH || (existsSync('/opt/homebrew/bin/ffmpeg') ? '/opt/homebrew/bin/ffmpeg' : 'ffmpeg');
const ffprobe = process.env.HEAR_GAME_FFPROBE_PATH || (existsSync('/opt/homebrew/bin/ffprobe') ? '/opt/homebrew/bin/ffprobe' : 'ffprobe');
const sample = (number) => fileURLToPath(new URL(`../samples/football/clip-${number}.mp4`, import.meta.url));
let directory;

async function generate(name, { duration = 6, size = '96x64', codec = 'libx264', extra = [], format = 'mp4' } = {}) {
  const destination = join(directory, name);
  const codecOptions = codec === 'libx264' ? ['-preset', 'ultrafast', '-pix_fmt', 'yuv420p'] : [];
  await execute(ffmpeg, [
    '-v', 'error', '-nostdin', '-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=10:duration=${duration}`,
    '-c:v', codec, ...codecOptions, ...extra, '-f', format, '-movflags', '+faststart', destination,
  ], { timeout: 15_000, maxBuffer: 128 * 1024 });
  return destination;
}

async function expectCode(promise, ...codes) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof MediaError);
    assert.ok(codes.includes(error.code), `Expected ${codes.join('/')} but got ${error.code}: ${error.message}`);
    assert.ok(error.message.length > 10);
    assert.ok(!error.message.includes(directory), 'Do not expose local file paths');
    return true;
  });
}

async function withTool(name, body, run) {
  const variable = `HEAR_GAME_${name.toUpperCase()}_PATH`;
  const previous = process.env[variable];
  const script = join(directory, `fake-${name}-${Date.now()}-${Math.random().toString(16).slice(2)}.cjs`);
  await writeFile(script, `#!${process.execPath}\n${body}\n`, { mode: 0o700 });
  process.env[variable] = script;
  try {
    await run(script);
  } finally {
    if (previous === undefined) delete process.env[variable];
    else process.env[variable] = previous;
  }
}

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'hear-game-media-test-'));
  await generate('valid.mp4');
  await generate('short.mp4', { duration: 4 });
  await generate('long.mp4', { duration: 31 });
  await generate('portrait.mp4', { size: '80x120' });
  await generate('wide.mp4', { size: '2048x64' });
  await generate('unsupported-codec.mp4', { codec: 'mpeg4' });
  await generate('quicktime.mp4', { format: 'mov' });
  await generate('unsupported-pixels.mp4', { extra: ['-pix_fmt', 'yuv444p'] });
});

after(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
});

test('fully decodes and hashes all bundled samples', async () => {
  for (const [path, expectedAudio, isClip1] of [
    ...['001', '002', '003', '004', '005'].map((number) => [sample(number), true, number === '001']),
    [fileURLToPath(new URL('../samples/control/control-001.mp4', import.meta.url)), false, false],
  ]) {
    const result = await inspectVideo(path);
    const bytes = await readFile(path);
    assert.equal(result.sha256, createHash('sha256').update(bytes).digest('hex'));
    assert.equal(result.bytes, bytes.length);
    assert.equal(result.hasAudio, expectedAudio);
    assert.equal(result.mimeType, 'video/mp4');
    assert.ok(result.durationSeconds >= 5 && result.durationSeconds <= 30.5);
    assert.ok(result.width * result.height <= 1920 * 1080);
    if (isClip1) assert.equal(result.durationSeconds, 30.03);
  }
});

test('accepts silent videos, portrait videos, and filenames with shell punctuation', async () => {
  const silent = await inspectVideo(join(directory, 'valid.mp4'));
  assert.equal(silent.hasAudio, false);
  assert.equal(silent.durationSeconds, 6);
  const portrait = await inspectVideo(join(directory, 'portrait.mp4'));
  assert.equal(portrait.width, 80);
  assert.equal(portrait.height, 120);
  const unusualName = join(directory, 'video; $(not-a-command) `not-a-command`.bin');
  await copyFile(join(directory, 'valid.mp4'), unusualName);
  assert.equal((await inspectVideo(unusualName)).sha256, silent.sha256);
});

test('rejects actual oversized files before invoking local media tools', async () => {
  const path = join(directory, 'oversized.mp4');
  const handle = await open(path, 'w');
  await handle.truncate(30 * 1024 * 1024 + 1);
  await handle.close();
  await withTool('ffprobe', 'process.stderr.write("This executable must not run"); process.exit(1);', async () => {
    await expectCode(inspectVideo(path), 'VIDEO_TOO_LARGE');
    const valid = join(directory, 'valid.mp4');
    await expectCode(inspectVideo(valid, { maxBytes: (await stat(valid)).size - 1 }), 'VIDEO_TOO_LARGE');
  });
});

test('rejects empty, nonmedia, missing, directory and symlink inputs safely', async () => {
  const empty = join(directory, 'empty.mp4');
  const text = join(directory, 'not-a-video.mp4');
  const link = join(directory, 'symlink.mp4');
  await writeFile(empty, '');
  await writeFile(text, 'This file is not a video.');
  await symlink(join(directory, 'valid.mp4'), link);
  for (const path of [empty, text, join(directory, 'missing-private-name.mp4'), directory, link]) {
    await expectCode(inspectVideo(path), 'INVALID_VIDEO');
  }
});

test('enforces both duration boundaries and explicit configured limits', async () => {
  await expectCode(inspectVideo(join(directory, 'short.mp4')), 'INVALID_DURATION');
  await expectCode(inspectVideo(join(directory, 'long.mp4')), 'INVALID_DURATION');
  await expectCode(inspectVideo(join(directory, 'valid.mp4'), { maxDuration: 5.5 }), 'INVALID_DURATION');
  await expectCode(inspectVideo(join(directory, 'valid.mp4'), { minDuration: 7 }), 'INVALID_DURATION');
  await expectCode(inspectVideo(join(directory, 'valid.mp4'), { maxBytes: Infinity }), 'INVALID_CONFIGURATION');
});

test('rejects oversized dimensions, non-H.264 codecs, 4:4:4 video and QuickTime containers', async () => {
  await expectCode(inspectVideo(join(directory, 'wide.mp4')), 'INVALID_DIMENSIONS');
  for (const name of ['unsupported-codec.mp4', 'unsupported-pixels.mp4', 'quicktime.mp4']) {
    await expectCode(inspectVideo(join(directory, name)), 'UNSUPPORTED_VIDEO');
  }
});

test('rejects non-AAC audio even when its video is H.264', async () => {
  const destination = join(directory, 'mp3-audio.mp4');
  await execute(ffmpeg, [
    '-v', 'error', '-nostdin', '-i', join(directory, 'valid.mp4'),
    '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono', '-t', '6',
    '-c:v', 'copy', '-c:a', 'libmp3lame', destination,
  ], { timeout: 15_000, maxBuffer: 128 * 1024 });
  await expectCode(inspectVideo(destination), 'UNSUPPORTED_VIDEO');
});

test('rejects a damaged media tail even when ffprobe accepts its metadata', async () => {
  const bytes = await readFile(join(directory, 'valid.mp4'));
  let found = false;
  for (let offset = 0; offset + 8 <= bytes.length;) {
    const size = bytes.readUInt32BE(offset);
    assert.ok(size >= 8);
    if (bytes.toString('ascii', offset + 4, offset + 8) === 'mdat') {
      bytes.fill(0, offset + Math.floor(size * 0.9), offset + size);
      found = true;
      break;
    }
    offset += size;
  }
  assert.ok(found);
  const damaged = join(directory, 'damaged-tail.mp4');
  await writeFile(damaged, bytes);
  await execute(ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'json', damaged], { timeout: 10_000 });
  await expectCode(inspectVideo(damaged), 'INVALID_VIDEO');
});

test('rejects truncated MP4 files', async () => {
  const bytes = await readFile(join(directory, 'valid.mp4'));
  const truncated = join(directory, 'truncated.mp4');
  await writeFile(truncated, bytes.subarray(0, Math.floor(bytes.length / 2)));
  await expectCode(inspectVideo(truncated), 'INVALID_VIDEO');
});

test('cancellation before checking does not inspect the file', async () => {
  const controller = new AbortController();
  controller.abort(new Error('Private cancellation reason must not leak'));
  await expectCode(inspectVideo(join(directory, 'missing.mp4'), { signal: controller.signal }), 'CANCELLED');
});

test('cancellation terminates an active child before returning', async () => {
  const marker = join(directory, 'child.pid');
  await withTool('ffprobe', `require('node:fs').writeFileSync(${JSON.stringify(marker)}, String(process.pid)); setInterval(() => {}, 1000);`, async () => {
    const controller = new AbortController();
    const pending = expectCode(inspectVideo(join(directory, 'valid.mp4'), { signal: controller.signal }), 'CANCELLED');
    for (let attempts = 0; !existsSync(marker) && attempts < 200; attempts++) await delay(10);
    assert.ok(existsSync(marker), 'The child process must start before cancellation');
    const pid = Number(await readFile(marker, 'utf8'));
    controller.abort();
    await pending;
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  });
});

test('caps subprocess output and never exposes stderr text', async () => {
  await withTool('ffprobe', 'process.stdout.write("x".repeat(256 * 1024)); setInterval(() => {}, 1000);', async () => {
    await expectCode(inspectVideo(join(directory, 'valid.mp4')), 'INVALID_VIDEO');
  });
  await withTool('ffprobe', 'process.stderr.write("SECRET_PROVIDER_KEY and private-filename.mp4"); process.exit(1);', async () => {
    await assert.rejects(inspectVideo(join(directory, 'valid.mp4')), (error) => {
      assert.equal(error.code, 'INVALID_VIDEO');
      assert.doesNotMatch(error.message, /SECRET_PROVIDER_KEY|private-filename/);
      return true;
    });
  });
});

test('returns a safe error when ffprobe is unavailable', async () => {
  const previous = process.env.HEAR_GAME_FFPROBE_PATH;
  process.env.HEAR_GAME_FFPROBE_PATH = join(directory, 'does-not-exist');
  try {
    await expectCode(inspectVideo(join(directory, 'valid.mp4')), 'MEDIA_UNAVAILABLE');
  } finally {
    if (previous === undefined) delete process.env.HEAR_GAME_FFPROBE_PATH;
    else process.env.HEAR_GAME_FFPROBE_PATH = previous;
  }
});

test('times out a stalled probe and terminates the process', { timeout: 15_000 }, async () => {
  const marker = join(directory, 'timeout-child.pid');
  await withTool('ffprobe', `require('node:fs').writeFileSync(${JSON.stringify(marker)}, String(process.pid)); setInterval(() => {}, 1000);`, async () => {
    await expectCode(inspectVideo(join(directory, 'valid.mp4')), 'MEDIA_TIMEOUT');
    const pid = Number(await readFile(marker, 'utf8'));
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  });
});
