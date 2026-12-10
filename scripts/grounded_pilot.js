#!/usr/bin/env node
/** CLI runner for the grounded 3-step pipeline:
 *  1) Local Python tracker (YOLO11 + SAHI + ByteTrack + camera pan cancellation)
 *  2) Local Set-of-Mark keyframe stamping
 *  3) Grounded Gemini description + deterministic direction audit
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { AppError, policyForModel } from '../src/analysis.js';
import { analyseGroundedFrames } from '../src/grounded.js';
import { inspectVideo, MediaError } from '../src/media.js';

function readFlag(args, name, errorCode, errorMessage) {
  const index = args.indexOf(name);
  if (index < 0) return undefined;
  const value = args[index + 1];
  if (!value || value.startsWith('--')) throw new AppError(errorCode, errorMessage);
  return value;
}

function runTracker(videoPath, outDir, { fps = 5, device = 'auto', signal } = {}) {
  const pyBin = existsSync(resolve('.venv/bin/python')) ? resolve('.venv/bin/python') : 'python3';
  const scriptPath = resolve('scripts/track_annotate.py');
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(
      pyBin,
      [scriptPath, videoPath, '--out-dir', outDir, '--fps', String(fps), '--device', device],
      { stdio: ['ignore', 'pipe', 'pipe'], signal },
    );
    const stdout = [];
    const stderr = [];
    child.stdout.on('data', (c) => stdout.push(c));
    child.stderr.on('data', (c) => stderr.push(c));
    child.once('error', (err) => rejectRun(new AppError('TRACKER_UNAVAILABLE', `Failed to launch tracker: ${err.message}`, 500)));
    child.once('close', (code) => {
      if (code !== 0) {
        const msg = Buffer.concat(stderr).toString('utf8').trim().slice(-400);
        rejectRun(new AppError('TRACKER_FAILED', `Local tracker exited with code ${code}: ${msg}`, 500));
        return;
      }
      resolveRun(Buffer.concat(stdout).toString('utf8'));
    });
  });
}

const file = process.argv[2];
if (!file) {
  console.error('Usage: node --env-file-if-exists=.env.local scripts/grounded_pilot.js <clip.mp4> [--consent-google-free] [--model MODEL] [--fps 5] [--device auto|mps|cpu]');
  process.exit(1);
}

const consent = process.argv.includes('--consent-google-free');
const model = readFlag(process.argv, '--model', 'MODEL_NOT_ALLOWED', 'Provide an explicitly reviewed model name after --model.') || 'gemini-3.6-flash';
const rawFps = readFlag(process.argv, '--fps', 'INVALID_POLICY', 'Provide a numeric sampling fps after --fps.');
const fps = rawFps === undefined ? 5 : Number(rawFps);
const device = readFlag(process.argv, '--device', 'INVALID_POLICY', 'Provide auto, mps, or cpu after --device.') || 'auto';
const reuseTracks = process.argv.includes('--reuse-tracks');
const saveDraft = process.argv.includes('--save');

const started = Date.now();
const cancellation = new AbortController();
process.once('SIGINT', () => cancellation.abort());
process.once('SIGTERM', () => cancellation.abort());

const absVideo = resolve(file);
const record = { date: new Date().toISOString(), file: basename(file), diagnostics: [] };

try {
  const clip = await inspectVideo(absVideo, { signal: cancellation.signal });
  record.clip = clip;

  const trackDir = resolve('.local-eval/grounded', clip.sha256.slice(0, 16));
  await mkdir(trackDir, { recursive: true, mode: 0o700 });
  const tracksFile = join(trackDir, 'tracks.json');

  if (!reuseTracks || !existsSync(tracksFile)) {
    console.log('[1/3] Running local tracker & Set-of-Mark annotator...');
    await runTracker(absVideo, trackDir, { fps, device, signal: cancellation.signal });
  } else {
    console.log('[1/3] Reusing existing local tracking artifacts...');
  }

  const tracks = JSON.parse(await readFile(tracksFile, 'utf8'));
  record.tracking = {
    elapsedMs: tracks.elapsedMs,
    device: tracks.device,
    pitchGreenRatio: tracks.pitchGreenRatio,
    ballDetectionRate: tracks.ballDetectionRate,
    ballSegments: tracks.ballSegments,
    cameraPanIntervals: tracks.cameraPanIntervals,
    keyframes: tracks.keyframes?.length || 0,
  };

  if (!consent) {
    console.log(JSON.stringify({ mode: 'track-only', trackDir, tracking: record.tracking }, null, 2));
    console.log('Pass --consent-google-free to send only the Set-of-Mark keyframes + coordinate JSON to Gemini.');
    process.exit(0);
  }

  const resolution = readFlag(process.argv, '--resolution', 'INVALID_POLICY', 'Provide default, low, medium, or high after --resolution.') || 'medium';
  const policy = policyForModel(model, { fps, resolution });
  record.policy = policy;
  console.log(`[2/3] Sending ${tracks.keyframes?.length || 0} annotated Set-of-Mark keyframes to ${policy.model}...`);
  const result = await analyseGroundedFrames(tracks, trackDir, clip, {
    policy,
    signal: cancellation.signal,
    onProgress: (stage) => console.log(`[progress] ${stage}`),
    onDiagnostic: (data) => record.diagnostics.push(data),
  });
  record.result = result;

  const outFile = resolve('.local-eval', `grounded-${clip.sha256.slice(0, 16)}-${Date.now()}.json`);
  await writeFile(outFile, JSON.stringify(record, null, 2), { mode: 0o600 });

  let savedDraftId = null;
  if (saveDraft) {
    const draftsDir = resolve('.local-data/drafts');
    await mkdir(draftsDir, { recursive: true, mode: 0o700 });
    savedDraftId = `draft-${clip.sha256.slice(0, 12)}`;
    const draftJsonPath = join(draftsDir, `${savedDraftId}.json`);
    const draftMp4Path = join(draftsDir, `${savedDraftId}.mp4`);
    await copyFile(absVideo, draftMp4Path);
    const draftPayload = {
      id: savedDraftId,
      title: `${basename(file)} (Auto draft — unverified AI)`,
      durationSeconds: clip.durationSeconds,
      width: clip.width,
      height: clip.height,
      hasAudio: clip.hasAudio,
      clipHash: clip.sha256,
      status: result.status,
      verificationStatus: 'unverified_ai',
      sourceLabel: `Auto-tracked + ${policy.model} Set-of-Mark draft (unverified AI)`,
      licenseSummary: 'Local draft',
      attribution: `Generated locally on ${result.grounding.device} in ${(result.grounding.trackingMs / 1000).toFixed(1)}s + Gemini grounded frames.`,
      overview: result.overview,
      warnings: result.warnings,
      events: result.events,
    };
    await writeFile(draftJsonPath, JSON.stringify(draftPayload, null, 2), { mode: 0o600 });
  }

  console.log(JSON.stringify({ outFile, savedDraftId, totalMs: Date.now() - started, tracking: record.tracking, result }, null, 2));
} catch (error) {
  const safe = error instanceof AppError || error instanceof MediaError;
  const errObj = {
    code: safe ? error.code : 'UNKNOWN',
    message: safe ? error.message : 'Grounded analysis failed; inspect local setup without exposing credentials.',
    diagnostics: record.diagnostics,
  };
  console.error(JSON.stringify(errObj, null, 2));
  process.exitCode = 1;
}
