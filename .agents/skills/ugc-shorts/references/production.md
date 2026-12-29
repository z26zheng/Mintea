# Production and testing

## Pick the strongest opening

For each candidate, write one sentence per line. Keep a candidate only when a viewer can name the situation with the sound off, the first spoken phrase has a natural reason to be said, the claimed result can be verified on screen and the cut has one clear destination. If two openings meet those requirements, test the first image while holding dialogue, subsequent footage and the ending fixed. Do not label a whole re-edit a controlled experiment.

## Build the cut

Before using an old capture, check the current version, control names, units, signs and result. For a rendered demonstration, feed fictional data into current product components and verify the result using the product’s own calculations where possible. Distinguish this from a live account recording.

Keep an edit decision list in frames. For each beat record source, source in and out, visible presenter, audio source, overlay, proof, caption, and any speed change. Render at the native talking-head rate, commonly 24, 25 or 30 fps. Cut near breaths, leave room for the joke and keep spoken numbers unambiguous. A short audio lead before a cut is useful only when no mouth is visibly contradicting it. Use natural ambience, restrained effects tied to actions and permitted music only if it improves comprehension.

Use 9:16 full HD where possible, H.264 with 4:2:0, AAC at 48 kHz, correct color tags, stable presentation timestamps and fast start. Keep important information clear of the top, bottom and platform controls on the right. Check a phone-sized preview with overlays. A two-line maximum and short phrases usually work. SRT files should match the actual words. Numerals can replace spoken numbers in the picture.

### Review a performance

1. Watch the uncaptioned take silently. Does a sight or sound motivate the gaze, posture and hand movement? In a kitchen exchange, start while someone is unpacking. Let the question make them look up. The candle in their hand answers it. Keep the reaction after the line if the turn or laugh finishes the joke.
2. Look at a whole head turn. Check the scalp, crown, neck, ears, loose hair, collar and shoulder against a fixed edge in the room. Roots should travel with the skull. Free ends can follow later and settle. If a face slides inside stationary hair, reshoot the complete action. Panning a portrait, adding shake or moving just the mouth leaves the same underlying problem.
3. Listen with the picture at normal speed. Identify which speaker is actually on camera during each phrase. Check visible vowels and the closures for M, P and B. A convincing smile behind a raised drink can mask a whole unarticulated sentence. Keep that motion as a silent reaction or replace the shot. An offset cannot fix missing speech.
4. If a repeated lead or lag is measurable over multiple words, correct only that take. At 25 fps one frame is 40 ms. Leave natural anticipatory lip movement intact. Exclude off-camera speakers, edits, app inserts, laughter and obscured mouths from timing estimates. Recheck the muxed export for every visible phrase. Never treat a video-level score as a verdict on realism.
5. Compare the same person before and after every cut. Check the speaker’s timbre and the noise floor as well as their face, sleeves, props, room and light. If dialogue is rushed, put the numbers over the app view and give the viewer time to check them. Keep the visible speaker and audio together. Match screen perspective and reflections throughout a moving device shot. Inspect every used frame for drifting text and misplaced touches.

For a close check, use the same OpenCV, NumPy and FFmpeg environment as the export checker. Give the on-screen region as left, top, right, bottom fractions of the picture. Run once for the mouth and once for the crown or hand. Choose bounds from the actual take.

```sh
python3 scripts/inspect_take.py cut.mp4 --seconds 2.55 3.9 --region .32 .28 .70 .53 --count 12 --out review
```

The sheet pairs each full frame with a detail and a half-second audio envelope. The vertical line marks that frame’s presentation time. It shows any sound, including background noise. Use the recording and the dialogue to identify the speaker. Shorten the span to resolve a single consonant. Keep diagnostic crops private.

### Check the last line separately

Isolate the last spoken sentence, including a little silence on each side. Watch the stressed syllables and the transition from speech to a smile. A grin can hide the last few words while the first consonant and the entire clip still score well. If shifting time cannot produce the missing movement, audition another delivery. Let the actor finish speaking, react and then smile. A quick look at the object can be funnier than another laugh.

