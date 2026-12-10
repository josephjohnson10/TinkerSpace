import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, existsSync } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { resolve } from 'node:path';

const MAX_PIXELS = 1920 * 1080;
const PROBE_TIMEOUT_MS = 10_000;
const DECODE_TIMEOUT_MS = 30_000;
const MP4_BRANDS = new Set(['isom', 'iso2', 'iso3', 'iso4', 'iso5', 'iso6', 'iso7', 'iso8', 'iso9', 'mp41', 'mp42', 'avc1', 'M4V ', 'MSNV', 'dash']);

export class MediaError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'MediaError';
    this.code = code;
  }
}

function cancelled() {
  return new MediaError('CANCELLED', 'Video checking was cancelled.');
}

function checkCancellation(signal) {
  if (signal?.aborted) throw cancelled();
}

function invalidVideo() {
  return new MediaError('INVALID_VIDEO', 'This video is incomplete or damaged. Choose a playable MP4 clip.');
}

function toolPath(name) {
  const configured = process.env[`HEAR_GAME_${name.toUpperCase()}_PATH`];
  if (configured) return configured;
  const homebrew = `/opt/homebrew/bin/${name}`;
  return existsSync(homebrew) ? homebrew : name;
}

// The child receives the already-open regular file as fd 3. It never interprets
// the uploaded filename, follows a replaced path, or opens a network protocol.
function runMediaTool(name, args, { file, signal, timeoutMs, maxOutputBytes }) {
  checkCancellation(signal);
  return new Promise((resolveResult, reject) => {
    let child;
    try {
      child = spawn(toolPath(name), args, {
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe', file.fd],
      });
    } catch {
      reject(new MediaError('MEDIA_UNAVAILABLE', 'Local video tools are unavailable. Check the FFmpeg installation.'));
      return;
    }

    let failure;
    let outputBytes = 0;
    let stderrBytes = 0;
    const stdout = [];
    const stop = (error) => {
      if (failure) return;
      failure = error;
      child.kill('SIGKILL');
    };
    const onAbort = () => stop(cancelled());
    const timer = setTimeout(() => stop(new MediaError('MEDIA_TIMEOUT', 'Video checking took too long. Try a smaller MP4 clip.')), timeoutMs);
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) onAbort();

    const consume = (chunk, isErrorOutput) => {
      outputBytes += chunk.length;
      if (outputBytes > maxOutputBytes) {
        stop(new MediaError('INVALID_VIDEO', 'The video could not be checked safely. Try another MP4 clip.'));
        return;
      }
      if (isErrorOutput) stderrBytes += chunk.length;
      else stdout.push(chunk);
    };
    child.stdout.on('data', (chunk) => consume(chunk, false));
    child.stderr.on('data', (chunk) => consume(chunk, true));
    child.once('error', () => {
      failure ??= new MediaError('MEDIA_UNAVAILABLE', 'Local video tools are unavailable. Check the FFmpeg installation.');
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      // Wait for close even on cancellation, so callers can safely remove files
      // and release their single-job lock after this promise settles.
      if (failure) reject(failure);
      else if (code !== 0 || stderrBytes > 0) reject(invalidVideo());
      else resolveResult(Buffer.concat(stdout).toString('utf8'));
    });
  });
}

function inputArguments() {
  return [
    '-f', 'mov', '-protocol_whitelist', 'file',
    '-enable_drefs', '0', '-use_absolute_path', '0',
    '-max_streams', '8', '-probesize', '5000000', '-analyzeduration', '5000000',
  ];
}

function readMetadata(output, { minDuration, maxDuration }) {
  let metadata;
  try {
    metadata = JSON.parse(output);
  } catch {
    throw invalidVideo();
  }
  if (!metadata || typeof metadata !== 'object' || !Array.isArray(metadata.streams)) throw invalidVideo();
  const format = metadata.format;
  if (!format?.format_name?.split(',').includes('mp4') || !MP4_BRANDS.has(format.tags?.major_brand)) {
    throw new MediaError('UNSUPPORTED_VIDEO', 'Choose an MP4 file containing H.264 video and optional AAC audio.');
  }

  const videos = metadata.streams.filter((stream) => stream?.codec_type === 'video');
  const audio = metadata.streams.filter((stream) => stream?.codec_type === 'audio');
  if (videos.length !== 1 || audio.length > 1 || videos[0].disposition?.attached_pic === 1
      || videos[0].codec_name !== 'h264' || !['yuv420p', 'yuvj420p'].includes(videos[0].pix_fmt)
      || audio.some((stream) => stream.codec_name !== 'aac')) {
    throw new MediaError('UNSUPPORTED_VIDEO', 'Choose an MP4 with one H.264 video track (8-bit 4:2:0) and optional AAC audio.');
  }

  const { width, height } = videos[0];
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0
      || Math.max(width, height) > 1920 || Math.min(width, height) > 1080 || width * height > MAX_PIXELS) {
    throw new MediaError('INVALID_DIMENSIONS', 'Choose a video up to 1920 × 1080 pixels, or 1080 × 1920 in portrait.');
  }

  const durationSeconds = Number(format.duration);
  const videoDuration = videos[0].duration === undefined ? durationSeconds : Number(videos[0].duration);
  if (!Number.isFinite(durationSeconds) || !Number.isFinite(videoDuration)
      || durationSeconds < minDuration || durationSeconds > maxDuration
      || videoDuration < minDuration || videoDuration > maxDuration
      || audio.some((stream) => stream.duration !== undefined
        && (!Number.isFinite(Number(stream.duration)) || Number(stream.duration) <= 0 || Number(stream.duration) > maxDuration))) {
    throw new MediaError('INVALID_DURATION', `Choose a video between ${minDuration} and ${maxDuration} seconds long.`);
  }
  return { durationSeconds, width, height, hasAudio: audio.length > 0 };
}

