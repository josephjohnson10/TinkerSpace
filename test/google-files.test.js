import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createGoogleFiles, GoogleFilesError } from '../src/google-files.js';

const ORIGIN = 'https://generativelanguage.googleapis.com';
const UPLOAD_URL = `${ORIGIN}/upload/v1beta/files?upload_id=private%2Ftoken&upload_protocol=resumable`;
const API_KEY = 'FAKE_TEST_KEY_DO_NOT_LOG';
const metadata = { name: 'files/fixture-1', uri: `${ORIGIN}/v1beta/files/fixture-1`, state: 'ACTIVE' };
const fixtureBytes = Buffer.from('Transport fixture: byte-for-byte upload.');
const fixtureHash = createHash('sha256').update(fixtureBytes).digest('hex');
let directory;
let file;

const json = (value, options) => new Response(JSON.stringify(value), options);
const session = (url = UPLOAD_URL, options = {}) => new Response(null, { ...options, headers: { 'x-goog-upload-url': url, ...options.headers } });
function setup(...responses) {
  const calls = [];
  const client = createGoogleFiles(API_KEY, { fetchImpl: async (url, options) => {
    calls.push({ url, ...options });
    assert.ok(responses.length, 'Unexpected extra request or retry');
    const response = responses.shift();
    return typeof response === 'function' ? response(url, options) : response;
  } });
  return { client, calls };
}

async function rejects(promise, code, status) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof GoogleFilesError);
    assert.equal(error.code, code);
    assert.ok(Number.isInteger(error.status));
    if (status !== undefined) assert.equal(error.status, status);
    const serialized = `${error.message} ${JSON.stringify(error)}`;
    for (const secret of [API_KEY, UPLOAD_URL, directory]) assert.ok(!serialized.includes(secret), 'Error must omit credentials, session URLs and local paths');
    return true;
  });
}

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'hear-game-files-test-'));
  file = join(directory, 'private-local-filename.mp4');
  await writeFile(file, fixtureBytes);
});
after(async () => { if (directory) await rm(directory, { recursive: true, force: true }); });

test('uses the official two-request resumable flow and sends exact bytes', async () => {
  const { client, calls } = setup(session(), json({ file: metadata }));
  const result = await client.upload({ file, config: { mimeType: 'video/mp4', displayName: 'private-local-filename.mp4', expectedSha256: fixtureHash } });
  assert.deepEqual(result, metadata);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, `${ORIGIN}/upload/v1beta/files`);
  assert.equal(calls[0].method, 'POST');
  const startHeaders = new Headers(calls[0].headers);
  assert.equal(startHeaders.get('x-goog-api-key'), API_KEY);
  assert.equal(startHeaders.get('x-goog-upload-protocol'), 'resumable');
  assert.equal(startHeaders.get('x-goog-upload-command'), 'start');
  assert.equal(startHeaders.get('x-goog-upload-header-content-length'), String(fixtureBytes.length));
  assert.equal(startHeaders.get('x-goog-upload-header-content-type'), 'video/mp4');
  assert.deepEqual(JSON.parse(calls[0].body), { file: { display_name: 'football-clip' } });
  assert.equal(calls[1].url, UPLOAD_URL);
  assert.deepEqual(calls[1].body, fixtureBytes);
  const byteHeaders = new Headers(calls[1].headers);
  assert.equal(byteHeaders.get('x-goog-upload-offset'), '0');
  assert.equal(byteHeaders.get('x-goog-upload-command'), 'upload, finalize');
  assert.equal(byteHeaders.get('content-length'), String(fixtureBytes.length));
  assert.equal(byteHeaders.get('x-goog-api-key'), null);
  for (const request of calls) {
    assert.equal(request.redirect, 'error');
    assert.ok(request.signal instanceof AbortSignal);
    assert.ok(!JSON.stringify(request.headers).includes('private-local-filename'));
  }
});

test('changed bytes fail the expected hash check before any network request', async () => {
  const replacement = join(directory, 'replaced-video.mp4');
  await writeFile(replacement, 'Different bytes replaced the inspected file.');
  const { client, calls } = setup();
  await rejects(client.upload({ file: replacement, config: { expectedSha256: fixtureHash } }), 'INPUT_CHANGED', 400);
  assert.equal(calls.length, 0);
});

