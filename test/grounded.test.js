import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { groundedObservationPrompt, auditGroundedAnalysis, analyseGroundedFrames, prepareGroundedObservations } from '../src/grounded.js';

function sampleTracks() {
  return {
    durationSeconds: 9.0,
    width: 640,
    height: 480,
    sampledFrames: 45,
    device: 'mps',
    elapsedMs: 4200,
    pitchGreenRatio: 0.85,
    ballDetectionRate: 0.78,
    excludedOffPitchPeopleCount: 2,
    ballSegments: [
      {
        startSec: 4.0,
        endSec: 5.5,
        points: 8,
        startX: 0.48,
        startY: 0.56,
        endX: 0.25,
        endY: 0.45,
        dxNorm: -0.23,
        screenDirection: 'camera-left',
        meanConf: 0.72,
        sources: ['football_sahi'],
      },
    ],
    cameraPanIntervals: [
      { startSec: 1.2, endSec: 2.2, direction: 'panning-camera-right', totalPanDxNorm: 0.85 },
    ],
    trackedPeople: [
      {
        tag: 'P1',
        startSec: 3.5,
        endSec: 5.6,
        startX: 0.55,
        startY: 0.44,
        endX: 0.41,
        endY: 0.47,
        dxNorm: -0.14,
        pitchDxNorm: -0.14,
        screenDirection: 'camera-left',
        pitchDirection: 'camera-left',
        meanX: 0.48,
        meanY: 0.45,
        meanBoxAreaPct: 1.4,
        likelyForegroundSpectator: false,
      },
    ],
    keyframes: [
      {
        index: 1,
        file: 'keyframes/kf-01.jpg',
        timeSec: 4.4,
        panDirection: 'steady',
        visiblePersonTags: ['P1'],
        ball: { xNorm: 0.42, yNorm: 0.51, conf: 0.75, source: 'football_sahi' },
      },
    ],
  };
}

test('groundedObservationPrompt includes banner anchors, tracked directions, and crowd count', () => {
  const prompt = groundedObservationPrompt(sampleTracks());
  assert.match(prompt, /CAMERA-LEFT/);
  assert.match(prompt, /camera-left, dx=-0\.230/);
  assert.match(prompt, /panning-camera-right/);
  assert.match(prompt, /P1: 3\.50s->5\.60s/);
  assert.match(prompt, /Filtered off-pitch\/foreground crowd tracks: 2/);
});

test('auditGroundedAnalysis softens contradicted goalkeeper direction claims', () => {
  const tracks = sampleTracks();
  const analysis = {
    status: 'limited',
    overview: 'A player strikes the ball camera-left.',
    warnings: [],
    events: [
      {
        id: 'moment-1',
        startSeconds: 4.0,
        endSeconds: 5.5,
        title: 'Shot left',
        description: 'The ball moves camera-left while the goalkeeper dives camera-right.',
        visualEvidence: 'Goalkeeper leaves the center.',
        evidenceTimes: [4.6],
        goalkeeperVisibility: 'visible',
        goalkeeperDescription: 'Goalkeeper dives camera-right.',
        outcome: 'unknown',
        outcomeEvidence: null,
        uncertainty: ['Exact touch unclear.'],
      },
    ],
  };

  const audited = auditGroundedAnalysis(analysis, tracks);
  assert.equal(audited.conflicts.length, 1);
  assert.equal(audited.analysis.events[0].goalkeeperVisibility, 'uncertain');
  assert.equal(audited.analysis.events[0].goalkeeperDescription, null);
  assert.match(audited.analysis.events[0].uncertainty.join(' '), /conflicted with tracked pixel motion/i);
  assert.ok(audited.analysis.warnings.some((w) => /directional claim conflicted/i.test(w)));
});

test('analyseGroundedFrames sends inline Set-of-Mark images and normalizes audited response', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'htg-grounded-'));
  try {
    await mkdir(join(dir, 'keyframes'), { recursive: true });
    await writeFile(join(dir, 'keyframes/kf-01.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));

    const calls = [];
    const client = {
      interactions: {
        create: async (params, options) => {
          calls.push({ params, options });
          return {
            status: 'completed',
            output_text: JSON.stringify({
              status: 'usable',
              overview: 'A player shoots camera-left as the goalkeeper moves camera-left.',
              warnings: [],
              events: [
                {
                  startSeconds: 4.0,
                  endSeconds: 5.5,
                  title: 'Kick and dive camera-left',
                  description: 'The ball travels camera-left while the goalkeeper moves camera-left.',
                  visualEvidence: 'Tagged keyframe at 4.4s shows leftward ball trail and P1 moving camera-left.',
                  evidenceTimes: [4.4],
                  goalkeeperVisibility: 'visible',
                  goalkeeperDescription: 'Goalkeeper moves camera-left across the goal.',
                  outcome: 'unknown',
                  outcomeEvidence: null,
                  uncertainty: ['Exact save or deflection point is unclear.'],
                },
              ],
            }),
          };
        },
      },
    };

    const result = await analyseGroundedFrames(sampleTracks(), dir, { durationSeconds: 9, sha256: 'hash123' }, { client });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].params.input[0].type, 'image');
    assert.equal(calls[0].params.input[0].mime_type, 'image/jpeg');
    assert.equal(result.sourceMode, 'grounded_keyframes');
    assert.equal(result.verificationStatus, 'unverified_ai');
    assert.equal(result.events[0].goalkeeperVisibility, 'visible');
    assert.equal(result.grounding.auditConflicts.length, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('prepareGroundedObservations clamps out-of-range times and cleans blank entries', () => {
  const prepared = prepareGroundedObservations({
    status: 'limited',
    overview: 'word '.repeat(70).trim(),
    warnings: [' ', 'Valid warning'],
    events: [
      {
        startSeconds: 1.5,
        endSeconds: 12.4,
        title: 'Late action',
        description: 'word '.repeat(45).trim(),
        visualEvidence: 'Shot right.',
        evidenceTimes: [0.2, 11.5],
        goalkeeperVisibility: 'uncertain',
        goalkeeperDescription: 'Should be cleared',
        outcome: 'unknown',
        outcomeEvidence: null,
        uncertainty: [' ', 'Exact touch unclear.'],
      },
    ],
  }, 9.0);

  assert.equal(prepared.overview.split(/\s+/u).length, 60);
  assert.deepEqual(prepared.warnings, ['Valid warning']);
  assert.equal(prepared.events[0].endSeconds, 9);
  assert.deepEqual(prepared.events[0].evidenceTimes, [1.5, 9]);
  assert.equal(prepared.events[0].goalkeeperDescription, null);
  assert.deepEqual(prepared.events[0].uncertainty, ['Exact touch unclear.']);
  assert.equal(prepared.events[0].description.split(/\s+/u).length, 38);
});
