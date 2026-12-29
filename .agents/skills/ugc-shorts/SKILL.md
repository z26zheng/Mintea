---
name: ugc-shorts
description: Turn a product, creator references or an existing cut into original vertical UGC-style videos for TikTok, YouTube Shorts or Reels. Use for natural presenter direction, lip sync, hair motion, app demos, variants and post analysis. Includes Mintea’s approved creative direction and eight Douyin lessons.
---

# UGC Shorts

Answer one question the viewer recognizes. Deliver playable cuts when asked for videos.

**For Mintea, start with the [approved do’s and don’ts](references/mintea.md).** Follow the Mintea-Launch examples for acting, the app demonstration and the official icon at the end of every short. When revising an existing cut, keep successful moments and fix the specific failure. If a face looks artificial, diagnose [hair, speech and body movement](references/production.md#review-a-performance) before changing the timing.

Use [the eight Douyin lessons](references/lessons.md) for creative development, [production and testing](references/production.md) for rendering, review or analytics, and [batch review](references/batch.md) for a saved collection. Run the local inventory check before extracting lessons from a collection.

## 1. Find the moment a decision changes

- Name one viewer, one situation and one decision. Write the useful thing they can take away even if they never try the product. Separately write what the product makes easier and the single next action a viewer could take.
- Collect evidence before scripting. Use supplied product materials, a real screen with fictional records, and an actual action and result. Verify current availability on the target surface. Recheck the visible labels, the sign of each entered amount and the result against the current product. Recapture outdated steps. Mark unclear claims and remove unsupported ones. Check the landing destination after redirects.
- Consider four sources for topics. Look for recent small-account outliers in the niche, relevant peers, the account's own repeatable wins and questions people currently ask. Keep dates, source links and sample limits. A saved collection teaches techniques. It cannot establish a current platform trend.
- For a reference, separate the first image and spoken line, what changes by two seconds, the first proof, the emotional turn, the answer and the question viewers care about. For a collection, enumerate and reconcile all visible IDs. Use a supported batch download of available media when requested. Analyze the full speech locally and inspect frames at openings, changes and conclusions. Do not transfer any reference audio, visual, identity, statistic or unverified claim into the ad.
- Draft three materially different openings. Show the evidence or a cost of misunderstanding it in the first frame. Read two seconds aloud. Cut generic introductions. A short spoken hesitation can work when the image and caption already establish the question. Choose a question, a visible contradiction or a result that the demonstration can repay. Preserve an actor's breath or dry reaction when it adds meaning.

## 2. Plan the edit in seconds

Use one row per beat with start, end, spoken words, picture, evidence, caption and sound. Give each line a job. Keep the voice conversational and easy to repeat.

1. Put a specific amount, object, pressure or choice on screen immediately. The visual should add information to the line.
2. Let the host react as a person in an ordinary place. Switch to an insert at the exact word that needs proof. Hold each readable amount long enough to check it.
3. Show the action and its consequence in the same visual coordinates when possible. Explain any exception or unchanged quantity that matters.
4. Let the resolution land. A reaction, a choice or an invitation to try one thing works. Keep one clear conversion path. For Mintea, always finish on the official icon. For another product, follow its brand brief.

Across three cuts, vary the underlying question, visual treatment and emotional turn. A series can share a promise and a recognizable ending without sharing the same opening.

## 3. Choose the performance and lock its timing

- Use original or permitted media and a real recording or an explicitly synthetic adult host. Never imply that generated hosts are actual customers. Keep disclosures readable. Keep private data out of captures.
- Start in the middle of a physical action. Give the person a reason to look away, respond or laugh. For a synthetic host, audition a continuous shot with dialogue and motion generated together. Compare it with a take driven by the exact final recording if one exists. Preserve the chosen voice, pauses, pronunciation and native frame cadence for visible speech.
- Use full face for connection, a split when comparing, a smaller presenter only if that leaves the evidence legible, and full screen for dense steps. A close-up, highlight or sound should indicate a change. Do not cover a necessary value, the lips, or platform controls. Check motion at the hairline, crown, tips and background. If a shot fails, fix it or cut to the relevant evidence.
- Export separate 9:16 MP4s with audio, timed captions, a useful cover frame and brief posting copy. Preserve prior releases. Avoid unauthorized posting, uploads, campaign changes or spend.

## 4. Check what actually rendered

The helper commands in this skill and its references use paths relative to the directory containing `SKILL.md`. Run them with Python 3.10+, NumPy, OpenCV, FFmpeg and FFprobe. Keep footage, transcripts and reports outside Git. The following example starts at the Mintea repository root. Replace the two input paths with your own files.

```sh
repo=$(git rev-parse --show-toplevel)
cd "$repo/.agents/skills/ugc-shorts"
python3 scripts/check_short.py /path/to/cut.mp4 \
  --srt /path/to/cut.en.srt --shots 0,0.8,1.92,4,7 \
  --icon "$repo/apps/mintea/assets/icon.png" --hold 1.48 \
  --out "$repo/.artifacts/ugc-shorts/review"
```

Use the actual intended hold for a different edit. See [production and testing](references/production.md#automated-pass) for how to interpret the report.

Listen to the exported audio. Check the first two seconds muted and with sound, each proof and its math, captions at phone size and final brand hold. Inspect movement around consonants, gaze, blinks, hair and hands at normal and half speed. Read both `failures` and `review` in the report. Review warnings can appear even when the command succeeds. Inspect the flagged frames manually. Check the last spoken sentence on its own, especially when it turns into a grin or laugh. A passing codec check proves nothing about acting or persuasion.

Show reviewers what changed with an old/new clip, timecoded examples or both. Keep measured changes distinct from projected audience response. Record a recurring correction as a reusable check, with an example of the failure it should catch.

## 5. Learn from one variable

For an opening-only test, export both finished versions and use `python3 scripts/compare_openings.py A.mp4 B.mp4 --same-from 44` with the actual first shared frame. Verify speech and visuals in addition to the file check. Before launch, name the primary measure and one possible failure. After authorized publishing, use the platform's own diagnostics at comparable ages. First-hour review is for accuracy and discoverability. If the opening loses viewers, vary just the opening. If they leave mid-demo, simplify the step at that timestamp. If they stay but do not act, check the product use case and destination. Retain uncertainty for small samples, missing retention, or absent attribution. Never seed fake engagement or promise a result.