test('gets metadata and deletes only the explicitly named file', async () => {
  const { client, calls } = setup(json(metadata), new Response(null, { status: 204 }));
  assert.deepEqual(await client.get({ name: metadata.name }), metadata);
  assert.deepEqual(await client.delete({ name: metadata.name }), {});
  assert.deepEqual(calls.map(call => call.method), ['GET', 'DELETE']);
  for (const call of calls) {
    assert.equal(call.url, `${ORIGIN}/v1beta/${metadata.name}`);
    assert.equal(new Headers(call.headers).get('x-goog-api-key'), API_KEY);
    assert.equal(call.redirect, 'error');
  }
});

test('rejects path traversal, URLs, encoded path separators and malformed names before fetching', async () => {
  for (const name of ['../files/private', 'files/a/b', 'files/a?key=x', 'files/%2fetc', `${ORIGIN}/v1beta/files/a`, 'files/', null]) {
    const { client, calls } = setup();
    await rejects(client.get({ name }), 'FILES_NAME', 400);
    await rejects(client.delete({ name }), 'FILES_NAME', 400);
    assert.equal(calls.length, 0);
  }
});

test('rejects an oversized local file before starting an upload', async () => {
  const oversized = join(directory, 'oversized.mp4');
  const handle = await open(oversized, 'w');
  await handle.truncate(30 * 1024 * 1024 + 1);
  await handle.close();
  const { client, calls } = setup();
  await rejects(client.upload({ file: oversized }), 'FILES_TOO_LARGE', 413);
  assert.equal(calls.length, 0);
});

test('rejects empty, missing and unsupported input safely', async () => {
  const empty = join(directory, 'empty.mp4');
  await writeFile(empty, '');
  const { client, calls } = setup();
  await rejects(client.upload({ file: empty }), 'FILES_INPUT', 400);
  await rejects(client.upload({ file: join(directory, 'missing.mp4') }), 'FILES_UNAVAILABLE', 503);
  await rejects(client.upload({ file, config: { mimeType: 'video/webm' } }), 'FILES_INPUT', 400);
  assert.equal(calls.length, 0);
});

test('never sends bytes or credentials to an untrusted upload URL', async () => {
  for (const url of [
    'https://evil.invalid/upload', 'http://generativelanguage.googleapis.com/upload',
    'https://generativelanguage.googleapis.com.evil.invalid/upload',
    'https://name:password@generativelanguage.googleapis.com/upload',
    `${ORIGIN}:444/upload`, `${UPLOAD_URL}#fragment`, '/relative-upload',
  ]) {
    const { client, calls } = setup(session(url));
    await rejects(client.upload({ file }), 'FILES_RESPONSE', 502);
    assert.equal(calls.length, 1);
  }
});

test('rejects session redirects without following them', async () => {
  const { client, calls } = setup(new Response(null, { status: 307, headers: { location: 'https://evil.invalid/' } }));
  await rejects(client.upload({ file }), 'FILES_REDIRECT', 502);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].redirect, 'error');
});

test('also rejects a redirected response from an injected fetch', async () => {
  const response = json(metadata);
  Object.defineProperty(response, 'redirected', { value: true });
  const { client } = setup(response);
  await rejects(client.get({ name: metadata.name }), 'FILES_REDIRECT', 502);
});

test('pre-cancelled operations never perform a request', async () => {
  const { client, calls } = setup();
  const config = { abortSignal: AbortSignal.abort(new Error('PRIVATE_REASON')) };
  await rejects(client.upload({ file, config }), 'FILES_CANCELLED', 408);
  await rejects(client.get({ name: metadata.name, config }), 'FILES_CANCELLED', 408);
  await rejects(client.delete({ name: metadata.name, config }), 'FILES_CANCELLED', 408);
  assert.equal(calls.length, 0);
});

test('cancellation bounds a stalled session request even if injected fetch ignores abort', { timeout: 1000 }, async () => {
  const controller = new AbortController();
  const { client, calls } = setup(() => {
    setImmediate(() => controller.abort());
    return new Promise(() => {});
  });
  await rejects(client.upload({ file, config: { abortSignal: controller.signal } }), 'FILES_CANCELLED', 408);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].signal.aborted, true);
});

test('cancellation during finalization reports an unknown upload outcome', { timeout: 1000 }, async () => {
  const controller = new AbortController();
  const { client, calls } = setup(session(), () => {
    setImmediate(() => controller.abort());
    return new Promise(() => {});
  });
  await assert.rejects(client.upload({ file, config: { abortSignal: controller.signal } }), error => {
    assert.equal(error.code, 'UPLOAD_OUTCOME_UNKNOWN');
    assert.equal(error.status, 408);
    assert.equal(error.uploadOutcomeUnknown, true);
    assert.match(error.message, /may retain.*deletion could not be confirmed/);
    return true;
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].signal.aborted, true);
});

