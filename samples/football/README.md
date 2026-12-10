# Football sample clips

Real, reusable video inputs for the Hear the Game feasibility test. Sources were
checked on 11 December 2026. These are not generated scenes or tracking datasets.

The MP4 copies use H.264 video, AAC audio and fast-start metadata for local
playback and upload. Original audio is retained. All changes are recorded below.
File preparation is not evidence that the AI can describe the clips accurately.

Start with `clip-003.mp4`: it has the clearest conventional spectator view of a
penalty sequence in this small set. Its nine-second duration is intentional; the
earlier 10–30-second range was a planning target, not a technical minimum.

## Evaluation hygiene

- Supply only a neutral filename and the video to the model. Do not include this
  README, source titles, player names or the source page's claimed result.
- Establish the visible action and uncertainty independently before judging model
  output. Source titles are not visual ground truth.
- These few selected clips are starting inputs, not a representative benchmark.
  Add unseen clips, camera cuts and other difficult examples before making
  reliability claims.
- No model inference or upload to an AI provider was performed while preparing
  these files. No app or blind-user validation is implied.

## clip-001.mp4

- Original: **Amateurfußball Torschuss von oben.webm**.
- Creator: **Maximilian Schönherr**; source marked as the creator's own work.
- [Source and license declaration](https://commons.wikimedia.org/wiki/File:Amateurfu%C3%9Fball_Torschuss_von_oben.webm).
- [Original media](https://upload.wikimedia.org/wikipedia/commons/b/ba/Amateurfu%C3%9Fball_Torschuss_von_oben.webm).
- License: [Creative Commons Attribution-ShareAlike 4.0 International](https://creativecommons.org/licenses/by-sa/4.0/).
- Changes: first 30 seconds retained from the approximately 32-second source;
  downscaled from 3840 × 2160 to 1920 × 1080; transcoded to H.264/AAC MP4;
  source descriptive metadata removed. No spatial crop, synthesized frames or
  narrated interpretation added.
- This adapted video is distributed under CC BY-SA 4.0. Keep this attribution,
  source and license link, and change notice with any distributed copy. The
  creator does not endorse this prototype.
- Inspection note: aerial view with small players and ball. Fine action may be
  difficult to establish; do not infer a result from the source title.

## clip-002.mp4

- Original: **Lincoln-Penalty kick out.ogv**.
- Creator: **Qwl**; source marked as the creator's own work.
- [Source and public-domain declaration](https://commons.wikimedia.org/wiki/File:Lincoln-Penalty_kick_out.ogv).
- [Original media](https://upload.wikimedia.org/wikipedia/commons/c/c6/Lincoln-Penalty_kick_out.ogv).
- Rights: the copyright holder dedicates the work to the public domain and gives
  a fallback grant to use it for any purpose where such dedication is not possible.
- Changes: complete approximately 11.3-second source retained; converted from
  720 × 576 non-square pixels to 1024 × 576 square pixels to preserve the source's
  16:9 display aspect ratio; transcoded to H.264/AAC MP4; descriptive metadata removed.
- Inspection note: older, visibly compressed footage with strong glare and camera
  movement. This is an uncertainty / difficult-input example, not a clear baseline.

## clip-003.mp4

- Original: **Keller saves PK attempt by Henry.ogv**.
- Creator: **Ted Kerwin**.
- [Source and license declaration](https://commons.wikimedia.org/wiki/File:Keller_saves_PK_attempt_by_Henry.ogv).
- [Creator's original Flickr page](https://www.flickr.com/photos/tedkerwin/5546162075/).
- [Original media](https://upload.wikimedia.org/wikipedia/commons/0/03/Keller_saves_PK_attempt_by_Henry.ogv).
- License: [Creative Commons Attribution 2.0 Generic](https://creativecommons.org/licenses/by/2.0/).
  Commons records a trusted license review on 28 May 2011.
- Changes: complete approximately 9-second source retained; transcoded to
  H.264/AAC MP4 at 640 × 480; descriptive metadata removed. No padding or repeated
  frames added to artificially reach the earlier 10-second planning target.
- Keep the title, creator credit, source/license links and change notice with
  distributed copies. The creator does not endorse this prototype.
- Inspection note: sampled frames show the penalty setup, kick and goalkeeper
  movement. The exact sequence and outcome still need a continuous review before
  scoring the model. It is short and not a broadcast-style multi-cut stress test.

## Licensing boundary

A fourth independently sourced clip, `clip-004.mp4` (6.160 seconds, 1920 × 1080,
H.264/AAC; see [clip-004-LICENSE.md](clip-004-LICENSE.md)), and an unseen fifth
clip, `clip-005.mp4` (18.528 seconds, 1920 × 1080, H.264/AAC; see
[clip-005-LICENSE.md](clip-005-LICENSE.md)), were added alongside a non-football
control sample in `../control/control-001.mp4`. Source-title exposure during
visual reference preparation is disclosed in the
[evaluation notes](../../docs/evaluation/REFERENCE_NOTES.md).

The above notices describe the individual media, not a blanket license for the
application. Do not omit required media credits when displaying a sample in a
future demo. This provenance file should remain available to developers and
users, but excluded from model prompts during accuracy evaluation.
