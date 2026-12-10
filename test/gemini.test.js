import test from 'node:test';
import assert from 'node:assert/strict';
import { policyForModel } from '../src/analysis.js';
import { analyseWithGemini, safeProviderError } from '../src/gemini.js';

const clip = { durationSeconds: 9, sha256: 'mock-byte-hash' };
function setup(response = { status: 'completed', output_text: JSON.stringify({ status: 'insufficient_evidence', overview: 'The view is too unclear to follow the ball.', warnings: [], events: [] }) }) {
  const calls = [];
  const client = {
    files: {
      upload: async params => { calls.push(['upload', params]); return { name: 'files/test', uri: 'https://provider.test/file', state: 'ACTIVE' }; },
      get: async () => ({ name: 'files/test', uri: 'https://provider.test/file', state: 'ACTIVE' }),
      delete: async params => calls.push(['delete', params]),
    },
    interactions: { create: async (params, options) => { calls.push(['analyse', params, options]); return response; } },
  };
  return { calls, client };
}
test('one analysis sends measured prompt and visual-only schema, then deletes upload', async () => {
  const { client, calls } = setup(); const result = await analyseWithGemini('/fixture.mp4', clip, { client });
  assert.equal(result.status, 'insufficient_evidence');
  assert.equal(result.verificationStatus, 'unverified_ai');
  assert.deepEqual(calls.map(c => c[0]), ['upload', 'analyse', 'delete']);
  assert.equal(calls[0][1].config.expectedSha256, clip.sha256);
  assert.equal(result.cleanupStatus, 'deleted');
  const request = calls[1][1];
  assert.equal(request.store, false); assert.equal(request.tools, undefined);
  assert.deepEqual(request.input[0].processing.content_layers, ['frames']);
  assert.equal(request.input[0].processing.fps, 2);
  assert.equal(request.input[0].resolution, undefined);
  assert.equal(request.response_format.mime_type, 'application/json');
  assert.deepEqual(calls[1][2].retries, { strategy: 'none' });
});
test('denser sampling policy forwards custom fps and resolution without changing prompt', async () => {
  const { client, calls } = setup();
  const policy = policyForModel('gemini-3.6-flash', { fps: 5, resolution: 'high' });
  const result = await analyseWithGemini('/fixture.mp4', clip, { client, policy });
  const request = calls[1][1];
  assert.equal(request.model, 'gemini-3.6-flash');
  assert.equal(request.input[0].processing.fps, 5);
  assert.equal(request.input[0].resolution, 'high');
  assert.equal(result.policy.fps, 5);
  assert.equal(result.policy.resolution, 'high');
});
test('quota failure has no inference retry and still deletes upload', async () => {
  const { client, calls } = setup(); let attempts = 0;
  client.interactions.create = async () => { attempts++; throw { status: 429, message: 'secret detail' }; };
  await assert.rejects(analyseWithGemini('/fixture.mp4', clip, { client }), { code: 'QUOTA' });
  assert.equal(attempts, 1); assert.equal(calls.at(-1)[0], 'delete');
});
for (const [name, response] of [
  ['incomplete', { status: 'incomplete', output_text: '{}' }],
  ['empty', { status: 'completed', output_text: '' }],
  ['malformed', { status: 'completed', output_text: 'not JSON' }],
]) test(`${name} response never becomes a successful description`, async () => {
  const { client, calls } = setup(response);
  await assert.rejects(analyseWithGemini('/fixture.mp4', clip, { client }), e => ['INCOMPLETE_OUTPUT', 'INVALID_OUTPUT'].includes(e.code));
  assert.equal(calls.at(-1)[0], 'delete');
});
test('failed file processing stops before inference and cleans up', async () => {
  const { client, calls } = setup();
  client.files.upload = async () => ({ name: 'files/test', state: 'FAILED' });
  await assert.rejects(analyseWithGemini('/fixture.mp4', clip, { client }), { code: 'UPLOAD_FAILED' });
  assert.deepEqual(calls.map(c => c[0]), ['delete']);
});
test('cleanup failure is recorded without exposing private file details to UI', async () => {
  const { client } = setup(); const pending = [];
  client.files.delete = async () => { throw new Error('offline'); };
  const result = await analyseWithGemini('/fixture.mp4', clip, { client, retainFailedCleanup: async name => pending.push(name) });
  assert.deepEqual(pending, ['files/test']); assert.equal(result.status, 'insufficient_evidence');
  assert.equal(result.cleanupStatus, 'pending');
});
test('already-cancelled request does not upload', async () => {
  const { client, calls } = setup();
  await assert.rejects(analyseWithGemini('/fixture.mp4', clip, { client, signal: AbortSignal.abort() }), { code: 'CANCELLED' });
  assert.equal(calls.length, 0);
});
test('safe errors omit provider messages and credentials', () => {
  const error = safeProviderError({ status: 503, message: 'PRIVATE_TOKEN' });
  assert.equal(error.code, 'PROVIDER_UNAVAILABLE'); assert.doesNotMatch(error.message, /PRIVATE_TOKEN/);
});
test('cancellation after upload still deletes the file and never calls inference', async () => {
  const { client, calls } = setup(); const controller = new AbortController();
  client.files.upload = async () => {
    controller.abort();
    return { name: 'files/test', uri: 'https://provider.test/file', state: 'ACTIVE' };
  };
  await assert.rejects(analyseWithGemini('/fixture.mp4', clip, { client, signal: controller.signal }), { code: 'CANCELLED' });
  assert.deepEqual(calls.map(c => c[0]), ['delete']);
});
test('cancellation during inference rejects even if a provider returns a late result', async () => {
  const { client, calls } = setup(); const controller = new AbortController();
  client.interactions.create = async () => {
    controller.abort();
    return { status: 'completed', output_text: JSON.stringify({ status: 'not_football', overview: 'Not a football scene.', warnings: [], events: [] }) };
  };
  await assert.rejects(analyseWithGemini('/fixture.mp4', clip, { client, signal: controller.signal }), { code: 'CANCELLED' });
  assert.equal(calls.at(-1)[0], 'delete');
});
test('cancellation during cleanup cannot publish a late successful result', async () => {
  const { client } = setup(); const controller = new AbortController();
  client.files.delete = async () => { controller.abort(); };
  await assert.rejects(analyseWithGemini('/fixture.mp4', clip, { client, signal: controller.signal }), { code: 'CANCELLED' });
});
test('cleanup journal failure is safely reported without masking analysis', async () => {
  const { client } = setup(); const diagnostics = []; const progress = [];
  client.files.delete = async () => { throw new Error('PRIVATE_DELETE_ERROR'); };
  const result = await analyseWithGemini('/fixture.mp4', clip, { client,
    retainFailedCleanup: async () => { throw new Error('PRIVATE_LOCAL_PATH'); },
    onDiagnostic: value => diagnostics.push(value), onProgress: value => progress.push(value),
  });
  assert.equal(result.cleanupStatus, 'untracked');
  assert.equal(diagnostics.at(-1).cleanup, 'untracked');
  assert.ok(progress.some(value => value.startsWith('Warning:')));
  assert.doesNotMatch(JSON.stringify({ result, diagnostics, progress }), /PRIVATE/);
});
test('diagnostics discard raw provider messages, bodies and invalid status fields', async () => {
  const { client } = setup(); const diagnostics = [];
  client.interactions.create = async () => { throw { status: 'PRIVATE_TOKEN', message: 'PRIVATE_TOKEN', body: 'PRIVATE_TOKEN' }; };
  await assert.rejects(analyseWithGemini('/fixture.mp4', clip, { client, onDiagnostic: data => diagnostics.push(data) }), { code: 'PROVIDER_UNAVAILABLE' });
  assert.deepEqual(diagnostics, [{ httpStatus: null }, { cleanup: 'deleted' }]);
});
test('unknown upload outcome retains provider-retention warning even after cancellation', () => {
  const error = safeProviderError({ uploadOutcomeUnknown: true }, AbortSignal.abort());
  assert.equal(error.code, 'UPLOAD_OUTCOME_UNKNOWN');
  assert.match(error.message, /may retain.*deletion could not be confirmed/);
});
test('changed input and file-operation deadlines receive accurate safe error codes', () => {
  assert.equal(safeProviderError({ code: 'INPUT_CHANGED', status: 400 }).code, 'INPUT_CHANGED');
  assert.equal(safeProviderError({ code: 'FILES_TIMEOUT', status: 408 }).code, 'TIMEOUT');
});
