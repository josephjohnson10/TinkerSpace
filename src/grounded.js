import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { AppError, POLICY, normalizeAnalysis, observationPrompt, observationSchema } from './analysis.js';
import { createGeminiClient, safeProviderError } from './gemini.js';

const GOALKEEPER_RIGHT_RE = /\b(goalkeeper|keeper|goalie)\b[^.]{0,120}\bcamera-right\b/iu;
const GOALKEEPER_LEFT_RE = /\b(goalkeeper|keeper|goalie)\b[^.]{0,120}\bcamera-left\b/iu;

function summarizePeopleForPrompt(tracks) {
  const people = Array.isArray(tracks.trackedPeople) ? tracks.trackedPeople.slice(0, 12) : [];
  if (!people.length) return 'No persistent tracked players.';
  return people
    .map((p) => {
      const roleNote = p.likelyForegroundSpectator ? ', likely_foreground_occluder' : '';
      return `- ${p.tag}: ${p.startSec.toFixed(2)}s->${p.endSec.toFixed(2)}s, x=${p.startX.toFixed(2)}->${p.endX.toFixed(2)} (${p.screenDirection}, pitch=${p.pitchDirection}, area=${p.meanBoxAreaPct.toFixed(1)}%${roleNote})`;
    })
    .join('\n');
}

function summarizeBallsForPrompt(tracks) {
  const segs = Array.isArray(tracks.ballSegments) ? tracks.ballSegments : [];
  if (!segs.length) return 'No continuous verified ball trajectory (ball small, blurred, or occluded).';
  return segs
    .map((s) => `- ${s.startSec.toFixed(2)}s->${s.endSec.toFixed(2)}s: x=${s.startX.toFixed(2)}->${s.endX.toFixed(2)} (${s.screenDirection}, dx=${s.dxNorm >= 0 ? '+' : ''}${s.dxNorm.toFixed(3)}, conf=${s.meanConf.toFixed(2)})`)
    .join('\n');
}

function summarizePansForPrompt(tracks) {
  const pans = Array.isArray(tracks.cameraPanIntervals) ? tracks.cameraPanIntervals : [];
  if (!pans.length) return 'Camera mostly steady (no strong rapid pan intervals).';
  return pans
    .map((p) => `- ${p.startSec.toFixed(2)}s->${p.endSec.toFixed(2)}s: ${p.direction} (totalPanDx=${p.totalPanDxNorm >= 0 ? '+' : ''}${p.totalPanDxNorm.toFixed(3)})`)
    .join('\n');
}

/** Build the grounded observation prompt combining base safety rules with tracker evidence. */
export function groundedObservationPrompt(tracks) {
  const kfLines = (tracks.keyframes || [])
    .map((kf) => `Keyframe #${kf.index} at ${kf.timeSec.toFixed(2)}s (pan=${kf.panDirection}, tags=[${kf.visiblePersonTags.join(', ')}], ball=${kf.ball ? `x=${kf.ball.xNorm.toFixed(2)},y=${kf.ball.yNorm.toFixed(2)},conf=${kf.ball.conf.toFixed(2)}` : 'none'})`)
    .join('\n');

  return `${observationPrompt(tracks.durationSeconds)}

GROUNDED TRACKING CONTEXT (measured from local pixel coordinates):
Every supplied keyframe image has explicit "< CAMERA-LEFT" and "CAMERA-RIGHT >" banners at the top edge, numbered player tags (P1, P2, ...), green player motion arrows, and a highlighted [BALL] with orange motion trail arrows when detected.
Coordinates: x=0.00 is far camera-left edge; x=1.00 is far camera-right edge. Negative dx is camera-left; positive dx is camera-right.
Measured pitch-green fraction: ${tracks.pitchGreenRatio} (values near 0.00 often indicate non-grass / non-football footage—inspect frames carefully before claiming football!).
Ball detection coverage: ${(Number(tracks.ballDetectionRate || 0) * 100).toFixed(1)}% of sampled frames.
Filtered off-pitch/foreground crowd tracks: ${tracks.excludedOffPitchPeopleCount || 0} (do NOT describe unlabelled crowd spectators as players or defenders!).

Tracked Ball Segments:
${summarizeBallsForPrompt(tracks)}

Camera Pan Intervals:
${summarizePansForPrompt(tracks)}

Tracked People (ordered by field motion/coverage):
${summarizePeopleForPrompt(tracks)}

Supplied Set-of-Mark Keyframes (in chronological order):
${kfLines}

GROUNDING RULES:
- Treat camera-left/camera-right strictly by x-axis banners and measured dx above; NEVER invert directions.
- Only describe a ball as moving during windows where a tracked ball segment shows dx != stationary OR movement is clearly visible across consecutive keyframes; if a penalty/free-kick ball sits on a stationary spot before the kick, say it is stationary until the run-up/kick.
- Tracks marked likely_foreground_occluder are spectators or close foreground obstructions, not players or defenders.
- CRITICAL FOR OBLIQUE / BEHIND-GOAL VIEWS: Players waiting along the edge of the penalty area (or penalty arc) often appear lined up from an oblique perspective; NEVER call waiting field players a "defensive wall" or "wall of defending players" unless they stand shoulder-to-shoulder directly blocking a free kick in front of the ball!
- Never invent a goalkeeper, goalmouth, or goalpost unless directly visible on pitch in the keyframes.
- When ball tracking coverage is low or absent during a window, explicitly say the ball path is unclear and stay conservative.
- Return not_football with events=[] if keyframes show another sport (e.g. basketball) or non-football scene.
- COMMENTARY STYLE (Audio-Descriptive Commentary): Write crisp, vivid, present-tense match description following ball movement, kit colours (only when clear), and body action ("Player in purple drives forward... strikes camera-right as the keeper drops low..."). Never pad with filler, tactical speculation, or unverified outcomes.
- WORD & TIME LIMITS: Keep overview <= 55 words, each event description <= 34 words, 0 to 5 events total, every startSeconds >= previous startSeconds, every endSeconds <= ${tracks.durationSeconds.toFixed(2)}, and every evidenceTime inside [startSeconds, endSeconds].`;
}