function sameFile(before, after) {
  return before.dev === after.dev && before.ino === after.ino && before.size === after.size
    && before.mtimeMs === after.mtimeMs && before.ctimeMs === after.ctimeMs;
}

async function hashFile(file, maxBytes, signal) {
  const hash = createHash('sha256');
  const buffer = Buffer.allocUnsafe(64 * 1024);
  let position = 0;
  for (;;) {
    checkCancellation(signal);
    const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, maxBytes - position + 1), position);
    if (!bytesRead) break;
    position += bytesRead;
    if (position > maxBytes) throw new MediaError('VIDEO_TOO_LARGE', 'This video exceeds the upload size limit. Choose a smaller clip.');
    hash.update(buffer.subarray(0, bytesRead));
  }
  return { sha256: hash.digest('hex'), bytes: position };
}

/** Inspect a completed, private upload. No provider calls or media writes occur. */
export async function inspectVideo(filePath, {
  maxBytes = 30 * 1024 * 1024,
  minDuration = 5,
  maxDuration = 30.5,
  signal,
} = {}) {
  checkCancellation(signal);
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0 || !Number.isFinite(minDuration)
      || !Number.isFinite(maxDuration) || minDuration <= 0 || maxDuration < minDuration) {
    throw new MediaError('INVALID_CONFIGURATION', 'Video checking limits are not configured correctly.');
  }

  let file;
  try {
    const absolutePath = resolve(filePath);
    file = await open(absolutePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const before = await file.stat();
    if (!before.isFile() || before.size === 0) throw invalidVideo();
    if (before.size > maxBytes) {
      throw new MediaError('VIDEO_TOO_LARGE', 'This video exceeds the upload size limit. Choose a smaller clip.');
    }
    const probeOutput = await runMediaTool('ffprobe', [
      '-v', 'error', '-max_alloc', '33554432', '-threads', '1', '-max_pixels', String(MAX_PIXELS),
      ...inputArguments(),
      '-show_entries', 'format=format_name,duration:format_tags=major_brand:stream=codec_type,codec_name,width,height,pix_fmt,duration:stream_disposition=attached_pic',
      '-of', 'json', '/dev/fd/3',
    ], { file, signal, timeoutMs: PROBE_TIMEOUT_MS, maxOutputBytes: 128 * 1024 });
    const metadata = readMetadata(probeOutput, { minDuration, maxDuration });

    // Decode the entire clip. A time/frames cut-off could accept a corrupt tail.
    // The process deadline, allocation cap, pixel cap and two decoder threads
    // bound the work even if the container's declared duration is misleading.
    const decodeOutput = await runMediaTool('ffmpeg', [
      '-v', 'error', '-nostdin', '-nostats', '-xerror', '-max_alloc', '33554432',
      '-threads', '2', '-max_pixels', String(MAX_PIXELS), '-err_detect', 'explode',
      ...inputArguments(), '-i', '/dev/fd/3',
      '-map', '0:v:0', '-map', '0:a?', '-sn', '-dn', '-threads', '2', '-filter_threads', '1',
      '-abort_on', 'empty_output+empty_output_stream', '-progress', 'pipe:1', '-f', 'null', '-',
    ], { file, signal, timeoutMs: DECODE_TIMEOUT_MS, maxOutputBytes: 64 * 1024 });
    const frames = [...decodeOutput.matchAll(/^frame=(\d+)\r?$/gm)].map((match) => Number(match[1]));
    const decodedTimes = [...decodeOutput.matchAll(/^out_time_us=(-?\d+)\r?$/gm)].map((match) => Number(match[1]) / 1_000_000);
    if (!frames.some((count) => count > 0) || !/^progress=end\r?$/m.test(decodeOutput) || decodedTimes.length === 0) throw invalidVideo();
    if (decodedTimes.some((duration) => !Number.isFinite(duration) || duration > maxDuration + 0.1)) {
      throw new MediaError('INVALID_DURATION', `Choose a video between ${minDuration} and ${maxDuration} seconds long.`);
    }

    const digest = await hashFile(file, maxBytes, signal);
    if (!sameFile(before, await file.stat()) || !sameFile(before, await stat(absolutePath)) || digest.bytes !== before.size) {
      throw new MediaError('VIDEO_CHANGED', 'The video changed while being checked. Select it again.');
    }
    checkCancellation(signal);
    return { ...metadata, ...digest, mimeType: 'video/mp4' };
  } catch (error) {
    if (error instanceof MediaError) throw error;
    if (signal?.aborted) throw cancelled();
    throw new MediaError('INVALID_VIDEO', 'The video could not be read. Choose a local, playable MP4 clip.');
  } finally {
    await file?.close();
  }
}
