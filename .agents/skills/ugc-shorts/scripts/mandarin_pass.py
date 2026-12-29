#!/usr/bin/env python3
"""Local Mandarin transcription and word alignment of a study_clips.py --audio inventory.

Run after checking footage and extracting the authorized audio. Requires local MLX
Qwen3-ASR and Qwen3-ForcedAligner directories on Apple silicon. No uploads.
"""

import argparse
import hashlib
import html
import json
import os
import re
import sys
from pathlib import Path


def expect(ok, reason):
    if not ok:
        raise ValueError(reason)


def stamp(seconds):
    t = round(seconds * 1000)
    return f"{t // 3600000:02d}:{t // 60000 % 60:02d}:{t // 1000 % 60:02d}.{t % 1000:03d}"


def digest(file):
    h = hashlib.sha256()
    with file.open("rb") as src:
        for chunk in iter(lambda: src.read(2**20), b""):
            h.update(chunk)
    return h.hexdigest()


def model_key(directory):
    """Distinguish installations without recording private filesystem paths in the cache."""
    root = directory.resolve()
    identity = hashlib.sha256(os.fsencode(root))
    # Hash once per run, including model changes made in place in these local MLX bundles.
    for file in sorted(root.iterdir()):
        if not file.name.startswith(".") and file.is_file():
            identity.update(b"\0" + os.fsencode(file.name) + b"\0" + digest(file).encode("ascii"))
    return identity.hexdigest()


