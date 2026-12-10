import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createReplayServer } from '../src/server.js';

let server;
let baseUrl;

test.before(async () => {
  server = createReplayServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  baseUrl = `http://127.0.0.1:${address.port}`;
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

test('serves accessible HTML UI and static assets', async () => {
  const res = await fetch(`${baseUrl}/`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') || '', /text\/html/);
  assert.match(res.headers.get('content-security-policy') || '', /default-src 'self'/);
  const html = await res.text();
  assert.match(html, /Hear the Game/i);
  assert.doesNotMatch(html, /aria-live="assertive"/);
  assert.doesNotMatch(html, /coach-drawer|author-form|local-video/i);
  assert.match(html, /id="read-btn"/);
  assert.match(html, /id="play-clip-btn"/);

  const jsRes = await fetch(`${baseUrl}/app.js`);
  assert.equal(jsRes.status, 200);
  assert.match(jsRes.headers.get('content-type') || '', /javascript/);
});

test('API lists clips, serves clip metadata, WebVTT tracks, and deterministic replay answers', async () => {
  const listRes = await fetch(`${baseUrl}/api/clips`);
  assert.equal(listRes.status, 200);
  const listData = await listRes.json();
  assert.equal(listData.clips.length, 6);

  const detailRes = await fetch(`${baseUrl}/api/clips/clip-003`);
  assert.equal(detailRes.status, 200);
  const detail = await detailRes.json();
  assert.equal(detail.id, 'clip-003');
  assert.equal(detail.verificationStatus, 'verified_human');
  assert.equal(detail.mediaUrl, '/media/clip-003');

  const vttRes = await fetch(`${baseUrl}/api/clips/clip-003/vtt?kind=descriptions`);
  assert.equal(vttRes.status, 200);
  assert.match(vttRes.headers.get('content-type') || '', /text\/vtt/);
  const vttText = await vttRes.text();
  assert.ok(vttText.startsWith('WEBVTT\n\n'));

  const ansRes = await fetch(`${baseUrl}/api/clips/clip-003/answer`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ kind: 'goalkeeper', momentIndex: 2 }),
  });
  assert.equal(ansRes.status, 200);
  const ansJson = await ansRes.json();
  assert.match(ansJson.answer, /camera-left/i);
});

test('export-vtt validates authored moments and rejects invalid input', async () => {
  const okRes = await fetch(`${baseUrl}/api/export-vtt`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      durationSeconds: 12,
      kind: 'descriptions',
      events: [{ startSeconds: 1, endSeconds: 3.5, title: 'Shot', description: 'Shot toward camera-right.' }],
    }),
  });
  assert.equal(okRes.status, 200);
  assert.match(await okRes.text(), /00:00:01\.000 --> 00:00:03\.500/);

  const badRes = await fetch(`${baseUrl}/api/export-vtt`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      durationSeconds: 5,
      events: [{ startSeconds: 1, endSeconds: 8, title: 'Bad', description: 'Too long.' }],
    }),
  });
  assert.equal(badRes.status, 400);

  const valRes = await fetch(`${baseUrl}/api/validate-moments`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      durationSeconds: 10,
      events: [{ startSeconds: 0.5, endSeconds: 2.5, title: 'Kick', description: 'Kick toward left post.' }],
    }),
  });
  assert.equal(valRes.status, 200);
  const valData = await valRes.json();
  assert.equal(valData.events.length, 1);
  assert.equal(valData.events[0].id, 'moment-1');
});

test('media route supports byte-range seeking and blocks unknown or traversal paths', async () => {
  const fullHead = await fetch(`${baseUrl}/media/clip-003`);
  assert.equal(fullHead.status, 200);
  assert.equal(fullHead.headers.get('accept-ranges'), 'bytes');
  const len = Number(fullHead.headers.get('content-length'));
  assert.ok(len > 100_000);
  await fullHead.body?.cancel();

  const rangeRes = await fetch(`${baseUrl}/media/clip-003`, {
    headers: { range: 'bytes=0-1023' },
  });
  assert.equal(rangeRes.status, 206);
  assert.equal(rangeRes.headers.get('content-range'), `bytes 0-1023/${len}`);
  const bytes = await rangeRes.arrayBuffer();
  assert.equal(bytes.byteLength, 1024);

  const traversalRes = await fetch(`${baseUrl}/media/..%2F..%2Fpackage.json`);
  assert.equal(traversalRes.status, 404);
});

test('rejects untrusted Origin on POST endpoints', async () => {
  const res = await fetch(`${baseUrl}/api/clips/clip-003/answer`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: 'https://evil.example',
    },
    body: JSON.stringify({ kind: 'unclear', momentIndex: 0 }),
  });
  assert.equal(res.status, 403);
});

test('serves validated saved drafts when draftsDir is configured', async () => {
  const draftsDir = await mkdtemp(join(tmpdir(), 'htg-drafts-'));
  const draftId = 'draft-abcdef123456';
  let draftServer;
  try {
    await writeFile(join(draftsDir, `${draftId}.mp4`), Buffer.from('fake-mp4-bytes'));
    await writeFile(
      join(draftsDir, `${draftId}.json`),
      JSON.stringify({
        id: draftId,
        title: 'Sample draft (Auto draft)',
        durationSeconds: 8,
        width: 640,
        height: 480,
        hasAudio: false,
        status: 'limited',
        verificationStatus: 'unverified_ai',
        overview: 'Ball moves camera-left.',
        warnings: ['Ball path is brief.'],
        events: [
          {
            startSeconds: 1,
            endSeconds: 4,
            title: 'Move left',
            description: 'Ball moves camera-left.',
            goalkeeperVisibility: 'uncertain',
            goalkeeperDescription: null,
            uncertainty: ['View is distant.'],
          },
        ],
      })
    );

    draftServer = createReplayServer({ draftsDir });
    await new Promise((resolve) => draftServer.listen(0, '127.0.0.1', resolve));
    const draftBase = `http://127.0.0.1:${draftServer.address().port}`;

    const listRes = await fetch(`${draftBase}/api/clips`);
    const listData = await listRes.json();
    assert.equal(listData.clips.length, 7);
    assert.equal(listData.clips[6].id, draftId);
    assert.equal(listData.clips[6].verificationStatus, 'unverified_ai');

    const detailRes = await fetch(`${draftBase}/api/clips/${draftId}`);
    assert.equal(detailRes.status, 200);
    const detail = await detailRes.json();
    assert.equal(detail.mediaUrl, `/media/${draftId}`);

    const mediaRes = await fetch(`${draftBase}/media/${draftId}`);
    assert.equal(mediaRes.status, 200);
    assert.equal(await mediaRes.text(), 'fake-mp4-bytes');
  } finally {
    if (draftServer) await new Promise((resolve) => draftServer.close(resolve));
    await rm(draftsDir, { recursive: true, force: true });
  }
});