function overlappingPeople(tracks, startSec, endSec) {
  const margin = 0.6;
  return (tracks.trackedPeople || []).filter(
    (p) => !p.likelyForegroundSpectator && p.endSec >= startSec - margin && p.startSec <= endSec + margin,
  );
}

/** Audit VLM event text against measured pixel displacements and guard contradicted claims. */
export function auditGroundedAnalysis(analysis, tracks) {
  const cloned = structuredClone(analysis);
  const warnings = new Set(cloned.warnings || []);
  const conflicts = [];

  cloned.events = (cloned.events || []).map((event) => {
    const updated = structuredClone(event);
    const nearbyPeople = overlappingPeople(tracks, updated.startSeconds, updated.endSeconds);
    const movingRight = nearbyPeople.filter((p) => p.dxNorm >= 0.04);
    const movingLeft = nearbyPeople.filter((p) => p.dxNorm <= -0.04);

    const combinedText = `${updated.description} ${updated.goalkeeperDescription || ''}`;
    if (GOALKEEPER_RIGHT_RE.test(combinedText) && movingRight.length === 0 && movingLeft.length > 0) {
      conflicts.push({
        momentId: updated.id,
        reason: 'Text mentioned goalkeeper camera-right while overlapping tracked players moved only camera-left.',
      });
      updated.goalkeeperVisibility = 'uncertain';
      updated.goalkeeperDescription = null;
      updated.uncertainty = [
        ...(updated.uncertainty || []),
        'Goalkeeper horizontal direction conflicted with tracked pixel motion and was marked uncertain.',
      ].slice(0, 4);
      warnings.add('At least one directional claim conflicted with local tracking measurements and was softened to uncertain.');
    } else if (GOALKEEPER_LEFT_RE.test(combinedText) && movingLeft.length === 0 && movingRight.length > 0) {
      conflicts.push({
        momentId: updated.id,
        reason: 'Text mentioned goalkeeper camera-left while overlapping tracked players moved only camera-right.',
      });
      updated.goalkeeperVisibility = 'uncertain';
      updated.goalkeeperDescription = null;
      updated.uncertainty = [
        ...(updated.uncertainty || []),
        'Goalkeeper horizontal direction conflicted with tracked pixel motion and was marked uncertain.',
      ].slice(0, 4);
      warnings.add('At least one directional claim conflicted with local tracking measurements and was softened to uncertain.');
    }
    return updated;
  });

  cloned.warnings = [...warnings].slice(0, 4);
  return {
    analysis: cloned,
    conflicts,
  };
}

/** Clamp minor boundary rounding slips before strict schema/safety validation. */
export function prepareGroundedObservations(raw, durationSeconds) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const maxDur = Number(durationSeconds);
  const copy = structuredClone(raw);
  if (typeof copy.overview === 'string') {
    const words = copy.overview.trim().split(/\s+/u);
    if (words.length > 60) copy.overview = words.slice(0, 60).join(' ');
  }
  if (Array.isArray(copy.warnings)) {
    copy.warnings = copy.warnings.map((w) => String(w ?? '').trim()).filter(Boolean).slice(0, 4);
  }
  if (!Array.isArray(copy.events) || !Number.isFinite(maxDur) || maxDur <= 0) return copy;

  let prevStart = 0;
  copy.events = copy.events
    .slice(0, 6)
    .map((ev) => {
      if (!ev || typeof ev !== 'object') return ev;
      const start = Math.min(Math.max(Number(ev.startSeconds) || 0, prevStart), Math.max(0, maxDur - 0.1));
      const end = Math.min(Math.max(Number(ev.endSeconds) || start + 0.1, start + 0.1), maxDur);
      prevStart = start;
      const evTimes = Array.isArray(ev.evidenceTimes)
        ? ev.evidenceTimes
          .map((t) => Number(t))
          .filter((t) => Number.isFinite(t))
          .map((t) => Number(Math.min(Math.max(t, start), end).toFixed(3)))
          .slice(0, 6)
        : [];
      const desc = typeof ev.description === 'string' ? ev.description.trim().split(/\s+/u).slice(0, 38).join(' ') : ev.description;
      const gkVis = ev.goalkeeperVisibility;
      const gkDesc = gkVis === 'visible' ? ev.goalkeeperDescription : null;
      const uncertainty = Array.isArray(ev.uncertainty)
        ? ev.uncertainty.map((u) => String(u ?? '').trim()).filter(Boolean).slice(0, 4)
        : [];
      return {
        ...ev,
        startSeconds: Number(start.toFixed(3)),
        endSeconds: Number(end.toFixed(3)),
        description: desc,
        evidenceTimes: evTimes.length ? evTimes : [Number(((start + end) / 2).toFixed(3))],
        goalkeeperDescription: gkDesc,
        uncertainty,
      };
    });
  return copy;
}

