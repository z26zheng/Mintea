# Analyze the whole reference set

Keep all inputs and results in a private working directory outside the repository. The commands below assume `scripts/` points to the helpers bundled with this skill. Use the absolute path to the helpers if you run them from another directory.

1. Enumerate the selected folder and keep its visible count, titles and IDs in that order. Separate the selected folder from likes, recommendations and other saved items. Check that the last loaded item agrees with the count.
2. Prefer an authorized batch export or an available public download for material the user asks to save. Verify the source ID and the file type. Keep originals private and watermarks intact. Do not collect session cookies or store expiring media URLs in a deliverable. If a source is unavailable, record its ID and the actual limitation. Never call a partial review complete.

For a requested Douyin download, put only the permitted public video IDs in `expected-ids.txt`, one per line. Both the collector and the offline inventory accept the same list of numeric IDs or canonical Douyin video links. It uses the public watermarked share, two workers by default, Python 3.10+, Requests and FFprobe. It never asks for a browser profile. Repeating the command verifies earlier files and only requests missing items.

```sh
python3 scripts/collect_douyin.py expected-ids.txt --out clips
python3 scripts/collect_douyin.py expected-ids.txt --out clips --verify-only
```

Do not use this to bypass a viewing or download restriction. A nonzero exit means some items need attention. Keep the short list of problems and continue with available material. A creator-provided file or a permitted export can fill a gap. The public share format may change. Never publish source files or remove watermarks.

3. For files already local, use the bundled offline reader. It needs Python 3.10+, FFmpeg, FFprobe, NumPy and OpenCV. Put each clip in a folder under a zero-padded numbered filename. If available, place a same-stem JSON record alongside it with string `id`, `creator` and numeric `content_s` for the spoken section. IDs that exceed JavaScript's safe integer range must stay strings. Give `--ids` a file of IDs in the expected order.

```sh
python3 scripts/study_clips.py clips --out study-001 --expected 8 --ids expected-ids.txt --audio
```

Choose a new folder for every audit. The script checks the entire audio and video streams for decode errors. It also checks duplicate content, counts and IDs, makes timestamped sheets, writes a study CSV and, with `--audio`, prepares mono speech WAVs. Inspect originals around the large-change candidates. They can include abrupt camera moves and miss subtle changes. The contact sheet alone does not reveal the spoken argument.

4. Transcribe the complete speech in the original language with a permitted local recognizer. Check that the end of each transcript is near the actual end of speech. Use a local forced aligner for navigable phrases when available. Verify tool names, numbers and ambiguous words against on-screen captions and the audio. Mark uncertain names as such. Keep private recordings and raw transcripts separate from publishable exports.

On Apple silicon with local Qwen3-ASR and Qwen3-ForcedAligner weights, the optional offline helper writes private transcript JSON, readable text and WebVTT. The original run used MLX Audio 0.6.12, MLX 0.33.0, SoundFile 0.14.0, a 1.7B ASR model and a 0.6B aligner. Pass model directories already available on the machine. The helper fingerprints the resolved directories and their top-level files once per run. Start a fresh output folder when changing models or using a cache created by an earlier helper version. The release contains no model weights. Avoid overlapping this step with another large GPU job.

```sh
python3 scripts/mandarin_pass.py study-001 --out transcript-001 --asr /path/to/asr --align /path/to/align
```

Review each item's first and last cue, any passage marked approximate and any unclear terms. Silence at either end may be deliberate. If alignment fails, keep the raw segments and resolve a specific timing error before claiming phrase coverage.

5. For each item, write the first visible event, opening sentence in your own words, first proof, most important teaching, emotional or logical turn, closing request and one specific change this suggests for the product. Add the time of at least one useful example. Identify unsupported promises and tactics to exclude.
6. Separate claims about what the creator did from claims about what caused the result. A curated list of tutorials illustrates specific techniques. Use separate, dated platform observations for audience hypotheses. Keep denominators, sample selection and uncertainty visible.
7. Convert general advice into a production rule, an exception and a way to verify it. For example, a face can add a reaction. A small screen capture can become unreadable beside a face. Use a dedicated proof shot, then preview at phone size and check that the amount and action can be identified without pausing.
8. Tell the user what changed between the earlier cut and the new one. List the places in the video that demonstrate the change. Provide an editable launch plan, a next experiment and the actual files.
