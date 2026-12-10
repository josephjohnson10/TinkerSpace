# Hear the Game

A sports-accessibility experiment for the **Codex Community Hackathon — Kochi,
Fitness Edition**: help blind and low-vision football fans explore short clips
through audio descriptions and timestamped replay.

> **Milestone 1: the developer feasibility harness works; both the initial 2 FPS
> accuracy gate and the follow-up 5 FPS high-resolution gate failed. There is no
> accessible end-user application, and the automatic-description approach is
> stopped.** Live tests produced invented goals, fabricated player walls,
> `INVALID_OUTPUT`, and repeated reversed goalkeeper directions even at 5 FPS
> high resolution on `gemini-3.6-flash`, while `gemini-4-hydrogen` failed 4 of 5
> live attempts with HTTP 503 high demand. Passing software tests or receiving
> `status: usable` from a model does not make its description true.

Read the [live findings and go/no-go decision](docs/evaluation/FEASIBILITY.md).
The [original researched algorithm](docs/PROTOTYPE_ALGORITHM.md) describes the
intended product, not completed functionality.

## What exists

- A runnable local command-line pilot: inspect an MP4, upload to Gemini, request
  structured visual observations, validate their structure, and delete the upload.
- Strict limits, full local decode, exact-byte SHA-256 provenance, cancellation,
  timeouts, no automatic inference retries and safe provider error messages.
- Schema checks and three deterministic replay-answer helpers. These helpers
  repeat saved observations; they do not independently verify them.
- Five licensed football samples, one non-football basketball control sample,
  visual reference notes, and an automated test suite. CI does not receive
  credentials or call an AI service.

**Not built:** browser upload, narration, keyboard/screen-reader UI, persistent
result cache, OpenAI backup, public deployment or blind-user evaluation.

## Local setup

Requires Node.js **22.14 or newer**, npm, and local `ffmpeg` / `ffprobe` executables
on macOS or Linux. The code uses POSIX file descriptors; Windows is not supported
by this milestone. Install FFmpeg with your normal package manager if missing.
Executables are discovered on PATH (or Homebrew's default Apple Silicon path);
override with `HEAR_GAME_FFMPEG_PATH` / `HEAR_GAME_FFPROBE_PATH` if necessary.

```sh
npm ci
npm run check
npm test
```

These commands are deterministic, offline with respect to AI services, and need
no API key. npm installation itself requires access to the package registry.

For a live developer experiment, create an ignored `.env.local` using the variable
name in [`.env.example`](.env.example). Enter your key locally, never in Git,
screenshots, chat or browser code. Keep the file readable only by your account.

Before running, verify that the key belongs to your **Google Free-tier project**
and that the selected model still has free access. The consent flag is an explicit
operator confirmation, **not automatic billing verification**. Google may apply
different data-use terms on free services; upload only permitted, non-sensitive
footage after reviewing those terms.

```sh
npm run pilot -- samples/football/clip-003.mp4 --consent-google-free --model gemini-3.6-flash [--fps 5] [--resolution high]
```

The candidate allowlist is `gemini-4-hydrogen` (the default),
`gemini-3.5-flash-lite` and `gemini-3.6-flash`. None is certified accurate for this
task. Hydrogen was unavailable in our first attempts. Every invocation is a new
live request; there is no automatic retry, result cache, provider switch or billing
upgrade. Stop on quota exhaustion. Do not run multiple pilots concurrently.

Accepted inputs are 5–30.5-second MP4 files, at most **30 MiB**, containing one
H.264 8-bit 4:2:0 video stream (up to 1080p, including portrait) and optional AAC
audio. Unsupported codecs, damaged files and oversized inputs are rejected before
upload. Audio is uploaded as part of the file but is **not analysed** in this pilot.
No social-media URL downloading, live matches or tracking are implemented.

Results and diagnostic metadata are saved to ignored `.local-eval/` files. They
are **unverified AI output** even if the process exits successfully. Model-written
evidence and timestamps are claims, not independent proof. Review against the
footage; do not feed source titles or known results into the model.

Press Ctrl-C once to cancel and allow cleanup. Aborting locally cannot guarantee
the provider stopped processing. Confirmed remote deletion is recorded; failed
deletion produces a warning and an ignored `.local-data/cleanup.jsonl` identifier
record when possible. There is no automatic cleanup worker. If upload finalization
loses its response, the file ID may be unknown and deletion cannot be confirmed.

## Budget and security

The owner requires **no new money**: no paid Gemini upgrade, purchased credits,
payment-method setup or auto-recharge. Existing promotional OpenAI credits were
conditionally permitted as a backup, but that integration is not configured or
tested here. This milestone made **no OpenAI API calls**.

Keys, local outputs and provider file identifiers stay out of Git. Provider error
bodies, authorization headers and upload-session URLs are not logged. Sample
media is public licensed content; do not use private footage for initial testing.

## Product gate

The intended flow is real upload → controllable recap → explorable moments, not
a prewritten story presented as live analysis. The first accuracy gate must pass
before that UI is built. A credible next experiment must improve grounding and
test unseen clips, rather than merely repeat one favourable example.

The eventual UI also needs independent keyboard/screen-reader testing, explicit
audio controls, no competing speech, meaningful uncertainty and feedback from
blind or low-vision users. None of those requirements has been validated yet.

## Samples and licensing

See [sample provenance](samples/football/README.md), the
[fourth sample's attribution](samples/football/clip-004-LICENSE.md), the
[fifth sample's attribution](samples/football/clip-005-LICENSE.md), the
[non-football control attribution](samples/control/control-001-LICENSE.md), and the
[frame-based reference notes](docs/evaluation/REFERENCE_NOTES.md). These notes
disclose sampling and reviewer-bias limitations; they are not perfect ground truth.

Each media file retains its individual license. No blanket software or
documentation license has been selected; public repository visibility alone
does not grant an open-source license to the rest of the project.
