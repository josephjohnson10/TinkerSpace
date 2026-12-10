# Hear the Game

A sports-accessibility project exploring how blind and low-vision football fans
could understand short video clips through grounded audio descriptions and
user-controlled replay.

Built toward the **Codex Community Hackathon — Kochi, Fitness Edition** at
TinkerSpace. The first milestone is proving that useful, trustworthy descriptions
can be produced from real uploaded clips.

> **Status: feasibility preparation, not a working application.** This repository
> currently contains project documentation, a credential template and three
> licensed football clips. There is no runnable app, video-analysis implementation
> or completed blind-user evaluation yet.

## The problem

A football clip's visual action is not always explained by its existing audio.
Our intended user should be able to explore that action without depending on
someone else to describe the screen or operate the interface.

## Planned prototype

1. Select a short local football video that the user has permission to upload.
2. Analyse the clip with a video-capable AI model.
3. Listen to a concise recap and navigate timestamped moments.
4. Ask limited questions about what is actually visible in the clip.

**Hear the Game** is the narrated recap. **Inside the Replay** is the planned
moment navigation and question-answering layer. Neither is implemented yet.

The [researched prototype algorithm](docs/PROTOTYPE_ALGORITHM.md) specifies the
proposed data contract, accessible controls, failure handling and go/no-go tests.
It is a design document, not evidence of successful video analysis.

The initial AI candidate is the Gemini API for native video understanding. Its
model, free quota, latency and accuracy still need to be verified for this task.
AI would interpret the video; it is not just a tool used to write the app's code.

### Boundaries

- Start with short, saved MP4 uploads; no social-media URL downloader or live match
  integration is included.
- Describe observable action, and say when the ball, outcome or player identity
  cannot be established. Do not guess a goal or identify players from source titles.
- Do not promise exact pitch coordinates, reliable ball tracking, a reconstructed
  3D match or a viewpoint from any player.
- Keep the first prototype small. A prepared demo clip is not proof that arbitrary
  videos work reliably.

## Accessibility requirements

These are acceptance requirements, **not claims of completed support**:

- Keyboard and screen-reader access to file selection, consent, progress, errors
  and playback controls.
- User-controlled play, pause, replay and immediate speech stopping.
- A design that avoids competing narration, original audio and screen-reader speech.
- Clear uncertainty and failure messages that do not require sighted correction.
- Evaluation with blind or low-vision users before claiming the experience is
  accessible or useful to them.

## Budget and credentials

The project has a strict **no-new-money** constraint. Gemini must remain on its
Free tier. Verify the linked Google project and chosen model have free access
before making requests; stop when that quota is unavailable or exhausted.

The owner has also permitted an OpenAI backup using existing promotional credits
if needed. It is not configured or tested. Verify account/model access and credit
eligibility before enabling it, with explicit provider consent and a small bounded
testing allocation. Do not enable paid Gemini billing, purchase credits, add a
payment method or enable auto-recharge. See the algorithm's backup and budget rules.

[`.env.example`](.env.example) documents the intended server-side variable:

```dotenv
GEMINI_API_KEY=
```

For future local development, copy that template to `.env.local` and enter your
own key locally. `.env.local` is ignored by Git. Never put a real key in a commit,
browser bundle, screenshot, issue or chat. A minimal server-side component will
be needed to keep the key out of the browser; it has not been built yet.

Do not upload private or sensitive footage without checking the provider's data
terms and the uploader's rights. No video-analysis requests are part of this
repository setup.

## Sample clips

Three real, reusable MP4s are available in [`samples/football/`](samples/football/).
Start with `clip-003.mp4`, a roughly nine-second conventional spectator view.
The other clips introduce an aerial view and a low-quality, moving camera.

See the [sample provenance and license notices](samples/football/README.md) for
creators, original sources, modifications and usage conditions. Open the clips
in a local video player; no application setup is required to inspect them.

For evaluation, pass only the video and a neutral filename to the model. Do not
pass the provenance document, source titles or known outcomes as hints. Establish
visible events independently and include unseen clips before judging reliability.

## Next milestone

- [ ] Test a free-tier video model on the supplied clips against independently
  reviewed visible events, recording errors and uncertain answers.
- [ ] Decide whether the results justify building the accessible upload-to-recap flow.
- [ ] Implement and test that flow, then add limited replay questions.
- [ ] Practise a complete demo with a clearly labelled fallback if the API is unavailable.

There is currently no install/start command, automated app test suite or deployed
demo. These will be documented when the implementation exists.

## Licensing

Sample media retains its individual licenses and attribution requirements; see
the [media notices](samples/football/README.md). No blanket software or
documentation license has been selected. Public repository visibility does not
grant an open-source license to the rest of this project.
