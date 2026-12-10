# Hear the Game

An accessible football replay prototype for **Codex Community Hackathon — Kochi, Fitness Edition**: help blind and low-vision fans explore short football clips through clean spoken recaps, clip audio playback, and timestamped Q&A without guessing or inventing outcomes.

---

## Project Modes (At a Glance)

1. **Offline Human-Reviewed Replay Player (`npm start`) — Ready Out of the Box**
   - Works **100% offline with zero API keys** and serves all `6` bundled clips (`clip-001`–`clip-005`, plus the basketball non-football check `control-001`) from [REFERENCE_NOTES.md](docs/evaluation/REFERENCE_NOTES.md).
   - Built with a stripped-back accessible interface (`Choose a clip`, `Play Clip`, `Prev`, `Read Aloud`, `Next`, `Stop`, plus three replay questions: `Earlier?`, `Goalkeeper?`, `Unclear?`) and zero overlapping speech (`Web Speech` stops automatically when video plays or `Stop` / `Escape` is pressed).
2. **Experimental Grounded Auto-Draft Pipeline (`npm run draft`) — Measure First, Describe Second**
   - Replaces raw video prompting (which reversed left/right directions and invented objects in earlier rounds) with a **3-step pipeline**:
     1. **Track locally (`YOLO11` + `SAHI` tiling + `ByteTrack` + optical-flow pan tracking)** -> measures pixel coordinates on your machine.
     2. **Stamp visual guides (`Set-of-Mark`)** -> draws `< CAMERA-LEFT` / `CAMERA-RIGHT >` banners, numbered player boxes (`P1, P2...`), and `[BALL]` motion trails onto `8` key frames.
     3. **Narrate + Audit (`Gemini` + geometric check)** -> describes only the stamped keyframes and measured coordinates, softens directional conflicts to `uncertain`, keeps match outcomes `unknown`, and saves playable drafts (`"unverified_ai"`) right into the local player dropdown.

> **Important Honesty & Scope Gate:** Auto-draft outputs remain marked **`unverified_ai`** (`outcome: "unknown"`), never claim goals/saves/misses, and still require human verification before blind-user release. Blind/low-vision user evaluation and live VoiceOver/NVDA testing remain open next steps.

### Live Player Screenshots

| Human-Reviewed Mode (`clip-003`) | Grounded Auto-Draft Mode (`clip-004`, unverified AI) |
| :---: | :---: |
| ![Live replay UI showing human-reviewed clip-003 with Goalkeeper Q&A](docs/screenshots/player-human-reviewed.png) | ![Live replay UI showing auto-draft clip-004 loaded from local pipeline](docs/screenshots/player-auto-draft.png) |
| *Bundled verified recap with deterministic `Goalkeeper?` Q&A* | *Locally tracked (`4.9 s`) + Gemini grounded draft playback* |

---

## Quick Start (Offline Player — 2 Minutes)

**Requirements:** Node.js `>= 22.14`, `npm`, and local `ffmpeg` / `ffprobe` on macOS or Linux. *(The media inspector uses POSIX `/dev/fd/3`; Windows is not supported in this milestone.)*

```sh
git clone https://github.com/josephjohnson10/TinkerSpace.git
cd TinkerSpace
npm ci
npm run check
npm test
npm start
```

Open **`http://127.0.0.1:3000/`** (or pass `--port 4189` to run on another port: `node scripts/serve.js --port 4189`).

Everything in the offline player runs locally without any AI API key or Python install.

---

## Running Auto-Drafts on Any New Clip (`npm run draft`)

If you want to generate draft descriptions for new, unseen MP4 clips:

### 1. One-time local vision setup
Requires **Python 3.11–3.13** (`3.13` recommended). Creates an isolated `.venv/` and downloads lightweight weights (~`11 MB` total) into `.local-models/` (both Git-ignored):

```sh
npm run setup:vision
```

### 2. Add your Google Free-tier API key
Copy `.env.example` to ignored `.env.local` and paste your key (never commit it):

```sh
cp .env.example .env.local
# Edit .env.local -> GEMINI_API_KEY=your_key_here
```

### 3. Pick a clip matching the MP4 guardrails
Every submitted clip is verified locally via `ffprobe` + full `ffmpeg` decode before any AI request:
- **Format:** `.mp4` containing **1 H.264 stream** (`yuv420p` or `yuvj420p`) and optional `AAC` audio
- **Duration:** **`5 – 30.5` seconds**
- **Max size:** **`30 MiB`** (`30 * 1024 * 1024` bytes)
- **Max resolution:** **`1920 × 1080`** (or portrait **`1080 × 1920`**)

### 4. Generate and load into the player

