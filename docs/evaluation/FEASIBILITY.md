# Milestone 1 — live feasibility findings

Evaluated 11 December 2026 IST (10 December UTC). **Decision: no-go for building
the proposed unreviewed audio-description app on this implementation.** The
engineering pipeline can make real requests, but the returned narration is not
reliable enough to offer blind users as a factual account of a football clip.

This is a result about this small experiment, not proof that the product is
impossible or that all vision models fail. Do not report a benchmark accuracy
percentage from these selected examples.

## Experiment

- Inputs: real, locally saved, licensed football MP4s. Only the video and a neutral
  `football-clip` display name went to Google; no source titles or reference notes.
- Processing: Gemini Interactions, video at 2 FPS, `content_layers: ["frames"]`,
  medium thinking, maximum 8,192 output tokens, structured JSON, `store: false`.
  These settings request visual analysis, not audio interpretation.
- First prompt/schema allowed evidenced shot outcomes. After failures, v2 removed
  goal/save/miss claims and requested visible movements only. The schema enforces
  unknown/not-applicable outcomes, but it cannot verify narrative truth.
- The original three reference reviews were prepared before consulting model
  outputs or source descriptions. The fourth review necessarily encountered its
  source title/description while licensing; that potential bias is disclosed.
- Reviews used chronological frame sheets and every frame in decisive intervals,
  **not continuous playback**. They support clear directional contradictions,
  but unresolved ball contact must not be labelled definitively as a save or miss.
- All seven invocations were deliberate development runs. No application-level
  automatic inference retry or paid provider switch occurred. The first six used
  the SDK Files transport; the final run used the bounded REST replacement.

## Recorded live attempts

Times are UTC. Elapsed figures are approximate end-to-end CLI times, not a latency
benchmark. Exact-byte hashes and visible reference sequences are in
[REFERENCE_NOTES.md](REFERENCE_NOTES.md).

| Start | Clip | Model / prompt | Observed result |
| --- | --- | --- | --- |
| 21:17:33 | 003 | Hydrogen / v1 | Provider failure; HTTP detail was not captured in this first record. No usable result. |
| 21:18:24 | 003 | Hydrogen / v1 | HTTP 503 high demand; no usable result. |
| 21:19:35 | 003 | 3.5 Flash Lite / v1 | Completed in ~15 s. Described a free kick and a definite goalkeeper save without uncertainty. The visible setup is penalty-like; exact ball contact was unresolved in the reference. **Overclaiming, not a pass.** |
| 21:20:34 | 003 | Hydrogen / v1 | HTTP 503 high demand; no usable result. |
| 21:22:29 | 003 | 3.6 Flash / v1 | Completed in ~26 s. Claimed the ball entered the camera-right net and a goal was scored. Visible motion is toward camera-left. **Critical factual contradiction.** |
| 21:25:05 | 003 | 3.6 Flash / v2 | Completed in ~36 s. Outcome stayed unknown, but narration said the keeper dived camera-right. The keeper visibly dives camera-left. **Critical directional contradiction despite narrower scope.** |
| 21:28:41 | 004 | 3.6 Flash / v2 | Completed in ~39 s through the new Files adapter; deletion confirmed. Keeper camera-left was correct and outcome was withheld. It nevertheless interpreted the waiting yellow-clad players as a defensive wall. **Mixed result, not a reliability pass.** |

All seven runs recorded confirmed deletion of their known Google file upload.
That is file-cleanup evidence, not a guarantee about all provider-side processing
or retention. The two 503 records retained HTTP metadata; the initial failure's
cause must not be retrospectively invented.

The full private pilot records remain under ignored `.local-eval/`; they are not
automatically published. This report preserves the material successes, failures,
settings and limitations without credentials, remote file IDs or upload tokens.
Prompt v1 was an exploratory local version and is not an available CLI switch in
this milestone. Current executable code is v2; the original design describes v1's
intended contract. Do not claim byte-for-byte reproduction of the old prompt.

## What the software checks establish

The automated suite executes media inspection, schema normalization, provider
orchestration and an injected Files HTTP boundary. It covers:

- Decoding and hashing all four real samples; malformed, truncated and corrupt
  media; duration, size, dimensions, codecs and pixel formats.
- Subprocess deadlines, cancellation, output caps and safe errors.
- Exact upload bytes matching the inspected hash, neutral names, trusted Google
  endpoints, no redirects/retries, bounded response bodies and cleanup outcomes.
- Empty/incomplete/malformed responses, quota failures, timestamp bounds,
  contradictory field structure, late cancellation and cleanup-record failures.
- Deterministic supported replay answers from already saved observations.

`npm run check` and `npm test` verify these engineering behaviours. They do **not**
establish that AI-generated descriptions, evidence, colours or timestamps are
correct. A model can mark a result `usable` while hallucinating. Runtime results
now also carry `verificationStatus: "unverified_ai"` and the CLI prints a warning.

The Files REST path was exercised live once on clip-004 after isolated tests.
Subsequent metadata/error-message-only changes were covered locally; no assertion
is made that every code revision received another paid or free live request.

## What was intentionally not built

The accessible browser app, narration, audio arbitration, persistent cache and
OpenAI fallback are not implemented. There was no screen-reader or blind-user
evaluation and no complete accessible end-to-end demonstration. Original audio,
camera-cut robustness and an unrelated-video control remain unevaluated by AI.
Clips 001 and 002 were inspected locally but not submitted for inference in this
round, because the clearest starting clip already failed the first gate.

Building a polished player now would not fix the unsupported information delivered
to its intended user. A prepared, manually corrected recap could be a separate
**human-reviewed** product, but must not be silently substituted for arbitrary
upload understanding or advertised as successful live AI analysis.

## Re-entry criteria

Before implementing the app, choose and test a materially improved grounding
approach or explicitly approve a human-reviewed scope. For an automatic approach:

1. Establish reference events through continuous footage review, with ambiguity
   marked; keep titles and outcomes out of prompts.
2. Predeclare a small multi-clip set including an unseen camera view, unclear
   outcome, camera cut and non-football control. Separate development from holdout.
3. Require no unsupported decisive outcome or direction claims, useful correct
   observations and honest refusal when evidence is missing. A schema pass or a
   favourable rerun of one clip does not satisfy this gate.
4. Record request failures, every attempted response, latency and provider/cost
   constraints. Stop at an agreed request budget, rather than model-hopping until
   one response looks good.
5. Only then build and evaluate keyboard/screen-reader controls and test usefulness
   with blind or low-vision participants before making accessibility claims.

## Sources and budget boundary

Official capabilities were checked during development; model availability and
free quotas can change. Documentation does not establish sports accuracy.

- Google [video processing](https://aistudio.google.com/docs/video-understanding),
  [Files REST flow](https://aistudio.google.com/docs/files),
  [structured output](https://aistudio.google.com/docs/structured-output), and
  [Interactions](https://aistudio.google.com/docs/interactions-overview).
- Candidate model pages:
  [Hydrogen](https://aistudio.google.com/docs/models/gemini-4-hydrogen),
  [3.5 Flash Lite](https://aistudio.google.com/docs/models/gemini-3.5-flash-lite),
  [3.6 Flash](https://aistudio.google.com/docs/models/gemini-3.6-flash).

Only the configured Gemini project and the reviewed free-tier candidates were
used. The screenshot supplied by the owner showed that project on Free tier;
the CLI does not verify billing status itself. No paid billing was enabled and
no OpenAI requests were made. The authorized promotional-credit backup remains
an untested candidate, not a demonstrated fix or a funding guarantee.
