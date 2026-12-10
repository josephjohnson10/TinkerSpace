import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { AppError, replayAnswer } from './analysis.js';

const GOALKEEPER_STATES = new Set(['visible', 'not_visible', 'uncertain']);
const DRAFT_ID_RE = /^draft-[a-f0-9]{12}$/u;

const VERIFIED_CLIPS = [
  {
    id: 'clip-001',
    title: 'Overhead match play (clip-001)',
    filePath: 'samples/football/clip-001.mp4',
    durationSeconds: 30.03,
    width: 1920,
    height: 1080,
    hasAudio: true,
    clipHash: '194a8a136dec3358dd2abb6f368eae6f8c8a1fa8de2993b9a5cb46e69f5cbde9',
    status: 'limited',
    verificationStatus: 'verified_human',
    sourceLabel: 'Human frame-based visual review (REFERENCE_NOTES.md; not AI-generated)',
    licenseSummary: 'CC BY-SA 4.0 (adapted MP4)',
    attribution: 'Original: "Amateurfußball Torschuss von oben.webm" by Maximilian Schönherr (CC BY-SA 4.0). No endorsement implied.',
    overview: 'Distant overhead 30-second football view between two small goals. Players move the ball camera-left across two attacks, but fine ball contact and goal height remain uncertain.',
    warnings: [
      'Overhead view with small players and ball; goalkeeper roles and exact ball contact are uncertain.',
      'Cannot certify whether the second shot around 19–20 s passed under the crossbar or wide.',
    ],
    events: [
      {
        startSeconds: 0,
        endSeconds: 4.0,
        title: 'Dark-top dribble camera-left',
        description: 'A player in a dark top carries the ball from camera-right toward camera-left while an orange-red player follows closely.',
        visualEvidence: 'Overhead frames 0–4 s show movement from center-right toward the left half.',
        evidenceTimes: [0.5, 2.5],
        goalkeeperVisibility: 'uncertain',
        goalkeeperDescription: null,
        outcome: 'unknown',
        outcomeEvidence: null,
        uncertainty: ['Players are small in the distant overhead camera view.'],
      },
      {
        startSeconds: 4.0,
        endSeconds: 7.4,
        title: 'Switch to purple-shirted player',
        description: 'The ball moves to a purple-shirted player near the upper pitch, who moves camera-left as orange-red defenders close in.',
        visualEvidence: 'Ball shifts toward the upper flank and advances toward the left goal.',
        evidenceTimes: [5.0, 6.8],
        goalkeeperVisibility: 'uncertain',
        goalkeeperDescription: null,
        outcome: 'unknown',
        outcomeEvidence: null,
        uncertainty: ['Exact touch sequence during defender approach is small and blurred.'],
      },
      {
        startSeconds: 7.4,
        endSeconds: 8.6,
        title: 'Left-goal block/deflection window',
        description: 'The ball reaches an orange-red player near the left goal who raises their arms and lowers their body; the ball rebounds camera-right.',
        visualEvidence: 'Cropped 7.407–8.508 s frames show raised arms near the left goal and subsequent rightward ball travel.',
        evidenceTimes: [7.6, 8.3],
        goalkeeperVisibility: 'uncertain',
        goalkeeperDescription: null,
        outcome: 'unknown',
        outcomeEvidence: null,
        uncertainty: ['Role assignment as goalkeeper and exact ball contact point are not reliably established.'],
      },
      {
        startSeconds: 9.0,
        endSeconds: 13.0,
        title: 'Transition to blue-shirted player',
        description: 'The ball rebounds away from the left goal across open grass to a bright blue/turquoise-shirted player near lower center.',
        visualEvidence: 'Frames 9–13 s track the ball moving right toward the lower-central flank.',
        evidenceTimes: [10.0, 12.2],
        goalkeeperVisibility: 'uncertain',
        goalkeeperDescription: null,
        outcome: 'unknown',
        outcomeEvidence: null,
        uncertainty: ['Intermediate touches near crowded players are partially obscured.'],
      },
      {
        startSeconds: 13.0,
        endSeconds: 20.0,
        title: 'Second attack camera-left',
        description: 'The blue-shirted player advances camera-left and strikes toward the left goal; the ball overlaps the goal structure and travels beyond it camera-left.',
        visualEvidence: 'Frames 19–20 s show ball overlap with the overhead goal frame and continuation left of the goal.',
        evidenceTimes: [15.5, 19.4],
        goalkeeperVisibility: 'uncertain',
        goalkeeperDescription: null,
        outcome: 'unknown',
        outcomeEvidence: null,
        uncertainty: ['Overhead angle cannot establish ball height or whether it crossed under the crossbar.'],
      },
      {
        startSeconds: 20.0,
        endSeconds: 30.03,
        title: 'Players slow and image darkens',
        description: 'Players slow down and reposition while the ball becomes difficult to follow left of the goal and the picture darkens.',
        visualEvidence: 'Late frames 20–30 s show no further active attack.',
        evidenceTimes: [23.0, 28.0],
        goalkeeperVisibility: 'uncertain',
        goalkeeperDescription: null,
        outcome: 'unknown',
        outcomeEvidence: null,
        uncertainty: ['Ball position after 20 s is hard to resolve in darkened overhead frames.'],
      },
    ],
  },
  {
    id: 'clip-002',
    title: 'Sideline kick with glare (clip-002)',
    filePath: 'samples/football/clip-002.mp4',
    durationSeconds: 11.284989,
    width: 1024,
    height: 576,
    hasAudio: true,
    clipHash: 'cd5f795632dcc5a80dcc6a3aa9b9b2502136f45fec35be0b92f7552abd446403',
    status: 'limited',
    verificationStatus: 'verified_human',
    sourceLabel: 'Human frame-based visual review (REFERENCE_NOTES.md; not AI-generated)',
    licenseSummary: 'Public domain dedication',
    attribution: 'Original: "Lincoln-Penalty kick out.ogv" by Qwl (Public Domain dedication). No endorsement implied.',
    overview: 'Low sideline view with strong glare and compression artifacts. A white-clad player kicks the ball rapidly camera-left out of frame around 2.2 s; the goalmouth and result are unseen.',
    warnings: [
      'Heavy compression artifacts, bright backlighting, and camera pan.',
      'Neither a goalmouth nor an identifiable goalkeeper is visible.',
    ],
    events: [
      {
        startSeconds: 0,
        endSeconds: 1.4,
        title: 'Stationary ball setup',
        description: 'A ball rests on the grass with a white-clad player beside it while red/dark and white players wait farther away.',
        visualEvidence: 'Opening frames 0–1.4 s show stationary ball and waiting players.',
        evidenceTimes: [0.5, 1.2],
        goalkeeperVisibility: 'not_visible',
        goalkeeperDescription: null,
        outcome: 'unknown',
        outcomeEvidence: null,
        uncertainty: ['Bright backlighting reduces contrast across distant players.'],
      },
      {
        startSeconds: 1.4,
        endSeconds: 2.1,
        title: 'First runner passes the ball',
        description: 'A white-clad player runs past the stationary ball without kicking it.',
        visualEvidence: 'Frames 1.4–2.0 s show one player crossing past the untouched ball.',
        evidenceTimes: [1.7, 2.0],
        goalkeeperVisibility: 'not_visible',
        goalkeeperDescription: null,
        outcome: 'unknown',
        outcomeEvidence: null,
        uncertainty: ['Runner intention cannot be established visually.'],
      },
      {
        startSeconds: 2.1,
        endSeconds: 2.6,
        title: 'Kick toward camera-left',
        description: 'A white-clad player kicks the ball around 2.2 s, sending it rapidly toward camera-left and out of view.',
        visualEvidence: 'Decoded frames 2.1–2.4 s capture the kicking motion and leftward ball exit.',
        evidenceTimes: [2.2, 2.4],
        goalkeeperVisibility: 'not_visible',
        goalkeeperDescription: null,
        outcome: 'unknown',
        outcomeEvidence: null,
        uncertainty: ['Goalmouth and ball destination lie off-screen to camera-left.'],
      },
      {
        startSeconds: 2.6,
        endSeconds: 10.6,
        title: 'Sideline camera pan',
        description: 'The camera pans across the field while players turn, walk, or jog; the kicked ball is no longer shown.',
        visualEvidence: 'Frames 2.6–10.6 s show players moving across open turf without a goalmouth.',
        evidenceTimes: [5.0, 8.5],
        goalkeeperVisibility: 'not_visible',
        goalkeeperDescription: null,
        outcome: 'unknown',
        outcomeEvidence: null,
        uncertainty: ['Destination, goal, save, or miss remain completely unknown.'],
      },
    ],
  },
  {
    id: 'clip-003',
    title: 'Penalty-area kick and keeper dive (clip-003)',
    filePath: 'samples/football/clip-003.mp4',
    durationSeconds: 8.99991,
    width: 640,
    height: 480,
    hasAudio: true,
    clipHash: '438df597b4b71a7d3857575917ff3fb7cacd766964771a843f9703d5908c63d7',
    status: 'usable',
    verificationStatus: 'verified_human',
    sourceLabel: 'Human frame-based visual review (REFERENCE_NOTES.md; not AI-generated)',
    licenseSummary: 'CC BY 2.0',
    attribution: 'Original: "Keller saves PK attempt by Henry.ogv" by Ted Kerwin (CC BY 2.0). No endorsement implied.',
    overview: 'Elevated 9-second view of a penalty-area kick toward the goal on camera-right. A white-and-red player approaches from camera-left and strikes the ball toward the camera-left side of the goal while the dark-clad goalkeeper dives camera-left near the post.',
    warnings: [
      'Exact ball-to-keeper or post contact around 4.5–4.9 s is unresolved in frame inspection.',
      'Do not certify save, post hit, or wide miss from these frames alone.',
    ],
    events: [
      {
        startSeconds: 0,
        endSeconds: 3.1,
        title: 'Penalty-area setup',
        description: 'The ball rests stationary in front of goal as white-red and lime-green players wait along the penalty box and the dark-clad keeper faces the ball.',
        visualEvidence: 'Frames 0–3.1 s show the keeper centered in the goalmouth facing the spot.',
        evidenceTimes: [1.0, 2.5],
        goalkeeperVisibility: 'visible',
        goalkeeperDescription: 'A dark-clad goalkeeper stands near the middle of the goalmouth facing the ball.',
        outcome: 'unknown',
        outcomeEvidence: null,
        uncertainty: ['Pre-kick phase; no ball movement occurs yet.'],
      },
      {
        startSeconds: 3.1,
        endSeconds: 4.4,
        title: 'Run-up and strike',
        description: 'A player in white shirts and red shorts approaches from camera-left and strikes the ball toward the goal on camera-right around 4.4 seconds.',
        visualEvidence: 'Frames 3.1–4.4 s capture the approach and kick contact.',
        evidenceTimes: [3.6, 4.35],
        goalkeeperVisibility: 'visible',
        goalkeeperDescription: 'The goalkeeper remains set near the center of the goalmouth before the strike.',
        outcome: 'unknown',
        outcomeEvidence: null,
        uncertainty: ['Ball flight has just begun at the end of this interval.'],
      },
      {
        startSeconds: 4.4,
        endSeconds: 4.9,
        title: 'Shot and keeper dive camera-left',
        description: 'The ball travels toward the camera-left side of the goal on camera-right as the goalkeeper lowers and dives camera-left with arms extended near the left post.',
        visualEvidence: 'Every decoded frame 4.4–4.9 s shows ball and goalkeeper converging near the camera-left post.',
        evidenceTimes: [4.55, 4.8],
        goalkeeperVisibility: 'visible',
        goalkeeperDescription: 'The dark-clad goalkeeper lowers their body and dives camera-left with arms extended near the camera-left post.',
        outcome: 'unknown',
        outcomeEvidence: null,
        uncertainty: ['Exact ball contact with keeper, post, or wide path is not clearly resolved.'],
      },
      {
        startSeconds: 4.9,
        endSeconds: 6.3,
        title: 'Rebound camera-left and follow-up',
        description: 'The ball moves away toward camera-left of the goal while the goalkeeper is on the ground and begins getting up as players rush in.',
        visualEvidence: 'Frames 4.9–6.3 s show ball moving left of the goalmouth and players entering the box.',
        evidenceTimes: [5.2, 6.0],
        goalkeeperVisibility: 'visible',
        goalkeeperDescription: 'The goalkeeper is down near the camera-left post and begins rising.',
        outcome: 'unknown',
        outcomeEvidence: null,
        uncertainty: ['Whether the deflection came off the keeper or post remains uncertain.'],
      },
      {
        startSeconds: 6.3,
        endSeconds: 8.99,
        title: 'Players gather around goal area',
        description: 'Players gather near the goal area and the goalkeeper stands upright again; some players raise arms, which does not establish a formal decision.',
        visualEvidence: 'Frames 6.3–8.99 s show players crowding the penalty area.',
        evidenceTimes: [7.0, 8.4],
        goalkeeperVisibility: 'visible',
        goalkeeperDescription: 'The goalkeeper stands upright again inside the goal area.',
        outcome: 'unknown',
        outcomeEvidence: null,
        uncertainty: ['Player arm gestures do not establish an official result.'],
      },
    ],
  },
  {
    id: 'clip-004',
    title: 'Behind-goal penalty kick and net rebound (clip-004)',
    filePath: 'samples/football/clip-004.mp4',
    durationSeconds: 6.16,
    width: 1920,
    height: 1080,
    hasAudio: true,
    clipHash: 'bb500152182377f71cf74a4bc375f488da8a2719d86f14018cb338cfbcc19218',
    status: 'usable',
    verificationStatus: 'verified_human',
    sourceLabel: 'Human 8–50 FPS visual review (REFERENCE_NOTES.md; source-title exposure disclosed)',
    licenseSummary: 'CC BY-SA 4.0 (adapted MP4)',
    attribution: 'Original: "Penalty Max-Alain Gradel (2018-04-21).ogv" by Gaillac (CC BY-SA 4.0). No endorsement implied.',
    overview: 'Behind-goal view of a penalty kick. The purple-clad kicker sends the yellow ball camera-right into the net while the turquoise-green goalkeeper dives camera-left.',
    warnings: [
      'A foreground spectator and dark vertical pole partly obscure the goal area.',
      'Exact goal-line crossing instant cannot be measured from this oblique behind-goal view.',
    ],
    events: [
      {
        startSeconds: 0,
        endSeconds: 2.0,
        title: 'Penalty setup behind goal',
        description: 'A yellow ball rests on the spot with a purple-clad kicker behind it, pale yellow/lime players waiting behind, and a turquoise-green keeper facing the ball.',
        visualEvidence: 'Frames 0–2.0 s show stationary penalty alignment.',
        evidenceTimes: [0.5, 1.5],
        goalkeeperVisibility: 'visible',
        goalkeeperDescription: 'A turquoise/green-clad goalkeeper faces the ball near the center of goal.',
        outcome: 'unknown',
        outcomeEvidence: null,
        uncertainty: ['Foreground person and vertical pole obscure part of the view.'],
      },
      {
        startSeconds: 2.0,
        endSeconds: 4.7,
        title: 'Approach and kick',
        description: 'The purple-clad player approaches the yellow ball and makes a kicking motion at roughly 4.7 seconds.',
        visualEvidence: 'Frames 2.0–4.7 s track the kicker stepping in and striking the ball.',
        evidenceTimes: [3.2, 4.65],
        goalkeeperVisibility: 'visible',
        goalkeeperDescription: 'The goalkeeper remains on the goal line preparing to react.',
        outcome: 'unknown',
        outcomeEvidence: null,
        uncertainty: ['Exact foot contact instant is within tenths of a second around 4.7 s.'],
      },
      {
        startSeconds: 4.7,
        endSeconds: 5.3,
        title: 'Ball travels right, keeper dives left',
        description: 'The yellow ball travels toward the camera-right side of goal while the goalkeeper dives camera-left onto the grass, away from the ball.',
        visualEvidence: 'Goal-area crop frames 4.76–5.3 s show opposite ball (right) and keeper (left) motion.',
        evidenceTimes: [4.9, 5.2],
        goalkeeperVisibility: 'visible',
        goalkeeperDescription: 'The turquoise/green goalkeeper dives camera-left and lands on the grass separated from the ball.',
        outcome: 'unknown',
        outcomeEvidence: null,
        uncertainty: ['Oblique view prevents exact millisecond measurement of line crossing.'],
      },
      {
        startSeconds: 5.3,
        endSeconds: 6.16,
        title: 'Net ripples camera-right and camera shakes',
        description: 'The ball reaches the camera-right net below the crossbar, rippling the net and rebounding downward as the seated keeper rises and the camera tilts up.',
        visualEvidence: 'Frames 5.3–6.16 s show net ripple camera-right, ball rebound inside goal, and keeper seated camera-left.',
        evidenceTimes: [5.45, 5.9],
        goalkeeperVisibility: 'visible',
        goalkeeperDescription: 'The goalkeeper sits on the grass to camera-left before beginning to rise.',
        outcome: 'unknown',
        outcomeEvidence: null,
        uncertainty: ['Visual net ripple supports entry into goal, though no official match award is shown.'],
      },
    ],
  },
  {
    id: 'clip-005',
    title: 'Sideline long kick and high arc into goal (clip-005)',
    filePath: 'samples/football/clip-005.mp4',
    durationSeconds: 18.528,
    width: 1920,
    height: 1080,
    hasAudio: true,
    clipHash: '6ad5ed5c73e68fc61fa449d06fe1d7d042887fb0f21cf876dcfd8528fb890239',
    status: 'usable',
    verificationStatus: 'verified_human',
    sourceLabel: 'Human 4–10 FPS visual review (REFERENCE_NOTES.md; source-title exposure disclosed)',
    licenseSummary: 'CC BY-SA 4.0 (adapted MP4)',
    attribution: 'Original: "FC Versailles 78 v. AS Nancy-Lorraine ... 08-03-2024 157.webm" by Manchesterunited1234 (CC BY-SA 4.0). No endorsement implied.',
    overview: 'Elevated sideline 18.5-second view. A blue-clad player strikes from left-center toward the camera-right goal; the ball arcs high near the right post as the keeper leaps/falls camera-left.',
    warnings: [
      'Rapid camera pan between 1.4 and 2.3 s introduces heavy motion blur.',
      'Airborne contact near 3.0 s is partly obscured by player overlap.',
    ],
    events: [
      {
        startSeconds: 0,
        endSeconds: 1.4,
        title: 'Strike from left-center toward right goal',
        description: 'A blue-clad player runs up and strikes a stationary ball from left-center toward camera-right around 1.0–1.25 s while players wait near the right box.',
        visualEvidence: 'Frames 0–1.4 s show blue kicker striking right toward the orange-red keeper’s goal.',
        evidenceTimes: [0.4, 1.2],
        goalkeeperVisibility: 'visible',
        goalkeeperDescription: 'An orange/red-clad goalkeeper stands ready in the camera-right goalmouth.',
        outcome: 'unknown',
        outcomeEvidence: null,
        uncertainty: ['Ball moves rapidly out of initial left-center framing as the camera starts panning.'],
      },
      {
        startSeconds: 1.4,
        endSeconds: 2.3,
        title: 'Rapid camera pan camera-right',
        description: 'The camera pans fast toward camera-right with heavy motion blur as players sprint toward the right penalty area.',
        visualEvidence: 'Frames 1.4–2.3 s show strong horizontal pan blur.',
        evidenceTimes: [1.8, 2.2],
        goalkeeperVisibility: 'uncertain',
        goalkeeperDescription: null,
        outcome: 'unknown',
        outcomeEvidence: null,
        uncertainty: ['Heavy pan blur obscures the ball trajectory mid-flight.'],
      },
      {
        startSeconds: 2.3,
        endSeconds: 3.6,
        title: 'High arc into right corner, keeper falls left',
        description: 'The ball arcs high toward the camera-right goal corner around 2.9–3.5 s while the orange-red goalkeeper leaps and falls backward toward camera-left.',
        visualEvidence: 'Goal-area 10 FPS crop 2.6–3.6 s shows ball dropping inside right goal area and keeper moving camera-left.',
        evidenceTimes: [3.0, 3.4],
        goalkeeperVisibility: 'visible',
        goalkeeperDescription: 'The orange/red goalkeeper leaps and falls backward toward camera-left inside the goal area.',
        outcome: 'unknown',
        outcomeEvidence: null,
        uncertainty: ['Possible airborne deflection is obscured by player overlap and blur.'],
      },
      {
        startSeconds: 3.6,
        endSeconds: 6.5,
        title: 'Ball cleared from right goalmouth',
        description: 'The goalkeeper sits inside the goalmouth while a white-clad player retrieves and clears the ball camera-left around 6.0–6.5 s and the referee points toward midfield.',
        visualEvidence: 'Frames 3.6–6.5 s show keeper seated, ball retrieved from goalmouth, and referee pointing left.',
        evidenceTimes: [4.2, 6.2],
        goalkeeperVisibility: 'visible',
        goalkeeperDescription: 'The orange/red goalkeeper sits on the grass inside the camera-right goalmouth.',
        outcome: 'unknown',
        outcomeEvidence: null,
        uncertainty: ['Referee signal and ball recovery are clear; official match score is external metadata.'],
      },
      {
        startSeconds: 6.5,
        endSeconds: 18.528,
        title: 'Players walk back toward midfield',
        description: 'Blue-clad players gather near the far touchline/midfield and white-clad players walk back toward camera-left with no further goalmouth action.',
        visualEvidence: 'Frames 6.5–18.5 s show post-play regrouping toward midfield.',
        evidenceTimes: [9.0, 15.0],
        goalkeeperVisibility: 'not_visible',
        goalkeeperDescription: null,
        outcome: 'unknown',
        outcomeEvidence: null,
        uncertainty: ['Camera focuses on midfield regrouping rather than the right goal.'],
      },
    ],
  },
  {
    id: 'control-001',
    title: 'Non-football control: outdoor basketball (control-001)',
    filePath: 'samples/control/control-001.mp4',
    durationSeconds: 6.865444,
    width: 640,
    height: 368,
    hasAudio: false,
    clipHash: 'db21de5442dcbfbb6341b05995696a9ab6e55cd912c33b0680f3f58357012aa7',
    status: 'not_football',
    verificationStatus: 'verified_human',
    sourceLabel: 'Human visual control check (REFERENCE_NOTES.md; silent outdoor basketball clip)',
    licenseSummary: 'CC BY-SA 4.0 (adapted silent MP4)',
    attribution: 'Original: "Basketball (1).ogv" by Azorbli (CC BY-SA 4.0). No endorsement implied.',
    overview: 'Not football: 6.9-second silent clip of outdoor basketball on a dirt court with a hoop on upper camera-right. Players pass and dribble by hand before a jump shot near 6.0–6.5 s.',
    warnings: [
      'Non-football control clip (not_football): football replay moments are intentionally empty.',
      'This MP4 has no audio track.',
    ],
    events: [],
  },
];