```sh
# Option A: Full grounded pipeline + save straight into the web player
npm run draft -- path/to/your-clip.mp4 --consent-google-free --save

# Option B: Track + render Set-of-Mark keyframes offline only (zero API call)
npm run draft -- path/to/your-clip.mp4
```

Then start or refresh **`http://127.0.0.1:3000/`** (or your chosen `--port`) and pick the new **`(Auto draft — unverified AI)`** clip in **Choose a clip**.

<details>
<summary>Optional CLI flags for <code>npm run draft</code></summary>

| Flag | Default | Purpose |
| :--- | :--- | :--- |
| `--consent-google-free` | off | Required confirmation to send the `8` stamped JPEGs + coordinate summary to Gemini Free tier |
| `--save` | off | Saves validated `.json` + `.mp4` copy to `.local-data/drafts/` so it appears in the UI dropdown |
| `--model <name>` | `gemini-3.6-flash` | Reviewed allowlist: `gemini-4-hydrogen`, `gemini-3.5-flash-lite`, `gemini-3.6-flash` |
| `--resolution <level>` | `medium` | Inline image token budget (`default`, `low`, `medium`, `high`) |
| `--fps <number>` | `5` | Tracking sample rate (1–24 FPS; capped at 110 decoded samples per clip) |
| `--device <auto\|mps\|cpu>` | `auto` | Auto-selects Apple Silicon Metal (`mps`) when available, otherwise `cpu` |
| `--reuse-tracks` | off | Reuses cached local `.local-eval/grounded/<hash>/` keyframes/tracks without re-running YOLO |

</details>

---

## Why Grounded Tracking Was Needed (Accuracy Findings)

Single-pass prompting on raw video (`npm run pilot`) failed our Milestone 1 gate (`docs/evaluation/FEASIBILITY.md`). Switching to **local tracking + `Set-of-Mark` keyframes + directional auditing** dramatically cut token cost (~`3×` smaller on `clip-005`: `8,631` vs `24,552` tokens) and removed critical left/right reversals across our `6`-clip test set:

```text
  MP4 Clip ─▶ FFmpeg validate ─▶ YOLO11 (+SAHI tiles) + ByteTrack + Pan Flow (local ~5–19s)
                                       │
                                       ▼
                        Stamp 8 Set-of-Mark Keyframes
                   (< CAMERA-LEFT | P1..Pn | [BALL] | CAMERA-RIGHT >)
                                       │
                                       ▼
                Gemini (8 JPEGs + Measured dx/dy) ─▶ Direction Audit ─▶ Replay UI
```

![Example Set-of-Mark annotated keyframe on clip-004 showing CAMERA-LEFT and CAMERA-RIGHT headers, numbered player tags P1-P12, and tracked BALL 0.60](docs/screenshots/set-of-mark-example.jpg)
*Example Stage 2 `Set-of-Mark` frame (`clip-004` at `4.20 s`): explicit left/right orientation banners, on-pitch player tags (`P1`–`P12`), `[BALL 0.60]` lock, and off-pitch foreground spectators filtered out.*

| Clip (Camera View) | Raw Video Result (`FEASIBILITY.md`, Round 2) | Grounded `Set-of-Mark` Result (`gemini-3.6-flash`, `--resolution medium`) |
| :--- | :--- | :--- |
| `clip-001` (distant overhead, `30 s`) | Failed (`INVALID_OUTPUT` HTTP 502) | **Passed (`limited`, `19.2 s` track)** — early `camera-left` pass, `uncertain` keeper, honest low ball visibility |
| `clip-002` (low sideline glare, pan) | Mixed (claimed unconfirmed `"goalpost"`) | **Passed (`limited`, `6.3 s` track)** — removed unconfirmed post, honest pixelation/unclear ball path |
| `clip-003` (elevated penalty-area view) | `3.6 Flash` failed (reversed keeper `camera-right`); `Hydrogen` passed | **Fixed reversal (`6.6 s` track)** — `0–4.5 s` stationary penalty kick setup, shot right, deflection & `camera-left` rebound |
| `clip-004` (behind-goal spectator occlusion) | `3.6 Flash` failed (fake defensive wall + reversed keeper); `Hydrogen` `503` | **Zero wall, zero reversal (`4.9 s` track)** — kick `camera-right`, audit softened Moment 2 keeper cleanly to `uncertain` |
| `clip-005` (wide sideline + fast pan blur) | Failed (reversed keeper dive, wrong huddle, v2 rule breaks) | **Passed (`usable`, `11.5 s` track)** — `camera-right` attack, zero reversed keeper, zero v2 rule violations |
| `control-001` (outdoor basketball) | Passed (`not_football`) | **Passed (`not_football`)** — `events: []` |