In the coffee scene, the presenter first grinned through “learn to cook.” In the approved Launch performance she spoke to the drink, “You’re safe,” paused, looked up and finished the thought before smiling. Test both beats. Preserve the successful setup and screen demonstration. Listen for the same voice, breath and background, then check the cup, fingers and loose hair through the join.

For generated scene extensions, keep a short portion of the earlier performance as context. Compare overlapping picture frames and the rhythm of the same spoken words. The new audio may have different sample timing or phase. Align it using several sounds, verify it with the lips and make a short crossfade during a quiet gap. Use each image once, with no repeated overlap or frozen ending. Inspect the finished master again after mixing.

### A working example for a fictional presenter

The [Mintea Launch cuts](mintea.md) started from images of fictional adults in the middle of tasks. Leave room for the hands, shoulders and hair. Generate the speaker, voice, surroundings and props together for each performance when possible. In one voice-driven test the host lifted the cup without saying the line. In the chosen take she looked down as she counted and breathed between totals. The retake replaced only the ending.

Listen for departures from the prompt. In the transfer take the first voice came from off camera while the visible man listened. The edit identified the fictional caller with “My wife on speaker” and let his laugh overlap her final word. Check sync on his reply. Keep this kind of surprise only when the story is clear and the product facts are intact.

Write the prompt as a sequence of small actions and quote the actual words. For example, begin on the person unpacking. A partner behind the camera questions the amount. The presenter raises an item and answers with a question of their own. The partner laughs. Specify who speaks off camera and the ordinary source of light and sound. Allow time after the final word for a smile or a breath. Audition the result without captions and the audio on its own. Compare what was actually spoken with the verified amounts and control names before laying out any text.

For local reproduction on a supported Apple Silicon workstation, the tested setup used ltx-2-mlx 0.19.1, LTX-2.3 distilled 1.1 q8 and Gemma 3 12B at 4 bit. The original camera clips used 576 × 1024 at 25 fps, with the official app views, subtitles and brand mark rendered separately at 1080 × 1920. A 265-frame shot was 10.6 seconds. Use a compatible frame count of the form 8n + 1 for this model. Keep new footage separate from the accepted takes. Review the model license for the publishing entity, disclose the synthetic content and keep weights and private references out of the posting kit.