def save(dst, payload):
    tmp = dst.with_suffix(dst.suffix + ".partial")
    tmp.write_text(
        payload
        if isinstance(payload, str)
        else json.dumps(payload, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    tmp.replace(dst)


def segment(items, raw, a, b):
    # Include punctuation retained in the original recognizer output.
    anchors = []
    last = 0
    for item in items:
        tok = item["text"].strip()
        if not tok:
            continue
        pos = raw.find(tok, last)
        if pos < 0:
            pos = raw.lower().find(tok.lower(), last)
        if pos < 0:
            continue
        anchors.append((pos, item["start"], item["end"]))
        last = pos + len(tok)
    if not anchors:
        return [{"start": a, "end": b, "text": raw, "approximate": True}]
    results = []
    i = 0
    length = len(anchors)
    while i < length:
        t0 = anchors[i][1]
        p = anchors[i][0] if i else 0
        choices = []
        for k in range(i + 1, min(i + 66, length) + 1):
            q = anchors[k][0] if k < length else len(raw)
            span = anchors[k - 1][2] - t0
            quote = raw[p:q].strip()
            terminal = quote[-1:] in "！？。!?"
            tentative = quote[-1:] in "、：；，,"
            if not (terminal or tentative or k == length or span >= 6):
                continue
            score = 2.8 * terminal + tentative + 0.25 * (k == length) - 0.56 * abs(4 - span)
            if k < length and anchors[-1][2] - anchors[k][1] < 1.2:
                score -= 3.7
            if span < 1.1:
                score -= 5
            if span > 6.2:
                score -= 1.8 * (span - 6.2)
            choices.append((score, k))
            if span > 7.3:
                break
        k = max(choices)[1] if choices else min(i + 40, length)
        q = anchors[k][0] if k < length else len(raw)
        opening = max(a, min(b, a + t0))
        stop = min(b, a + anchors[k - 1][2])
        results.append(
            {"start": round(opening, 3), "end": round(stop, 3), "text": raw[p:q].strip()}
        )
        i = k
    return results


def assemble(data, limit):
    rows = [dict(r) for r in data if r["text"].strip()]
    expect(rows, "No aligned speech. Review the audio and on-screen text separately.")
    for n, row in enumerate(rows):
        row["end"] = min(limit, row["end"], rows[n + 1]["start"] if n + 1 < len(rows) else limit)
        expect(
            0 <= row["start"] < row["end"] <= limit,
            "Overlapping or zero-duration alignment. Inspect this passage.",
        )
    vtt = "WEBVTT\n\n" + "".join(
        stamp(r["start"])
        + " --> "
        + stamp(r["end"])
        + "\n"
        + html.escape(r["text"], quote=False).replace("\n", " ")
        + "\n\n"
        for r in rows
    )
    text = "".join(stamp(r["start"]) + "  " + r["text"] + "\n" for r in rows)
    return rows, vtt, text


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("study", type=Path, help="Output of study_clips.py --audio")
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--asr", type=Path, required=True, help="Local Qwen3-ASR model directory")
    parser.add_argument(
        "--align", type=Path, required=True, help="Local Qwen3-ForcedAligner model directory"
    )
    args = parser.parse_args()
    os.umask(0o077)
    os.environ["HF_HUB_OFFLINE"] = "1"
    os.environ["TRANSFORMERS_OFFLINE"] = "1"
    expect(
        all((d / "config.json").is_file() for d in (args.asr, args.align)),
        "Supply both local MLX model directories.",
    )
    files = json.loads((args.study / "inventory.json").read_text(encoding="utf-8"))
    expect(not files["errors"], "Resolve collection errors first.")
    import mlx.core as mx
    import soundfile as sf
    from mlx_audio.stt import load

    args.out.mkdir(exist_ok=True, parents=True)
    asr_key = model_key(args.asr)
    align_key = model_key(args.align)
    paths = []
    for row in files["entries"]:
        name = f"{row['order']:02d}"
        wav = args.study / (name + ".wav")
        expect(wav.is_file() and row["audio"], "No speech track for " + name)
        info = sf.info(str(wav))
        expect(
            info.channels == 1
            and info.samplerate == 16000
            and abs(info.duration - row["lesson_s"]) < 0.12,
            "Check mono 16 kHz audio and duration for " + name,
        )
        raw = args.out / (name + ".asr.json")
        key = {
            "source_sha256": row["sha256"],
            "audio_sha256": digest(wav),
            "asr": asr_key,
            "align": align_key,
        }
        paths.append((name, wav, raw, key))
        if raw.exists():
            expect(
                json.loads(raw.read_text(encoding="utf-8"))["source"] == key,
                "Use a new output folder for different media or models.",
            )
        else:
            expect(
                not any(args.out.glob(name + ".*")),
                "Select a new output folder to preserve existing files.",
            )
    if any(not p.exists() for _, _, p, _ in paths):
        model = load(str(args.asr.resolve()))
        for name, wav, raw, key in paths:
            if raw.exists():
                continue
            x, sr = sf.read(str(wav), dtype="float32")
            result = model.generate(
                x,
                language="Chinese",
                max_tokens=512,
                batch_size=6,
                chunk_duration=21.0,
                min_chunk_duration=3,
                temperature=0.0,
            )
            parts = result.segments
            expect(
                parts and abs(parts[-1]["end"] - len(x) / sr) < 0.25,
                "Recognizer did not cover the full file for " + name,
            )
            save(raw, {"source": key, "segments": parts})
            print(name, "transcribed", len(parts), "audio blocks", flush=True)
            mx.clear_cache()
        del model
        mx.clear_cache()
    aligner = load(str(args.align.resolve()))
    for name, wav, raw, key in paths:
        parts = json.loads(raw.read_text(encoding="utf-8"))["segments"]
        x, sr = sf.read(str(wav), dtype="float32")
        if len(parts) > 1 and parts[-1]["end"] - parts[-1]["start"] < 1.65:
            tail = parts.pop()
            parts[-1]["text"] += tail["text"].strip()
            parts[-1]["end"] = tail["end"]
        phrases = []
        for p in parts:
            a, b = p["start"], p["end"]
            words = p["text"].strip()
            if not words:
                continue
            clip = x[round(a * sr) : round(b * sr)]
            anchors = aligner.generate(clip, text=words, language="Chinese").segments
            phrases.extend(segment(anchors, words, a, b))
            mx.clear_cache()
        rows, vtt, text = assemble(phrases, len(x) / sr)
        norm = lambda items: re.sub(r"\s", "", "".join(p["text"] for p in items))
        expect(norm(rows) == norm(parts), "Check for omitted words in " + name)
        save(args.out / (name + ".timing.json"), rows)
        save(args.out / (name + ".zh.vtt"), vtt)
        save(args.out / (name + ".txt"), text)
        rough = sum(bool(p.get("approximate")) for p in rows)
        print(
            name,
            len(rows),
            "passages,",
            rough,
            "approximate, first/last",
            stamp(rows[0]["start"]),
            stamp(rows[-1]["end"]),
            flush=True,
        )
    return 0


if __name__ == "__main__":
    sys.exit(main())
