import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeAnalysis, replayAnswer, cacheKey, policyForModel, POLICY } from '../src/analysis.js';

export function observations() {
  return { status: 'limited', overview: 'A player kicks the ball. Its destination is unclear.', warnings: ['The ball is small.'], events: [{
    startSeconds: 1, endSeconds: 3, title: 'A kick', description: 'A player kicks the ball. The destination is unclear.', visualEvidence: 'A foot contacts the ball.', evidenceTimes: [1.5],
    goalkeeperVisibility: 'uncertain', goalkeeperDescription: null, outcome: 'unknown', outcomeEvidence: null, uncertainty: ['The destination is unclear.'],
  }] };
}
const clip = { durationSeconds: 9, sha256: 'test-hash' };
test('valid observations normalize provenance and support recorded questions', () => {
  const raw = observations(); const result = normalizeAnalysis(raw, clip);
  assert.equal(result.clipHash, clip.sha256); assert.equal(result.events[0].id, 'moment-1');
  assert.equal(result.audioAnalysed, false);
  assert.match(replayAnswer('goalkeeper', result, 0), /does not establish/);
  assert.match(replayAnswer('previous', result, 0), /no earlier/);
  assert.equal(replayAnswer('unclear', result, 0), 'The destination is unclear.');
  result.events[0].description = 'changed'; assert.notEqual(result.events[0].description, raw.events[0].description);
});
for (const [name, mutate] of [
  ['out-of-bounds time', r => r.events[0].endSeconds = 10],
  ['reversed interval', r => r.events[0].endSeconds = 0.5],
  ['non-finite time', r => r.events[0].startSeconds = NaN],
  ['unknown field', r => r.injected = true],
  ['blank overview', r => r.overview = '  '],
  ['blank description', r => r.events[0].description = '  '],
  ['blank evidence', r => r.events[0].visualEvidence = '  '],
  ['empty evidence', r => r.events[0].evidenceTimes = []],
  ['evidence outside moment', r => r.events[0].evidenceTimes = [5]],
  ['unsupported goal', r => r.events[0].outcome = 'goal'],
  ['contradictory goalkeeper', r => r.events[0].goalkeeperDescription = 'At the goal'],
  ['missing visible goalkeeper', r => r.events[0].goalkeeperVisibility = 'visible'],
  ['empty usable result', r => { r.status = 'usable'; r.events = []; }],
  ['events on non-football', r => r.status = 'not_football'],
  ['too much speech', r => r.events[0].description = 'word '.repeat(41).trim()],
]) test(`rejects ${name}`, () => { const raw = observations(); mutate(raw); assert.throws(() => normalizeAnalysis(raw, clip), { code: 'INVALID_OUTPUT' }); });
test('honest no-evidence result is valid', () => {
  const raw = observations(); raw.status = 'insufficient_evidence'; raw.events = [];
  assert.equal(normalizeAnalysis(raw, clip).events.length, 0);
});
test('cache distinguishes bytes and analysis policy', () => {
  assert.notEqual(cacheKey('a'), cacheKey('b'));
  assert.notEqual(cacheKey('a'), cacheKey('a', { ...POLICY, fps: 4 }));
  assert.notEqual(cacheKey('a'), cacheKey('a', { ...POLICY, resolution: 'high' }));
});
test('policyForModel accepts bounded fps and resolution options and rejects invalid values', () => {
  const custom = policyForModel('gemini-3.6-flash', { fps: 5, resolution: 'high' });
  assert.equal(custom.model, 'gemini-3.6-flash');
  assert.equal(custom.fps, 5);
  assert.equal(custom.resolution, 'high');
  assert.equal(policyForModel(undefined, { fps: 24 }).fps, 24);
  for (const invalidOptions of [
    { fps: 0 },
    { fps: -2 },
    { fps: 25 },
    { fps: Number.NaN },
    { resolution: 'invalid' },
  ]) {
    assert.throws(() => policyForModel('gemini-3.6-flash', invalidOptions), { code: 'INVALID_POLICY' });
  }
});