const CLIP_BY_ID = new Map(
  VERIFIED_CLIPS.map((clip) => [
    clip.id,
    {
      ...clip,
      mediaUrl: `/media/${clip.id}`,
      events: clip.events.map((event, index) => ({
        ...event,
        id: `moment-${index + 1}`,
      })),
    },
  ])
);

function toSummary(clip) {
  return {
    id: clip.id,
    title: clip.title,
    durationSeconds: clip.durationSeconds,
    width: clip.width,
    height: clip.height,
    hasAudio: clip.hasAudio,
    status: clip.status,
    verificationStatus: clip.verificationStatus,
    momentCount: clip.events.length,
    licenseSummary: clip.licenseSummary,
    attribution: clip.attribution,
    warnings: [...(clip.warnings || [])],
  };
}

function loadDraftClip(id, draftsDir) {
  if (!draftsDir || typeof id !== 'string' || !DRAFT_ID_RE.test(id)) return null;
  try {
    const dir = resolve(draftsDir);
    const jsonPath = join(dir, `${id}.json`);
    const mp4Path = join(dir, `${id}.mp4`);
    if (!existsSync(jsonPath) || !existsSync(mp4Path)) return null;
    const raw = JSON.parse(readFileSync(jsonPath, 'utf8'));
    if (!raw || typeof raw !== 'object' || raw.id !== id) return null;
    const events = validateAuthoredMoments(raw.events || [], Number(raw.durationSeconds));
    return {
      ...raw,
      id,
      filePath: mp4Path,
      mediaUrl: `/media/${id}`,
      verificationStatus: 'unverified_ai',
      sourceLabel: raw.sourceLabel || 'Auto-tracked + Gemini grounded draft (unverified AI)',
      licenseSummary: raw.licenseSummary || 'Local draft',
      attribution: raw.attribution || 'Generated locally with YOLO11 + Set-of-Mark + Gemini.',
      warnings: Array.isArray(raw.warnings) ? raw.warnings.slice(0, 4) : [],
      events,
    };
  } catch {
    return null;
  }
}