/** Call Gemini using Set-of-Mark annotated keyframes + tracked coordinate summary. */
export async function analyseGroundedFrames(tracks, keyframesDir, clip, {
  client,
  policy = { ...POLICY, model: 'gemini-3.6-flash', fps: 5, resolution: 'medium' },
  signal: outerSignal,
  onProgress = () => {},
  onDiagnostic = () => {},
  deadlineMs = 120_000,
} = {}) {
  const signal = AbortSignal.any([AbortSignal.timeout(deadlineMs), ...(outerSignal ? [outerSignal] : [])]);
  client ??= createGeminiClient();
  const started = Date.now();

  try {
    signal.throwIfAborted();
    onProgress('Preparing Set-of-Mark keyframes');
    const kfList = tracks.keyframes || [];
    if (!kfList.length) {
      throw new AppError('NO_KEYFRAMES', 'No keyframes were generated from the local tracker.', 500);
    }

    const imageInputs = [];
    for (const kf of kfList) {
      const absImage = join(keyframesDir, kf.file);
      const bytes = await readFile(absImage);
      imageInputs.push({
        type: 'image',
        data: bytes.toString('base64'),
        mime_type: 'image/jpeg',
        resolution: policy.resolution || 'medium',
      });
    }

    signal.throwIfAborted();
    onProgress('Describing grounded keyframes');
    const response = await client.interactions.create({
      model: policy.model,
      store: false,
      input: [
        ...imageInputs,
        { type: 'text', text: groundedObservationPrompt(tracks) },
      ],
      generation_config: { thinking_level: 'medium', max_output_tokens: 4096 },
      response_format: { type: 'text', mime_type: 'application/json', schema: observationSchema },
    }, { signal, retries: { strategy: 'none' }, timeout_ms: deadlineMs });

    signal.throwIfAborted();
    onDiagnostic({ status: response.status, elapsedMs: Date.now() - started, usage: response.usage ?? null });

    if (response.status !== 'completed' || typeof response.output_text !== 'string' || !response.output_text.trim()) {
      throw new AppError('INCOMPLETE_OUTPUT', 'The AI did not return a complete grounded description.', 502);
    }
    if (response.output_text.length > 20000) {
      throw new AppError('INVALID_OUTPUT', 'The AI response exceeded the safe display limit.', 502);
    }

    let observations;
    try {
      observations = JSON.parse(response.output_text);
    } catch {
      throw new AppError('INVALID_OUTPUT', 'The AI returned invalid JSON for grounded moments.', 502);
    }

    const prepared = prepareGroundedObservations(observations, clip.durationSeconds);
    let normalized;
    try {
      normalized = normalizeAnalysis(prepared, clip, { policy });
    } catch (normErr) {
      onDiagnostic({ validationFailure: true, overviewWords: String(observations?.overview || '').split(/\s+/u).length, eventsCount: Array.isArray(observations?.events) ? observations.events.length : -1 });
      throw normErr;
    }
    const audited = auditGroundedAnalysis(normalized, tracks);
    return {
      ...audited.analysis,
      sourceMode: 'grounded_keyframes',
      grounding: {
        device: tracks.device,
        trackingMs: tracks.elapsedMs,
        ballDetectionRate: tracks.ballDetectionRate,
        pitchGreenRatio: tracks.pitchGreenRatio,
        ballSegments: tracks.ballSegments?.length || 0,
        cameraPanIntervals: tracks.cameraPanIntervals?.length || 0,
        keyframeCount: kfList.length,
        auditConflicts: audited.conflicts,
      },
    };
  } catch (error) {
    const status = Number(error?.status ?? error?.statusCode ?? error?.response?.status);
    onDiagnostic({ httpStatus: Number.isInteger(status) && status >= 100 && status <= 599 ? status : null });
    throw safeProviderError(error, signal);
  }
}
