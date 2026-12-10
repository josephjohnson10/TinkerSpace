import test from 'node:test';
import assert from 'node:assert/strict';
import {
  listCatalog,
  getClipById,
  toWebVtt,
  validateAuthoredMoments,
  answerClipQuestion,
} from '../src/replay-data.js';

test('catalog exposes all 6 verified samples with valid timelines and attribution', () => {
  const clips = listCatalog();
  assert.equal(clips.length, 6);
  const ids = clips.map((c) => c.id);
  assert.deepEqual(ids, ['clip-001', 'clip-002', 'clip-003', 'clip-004', 'clip-005', 'control-001']);

  for (const summary of clips) {
    assert.equal(summary.verificationStatus, 'verified_human');
    assert.ok(summary.licenseSummary.length > 0);
    assert.ok(summary.attribution.length > 0);
    const full = getClipById(summary.id);
    assert.ok(full);
    assert.ok(full.durationSeconds > 0);
    let prevStart = -1;
    for (const ev of full.events) {
      assert.ok(ev.startSeconds >= 0);
      assert.ok(ev.startSeconds >= prevStart);
      assert.ok(ev.endSeconds > ev.startSeconds);
      assert.ok(ev.endSeconds <= full.durationSeconds);
      assert.ok(ev.description.trim().length > 0);
      prevStart = ev.startSeconds;
    }
  }

  const control = getClipById('control-001');
  assert.equal(control.status, 'not_football');
  assert.equal(control.events.length, 0);
});

test('getClipById returns null for unknown IDs and answers deterministic replay questions', () => {
  assert.equal(getClipById('does-not-exist'), null);
  const clip3 = getClipById('clip-003');
  assert.match(clip3.overview, /approaches from camera-left/i);
  assert.match(clip3.overview, /camera-left side of the goal/i);
  const gk = answerClipQuestion(clip3, 'goalkeeper', 2);
  assert.match(gk, /camera-left/i);
  const prev = answerClipQuestion(clip3, 'previous', 0);
  assert.match(prev, /no earlier/i);
  const unclear = answerClipQuestion(clip3, 'unclear', 2);
  assert.ok(unclear.length > 10);
  const noUncClip = {
    verificationStatus: 'verified_human',
    events: [{ startSeconds: 0, endSeconds: 2, title: 'Setup', description: 'Ready.', goalkeeperVisibility: 'uncertain', goalkeeperDescription: null, uncertainty: [] }],
  };
  assert.match(answerClipQuestion(noUncClip, 'unclear', 0), /human-reviewed moment/i);
});

test('toWebVtt formats valid cues and sanitizes arrow/blank-line hazards', () => {
  const vtt = toWebVtt(
    [
      {
        id: 'm1',
        startSeconds: 0.5,
        endSeconds: 3.125,
        title: 'Penalty setup',
        description: 'Ball sits on spot --> players wait.\n\nKeeper faces ball.',
      },
    ],
    { kind: 'descriptions' }
  );
  assert.ok(vtt.startsWith('WEBVTT\n\n'));
  assert.match(vtt, /00:00:00\.500 --> 00:00:03\.125/);
  assert.ok(!vtt.split('\n\n').slice(1).join('\n\n').includes('\n\n\n'));
  assert.ok(!vtt.includes('spot --> players'));

  const chapters = toWebVtt(
    [{ id: 'm1', startSeconds: 0, endSeconds: 2, title: 'Kickoff', description: 'Ignored' }],
    { kind: 'chapters' }
  );
  assert.match(chapters, /00:00:00\.000 --> 00:00:02\.000\nKickoff/);
  assert.ok(!chapters.includes('Ignored'));
});

test('validateAuthoredMoments accepts valid cues and rejects invalid timestamps or blank fields', () => {
  const valid = validateAuthoredMoments(
    [
      {
        startSeconds: 0.5,
        endSeconds: 2.5,
        title: 'Pass left',
        description: 'Player in blue passes toward camera-left wing.',
        goalkeeperVisibility: 'not_visible',
        goalkeeperDescription: null,
        uncertainty: ['Ball speed makes spin unclear.'],
      },
    ],
    10
  );
  assert.equal(valid.length, 1);
  assert.equal(valid[0].id, 'moment-1');

  assert.throws(
    () =>
      validateAuthoredMoments(
        [{ startSeconds: 4, endSeconds: 12, title: 'Late', description: 'Past clip end' }],
        10
      ),
    { code: 'INVALID_MOMENT' }
  );
  assert.throws(
    () =>
      validateAuthoredMoments(
        [{ startSeconds: 3, endSeconds: 2, title: 'Backwards', description: 'Invalid range' }],
        10
      ),
    { code: 'INVALID_MOMENT' }
  );
  assert.throws(
    () =>
      validateAuthoredMoments(
        [
          {
            startSeconds: 0,
            endSeconds: 2,
            title: 'Keeper check',
            description: 'Keeper stands near post.',
            goalkeeperVisibility: 'visible',
            goalkeeperDescription: '',
          },
        ],
        10
      ),
    { code: 'INVALID_MOMENT' }
  );
  assert.throws(
    () =>
      validateAuthoredMoments(
        [
          {
            startSeconds: 0,
            endSeconds: 2,
            title: 'Bad keeper desc',
            description: 'No keeper.',
            goalkeeperVisibility: 'not_visible',
            goalkeeperDescription: 'Keeper stands at post',
          },
        ],
        10
      ),
    { code: 'INVALID_MOMENT' }
  );
});