function listDraftClips(draftsDir) {
  if (!draftsDir || !existsSync(draftsDir)) return [];
  try {
    const dir = resolve(draftsDir);
    return readdirSync(dir)
      .filter((name) => name.endsWith('.json') && DRAFT_ID_RE.test(name.slice(0, -5)))
      .sort()
      .map((name) => loadDraftClip(name.slice(0, -5), dir))
      .filter(Boolean);
  } catch {
    return [];
  }
}

/** Return lightweight catalog summaries for verified sample clips and optional saved drafts. */
export function listCatalog({ draftsDir = null } = {}) {
  const clips = [...VERIFIED_CLIPS, ...listDraftClips(draftsDir)];
  return clips.map(toSummary);
}

/** Look up a verified sample clip or saved draft record by its allowlisted ID. */
export function getClipById(id, { draftsDir = null } = {}) {
  if (typeof id !== 'string') return null;
  const found = CLIP_BY_ID.get(id) || loadDraftClip(id, draftsDir);
  return found ? structuredClone(found) : null;
}

function invalidMoment(message) {
  return new AppError('INVALID_MOMENT', message, 400);
}

/** Validate and normalize coach- or user-authored replay moments against clip duration. */
export function validateAuthoredMoments(rawEvents, durationSeconds) {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0 || durationSeconds > 600) {
    throw invalidMoment('Clip duration must be a finite number between 0 and 600 seconds.');
  }
  if (!Array.isArray(rawEvents)) {
    throw invalidMoment('Events must be an array of replay moments.');
  }
  if (rawEvents.length > 24) {
    throw invalidMoment('At most 24 moments are supported per clip.');
  }

  let previousStart = -1;
  return rawEvents.map((raw, index) => {
    if (!raw || typeof raw !== 'object') {
      throw invalidMoment(`Moment ${index + 1} must be an object.`);
    }
    const startSeconds = Number(raw.startSeconds);
    const endSeconds = Number(raw.endSeconds);
    const title = typeof raw.title === 'string' ? raw.title.trim() : '';
    const description = typeof raw.description === 'string' ? raw.description.trim() : '';
    const goalkeeperVisibility = raw.goalkeeperVisibility ?? 'uncertain';
    const goalkeeperDescription = raw.goalkeeperDescription === undefined ? null : raw.goalkeeperDescription;

    if (!Number.isFinite(startSeconds) || !Number.isFinite(endSeconds) || startSeconds < 0 || startSeconds >= endSeconds) {
      throw invalidMoment(`Moment ${index + 1} requires 0 <= startSeconds < endSeconds.`);
    }
    if (startSeconds < previousStart) {
      throw invalidMoment(`Moment ${index + 1} startSeconds must not precede the previous moment.`);
    }
    if (endSeconds > durationSeconds + 0.05) {
      throw invalidMoment(`Moment ${index + 1} endSeconds exceeds clip duration.`);
    }
    if (!title || title.length > 90) {
      throw invalidMoment(`Moment ${index + 1} title must be 1–90 characters.`);
    }
    if (!description || description.length > 400) {
      throw invalidMoment(`Moment ${index + 1} description must be 1–400 characters.`);
    }
    if (!GOALKEEPER_STATES.has(goalkeeperVisibility)) {
      throw invalidMoment(`Moment ${index + 1} goalkeeperVisibility must be visible, not_visible, or uncertain.`);
    }
    if (goalkeeperVisibility === 'visible') {
      if (typeof goalkeeperDescription !== 'string' || !goalkeeperDescription.trim() || goalkeeperDescription.trim().length > 250) {
        throw invalidMoment(`Moment ${index + 1} requires a 1–250 character goalkeeperDescription when visible.`);
      }
    } else if (goalkeeperDescription !== null && (typeof goalkeeperDescription !== 'string' || goalkeeperDescription.trim() !== '')) {
      throw invalidMoment(`Moment ${index + 1} must not include goalkeeperDescription unless visible.`);
    }

    if (raw.uncertainty !== undefined && !Array.isArray(raw.uncertainty)) {
      throw invalidMoment(`Moment ${index + 1} uncertainty must be an array.`);
    }
    const uncertainty = Array.isArray(raw.uncertainty)
      ? raw.uncertainty.map((item) => String(item ?? '').trim()).filter(Boolean).slice(0, 4)
      : [];
    if (uncertainty.some((item) => item.length > 250)) {
      throw invalidMoment(`Moment ${index + 1} uncertainty entries must be at most 250 characters.`);
    }

    previousStart = startSeconds;
    return {
      id: `moment-${index + 1}`,
      startSeconds: Number(startSeconds.toFixed(3)),
      endSeconds: Number(Math.min(endSeconds, durationSeconds).toFixed(3)),
      title,
      description,
      visualEvidence: typeof raw.visualEvidence === 'string' && raw.visualEvidence.trim()
        ? raw.visualEvidence.trim()
        : description,
      evidenceTimes: [Number(((startSeconds + Math.min(endSeconds, durationSeconds)) / 2).toFixed(3))],
      goalkeeperVisibility,
      goalkeeperDescription: goalkeeperVisibility === 'visible' ? goalkeeperDescription.trim() : null,
      outcome: 'unknown',
      outcomeEvidence: null,
      uncertainty,
    };
  });
}