When the local studio is available, consult [the approved take map](mintea.md#finding-the-approved-takes). In a working copy of `studio/v3`, use `shoot.py` for a fresh performance and supply the actual transcript to `speech.py`. A positive offset in the local score reports means sound arrives late. The transfer needed audio advanced by 1.14 frames. The coffee extension needed a 20 ms delay on the incoming audio. Measure each new take independently. Use `verify.py` against the new edit maps and inspect the exported result.

The [license used for the reference render](https://huggingface.co/dgrauet/ltx-2.3-mlx-q8/blob/69f8f11996b7b2ee54e82d0db7a5acad14b8685d/LICENSE) requires clear disclosure of machine-generated content and a paid license for entities with annual revenues of at least USD 10 million, including affiliates under common control. Recheck eligibility and the license for the actual tool and entity before use.

For a device insert, record a neutral screen with a visible bezel. Track the four corners through every frame used. Cut before fingers, reflections or a moving edge hide an amount. A close crop of the real app controls can bridge the cut if a track becomes unreliable. In the laptop example the hand moved across the gray display during the second half, so the shot ends before the hand enters and the control appears in close-up. This also lets viewers read the amount at normal speed.

### Automated pass

Requires Python 3.10+, NumPy, OpenCV, FFmpeg and FFprobe. The helper runs offline and writes a per-video JSON report plus a small contact sheet. It inspects the full video and audio, checks timestamps, flags very dark frames, one-frame flashes and freezes, validates optional English SRTs and can look for a supplied brand icon. For a new mark confirm the template scale range or check manually.

```sh
python3 scripts/check_short.py cut.mp4 --shots 0,1,1.96,4.5,8 --out review
python3 scripts/check_short.py cut.mp4 --srt cut.en.srt --icon icon.png --hold 1.48 --out review
```

Check the display aspect ratio after pixel shape and rotation. A 1080 × 1920 video tagged with 2:1 pixels displays as 9:8. Use square pixels for a standard vertical export. Check the export’s actual color matrix, primaries, transfer and range. On one edit the encoder wrote the Rec. 709 matrix and dropped both primaries and transfer, although the command requested all three. If a tag is missing, confirm the source and output transform before fixing the declaration. Recheck Apple playback after muxing. A metadata-only repair should leave decoded frame, audio and timestamp checksums unchanged. Do not blindly relabel HDR or wide-gamut footage.

A nonzero exit signals an error. Check the JSON `review` list even after a successful exit. For example, requesting a 1.60 s icon check on a 1.48 s ending flags the missing portion for inspection. A deliberate pause, white screen or static end card may be valid. Icon correlation looks for the actual image at several scales. It is a conservative flag, not a trademark or legibility check. The tool cannot judge lip sync, hair, natural acting, button placement, product claims, platform overlays or conversion. Review these separately. To inspect a passage in sync, make a 0.5× copy with `ffmpeg -i cut.mp4 -vf setpts=2*PTS -af atempo=0.5 -r 25 review-half.mp4` using the source rate.

### Opening-only comparison

Use a closed keyframe at the exact transition after which both edits should agree. If the encoder supports it, encode an alternate opening separately, retain the original audio and join the original frames starting at that keyframe. Preserve frame rate, time base, color, sample descriptions and decoding order. Test playback after muxing.

```sh
python3 scripts/compare_openings.py A.mp4 B.mp4 --same-from 44 --out pair.json
```

The example uses frame 44 at 25 fps, or 1.76 seconds. The command uses FFmpeg and FFprobe, compares decoded 24-bit audio, checks frame timing, pixel shape, orientation and color metadata, and hashes every decoded picture. Matching decoded frames can look different when the color matrix, primaries, transfer function or range differ. Different encodes of visually identical content may produce different hashes. Inspect any mismatches before describing the two versions as identical after the cut. If the experiment changes the image and the text layout, its effect concerns the opening treatment as a whole. Do not claim it isolates the presence of a person.

### Human pass

- At real speed, describe the problem after two seconds, then point to the source of every amount. Check the action before and after. Read the last screen without pausing. Confirm it opens the intended route.
- With sound, listen for missing syllables, abrupt noise-floor changes, music masking consonants and inconsistent voice across cuts. At half speed check mouth closures, hair and edges. Reject a frozen scalp, visible jaw sticker, doubling, or false expression. Compare to a previous cut with both versions at the same scale.
- On mute, check that overlay text and the picture together tell the story. Scrub around transitions for a one-frame error. Confirm numbers, category names, dates and arithmetic at full resolution.
- Deliver MP4s, captions, frame choices, posting copy, evidence notes, a comparison when useful and a short disclosure of unresolved tradeoffs. Keep references and private research separate from publishable media.

## After publication, if authorized

| Moment | Check | Decision |
|---|---|---|
| First hour | Playback, disclosure, caption, link and relevant search wording. Save real questions verbatim only with privacy protection | Correct errors. Never manufacture reactions, stuff keywords into comments or restart an upload solely for distribution |
| 24 hours | Earliest comparable hold, watched versus swiped where offered, first major drop and follow-up questions | Rewrite an unclear opening or remove a confusing delay |
| 72 hours | Retention at the product step and reveal, average watch time, completion and saves or shares if available | If exits cluster at a specific shot, test one simpler proof |
| 7 days | Qualified product questions, profile visits, observable clicks and attributed signups if actually measured | Compare within platform and age. A high view count with weak intent calls for a better use case or destination |

Keep the raw numerator and denominator for every rate. Missing data stays blank. Never sum cumulative snapshots. Separate organic and paid traffic, view definitions, account, audience, placement and creative. Do not infer signup attribution from profile visits. A new organic post is a directional test unless assignment and exposure are controlled. If paid work is later authorized, prepare an audience, budget limit, asset, destination and stop condition for review before any campaign write.