test('cancellation interrupts stalled response-body consumption for get and delete', { timeout: 2000 }, async () => {
  for (const method of ['get', 'delete']) {
    const controller = new AbortController();
    let cancelled = false;
    const stream = new ReadableStream({
      start(output) { output.enqueue(new TextEncoder().encode('{')); },
      cancel() { cancelled = true; },
    });
    const { client } = setup(() => {
      setImmediate(() => controller.abort());
      return new Response(stream);
    });
    await rejects(client[method]({ name: metadata.name, config: { abortSignal: controller.signal } }), 'FILES_CANCELLED', 408);
    assert.equal(cancelled, true);
  }
});

test('an aborted upload response body is reported as unknown, never as cleaned up', { timeout: 1000 }, async () => {
  const controller = new AbortController();
  let cancelled = false;
  const { client } = setup(session(), () => {
    setImmediate(() => controller.abort());
    return new Response(new ReadableStream({
      start(output) { output.enqueue(new TextEncoder().encode('{"file":')); },
      cancel() { cancelled = true; },
    }));
  });
  await rejects(client.upload({ file, config: { abortSignal: controller.signal } }), 'UPLOAD_OUTCOME_UNKNOWN', 408);
  assert.equal(cancelled, true);
});

test('honours caller timeouts while reading a response body', { timeout: 1000 }, async () => {
  const { client } = setup(new Response(new ReadableStream({ start() {} })));
  // Keep a test-only handle alive: AbortSignal.timeout itself is unref'ed.
  const keepAlive = setTimeout(() => {}, 500);
  try {
    await rejects(client.get({ name: metadata.name, config: { abortSignal: AbortSignal.timeout(10) } }), 'FILES_TIMEOUT', 408);
  } finally { clearTimeout(keepAlive); }
});

test('caps actual response bytes even without a Content-Length header', async () => {
  const { client } = setup(new Response('x'.repeat(64 * 1024 + 1)));
  await rejects(client.get({ name: metadata.name }), 'FILES_RESPONSE_TOO_LARGE', 502);
});

test('rejects declared oversized bodies before reading and caps session bodies too', async () => {
  const { client } = setup(new Response(null, { headers: { 'content-length': String(64 * 1024 + 1) } }));
  await rejects(client.get({ name: metadata.name }), 'FILES_RESPONSE_TOO_LARGE', 502);
  const upload = setup(new Response('x'.repeat(64 * 1024 + 1), { headers: { 'x-goog-upload-url': UPLOAD_URL } }));
  await rejects(upload.client.upload({ file }), 'FILES_RESPONSE_TOO_LARGE', 502);
  assert.equal(upload.calls.length, 1);
});

test('preserves HTTP status, discards private error bodies, and makes no retry', async () => {
  for (const status of [401, 403, 429, 500, 503]) {
    const { client, calls } = setup(json({ error: { message: `${API_KEY} ${UPLOAD_URL}` } }, { status }));
    await rejects(client.get({ name: metadata.name }), 'FILES_HTTP', status);
    assert.equal(calls.length, 1);
  }
});

test('lost finalization responses are safe, explicit, and never retried', async () => {
  const { client, calls } = setup(session(), () => { throw new Error(`Network failure: ${API_KEY} ${UPLOAD_URL}`); });
  await rejects(client.upload({ file }), 'UPLOAD_OUTCOME_UNKNOWN', 503);
  assert.equal(calls.length, 2);
});

test('invalid successful upload metadata does not fabricate a file or cleanup result', async () => {
  const { client, calls } = setup(session(), json({ file: { state: 'ACTIVE' } }));
  await rejects(client.upload({ file }), 'UPLOAD_OUTCOME_UNKNOWN', 502);
  assert.equal(calls.length, 2);
});

test('rejects malformed metadata, wrong file identity, and external file URIs', async () => {
  for (const response of [
    new Response('not JSON'), json([]),
    json({ ...metadata, name: 'files/different' }),
    json({ ...metadata, uri: 'https://evil.invalid/file' }),
    json({ ...metadata, state: 'UNKNOWN' }),
  ]) {
    const { client } = setup(response);
    await rejects(client.get({ name: metadata.name }), 'FILES_RESPONSE', 502);
  }
});

test('does not claim deletion for a pending server response', async () => {
  const { client } = setup(json({}, { status: 202 }));
  await rejects(client.delete({ name: metadata.name }), 'FILES_RESPONSE', 502);
});