---

## Known Limitations & Honest Drawbacks

1. **Auto-drafts are still `unverified_ai`:** Fast touches occurring between sampled frames (`~0.2 s`) or behind foreground people/poles (`clip-004`) can be missed, so all match outcomes remain **`unknown`**.
2. **Tiny / pixelated balls drop to `uncertain`:** In very wide overhead footage (`clip-001`, `10%` ball detection) or bright glare (`clip-002`, `0%`), the ball tracker intentionally refuses to guess and marks the path unclear.
3. **Goalkeepers are not separately classified yet:** Horizontal diving keepers lose YOLO `person` confidence mid-dive, so the directional audit guards against reversals using nearby tracked motion and marks ambiguous cases `uncertain`.
4. **Online Gemini call needed for narration:** Tracking runs locally on Apple Silicon / CPU (`~5–19 s`), while writing descriptions sends `8` stamped JPEGs to Gemini (`~20–33 s`) and can still encounter Google Free-tier `429`/`503` limits.
5. **Blind-user study pending:** All `86` automated software checks pass locally, while real VoiceOver/NVDA usability testing with blind listeners remains unverified.

---

## Repository Map

| Path | Purpose |
| :--- | :--- |
| [public/index.html](public/index.html), [public/app.js](public/app.js), [public/styles.css](public/styles.css) | Minimal keyboard & screen-reader replay interface (`9` core controls, zero competing speech) |
| [src/replay-data.js](src/replay-data.js), [src/server.js](src/server.js), [scripts/serve.js](scripts/serve.js) | Localhost-only server (`127.0.0.1`), byte-range MP4 streaming, WebVTT generation, verified clips & saved draft loader |
| [scripts/track_annotate.py](scripts/track_annotate.py), [scripts/setup_vision.sh](scripts/setup_vision.sh) | Local Python tracker (`YOLO11`, batched `SAHI` ball scan, `ByteTrack`, camera pan cancellation, `Set-of-Mark` renderer) |
| [src/grounded.js](src/grounded.js), [scripts/grounded_pilot.js](scripts/grounded_pilot.js) | Grounded prompt builder, inline JPEG Gemini client, directional consistency auditor, `--save` draft exporter |
| [src/media.js](src/media.js), [src/analysis.js](src/analysis.js) | Safe `/dev/fd/3` MP4/H.264 inspector, full decode check, SHA-256 hash, strict schema normalizer |
| [src/gemini.js](src/gemini.js), [src/google-files.js](src/google-files.js), [scripts/pilot.js](scripts/pilot.js) | Original Milestone 1 raw-video Files REST evaluation harness (retained for reproducibility) |
| [test/](test/) | Offline `node --test` suite (`86` tests across media validation, schema safety, Gemini boundaries, grounding audit, and server routes) |
| [docs/evaluation/FEASIBILITY.md](docs/evaluation/FEASIBILITY.md), [docs/evaluation/REFERENCE_NOTES.md](docs/evaluation/REFERENCE_NOTES.md) | Full Round 1 & Round 2 evaluation report and independent frame-reviewed notes + SHA-256 hashes |
| [docs/PROTOTYPE_ALGORITHM.md](docs/PROTOTYPE_ALGORITHM.md) | Original Milestone 1 automatic-description architecture proposal |

---

## Budget, Security, and Licensing

- **Zero new spending:** Built around local inference + Google Free-tier key (`--consent-google-free`), no automatic retries, no paid fallback, and no paid billing enabled.
- **No secrets or raw telemetry in Git:** `.env.local`, `.venv/`, `.local-models/`, `.local-eval/`, and `.local-data/` are excluded in [.gitignore](.gitignore). Only the `8` small stamped frames (not private paths or credentials) are sent when `--consent-google-free` is explicitly supplied, with `store: false`.
- **Origin & input safety:** Server rejects non-localhost `Host` headers, cross-origin `POST` requests, path traversals, and malformed/oversized MP4 containers via POSIX `/dev/fd/3`.
- **Upstream ML model licenses:** Optional tracking script uses `ultralytics` (`YOLO11`) and `martinjolif/yolo-football-ball-detection` (`AGPL-3.0`), downloaded separately during local setup rather than committed into this repository.
- **Media & code licenses:** See [samples/football/README.md](samples/football/README.md), [clip-004-LICENSE.md](samples/football/clip-004-LICENSE.md), [clip-005-LICENSE.md](samples/football/clip-005-LICENSE.md), and [control-001-LICENSE.md](samples/control/control-001-LICENSE.md). Each media file retains its individual license; no blanket open-source license has been selected for the application code.