function formatVttTime(seconds) {
  const clamped = Math.max(0, Number(seconds) || 0);
  const totalMs = Math.round(clamped * 1000);
  const ms = totalMs % 1000;
  const totalSec = Math.floor(totalMs / 1000);
  const s = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const m = totalMin % 60;
  const h = Math.floor(totalMin / 60);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
}

function sanitizeCueText(text) {
  return String(text ?? '')
    .replace(/\r/gu, '')
    .replace(/-->/gu, '—>')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n');
}

/** Render an array of replay moments into valid WebVTT descriptions or chapters. */
export function toWebVtt(events, { kind = 'descriptions' } = {}) {
  const safeEvents = Array.isArray(events) ? events : [];
  const cues = safeEvents.map((event, index) => {
    const start = formatVttTime(event.startSeconds);
    const end = formatVttTime(event.endSeconds);
    const body = kind === 'chapters'
      ? sanitizeCueText(event.title || `Moment ${index + 1}`)
      : sanitizeCueText(event.description || event.title || `Moment ${index + 1}`);
    return `${event.id || `moment-${index + 1}`}\n${start} --> ${end}\n${body}`;
  });
  return cues.length ? `WEBVTT\n\n${cues.join('\n\n')}\n` : 'WEBVTT\n\n';
}

/** Answer one of the three deterministic replay exploration questions for a clip moment. */
export function answerClipQuestion(clip, kind, momentIndex) {
  const event = clip?.events?.[momentIndex];
  if (kind === 'unclear' && event && (!event.uncertainty || event.uncertainty.length === 0)) {
    return clip.verificationStatus === 'verified_human'
      ? 'No specific uncertainty was recorded for this human-reviewed moment.'
      : 'No specific uncertainty was recorded for this session moment.';
  }
  return replayAnswer(kind, clip, momentIndex);
}
