#!/usr/bin/env python3
"""Build a private, offline review index, contact sheets and optional mono speech tracks from a local video folder."""

import argparse
import csv
import hashlib
import json
import subprocess as sp
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import cv2
import numpy as np

cv2.setNumThreads(1)


def inspect(job):
    slot, file, out, audio = job
    key = f"{slot:02d}"
    notes = []
    db = file.with_suffix(".json")
    meta = json.loads(db.read_text(encoding="utf-8")) if db.exists() else {}
    header = json.loads(
        sp.check_output(
            ["ffprobe", "-v", "error", "-show_streams", "-show_format", "-of", "json", str(file)]
        )
    )
    v = next(s for s in header["streams"] if s["codec_type"] == "video")
    has_audio = any(s["codec_type"] == "audio" for s in header["streams"])
    duration = float(header["format"].get("duration", v.get("duration", 0)))
    seconds = float(meta.get("content_s", duration))
    if not 0 < seconds <= duration + 0.05:
        raise ValueError("Invalid content_s for " + file.name)
    # Require a complete decode even if the final seconds are a platform bumper.
    cmd = [
        "ffmpeg",
        "-v",
        "error",
        "-nostdin",
        "-xerror",
        "-threads",
        "2",
        "-i",
        str(file),
        "-map",
        "0:v:0",
        "-map",
        "0:a:0?",
        "-f",
        "null",
        "-",
    ]
    if has_audio and audio:
        cmd += [
            "-map",
            "0:a:0",
            "-t",
            str(seconds),
            "-ar",
            "16000",
            "-ac",
            "1",
            "-c:a",
            "pcm_s16le",
            "-y",
            str(out / (key + ".wav")),
        ]
    sp.run(cmd, check=True)
    if not has_audio:
        notes.append("No audio stream. Check for text-led or silent material.")
    h, w = int(v["height"]), int(v["width"])
    tw = 204 if h > w else 336
    th = round(tw * h / w)
    cols = 4 if h > w else 3
    total = cols * 4
    if seconds < 6:
        times = np.linspace(0, max(0, seconds - 0.13), total)
    else:
        times = np.r_[
            0, 0.72, 1.88, 3.2, np.linspace(min(5.1, seconds * 0.72), seconds - 0.45, total - 4)
        ]
    cap = cv2.VideoCapture(str(file))
    if not cap.isOpened():
        raise ValueError("Cannot decode " + file.name)
    prev = None
    next_t = 0
    last_change = -1
    events = []
    shots = []
    picked = []
    while True:
        if not cap.grab():
            break
        t = cap.get(cv2.CAP_PROP_POS_MSEC) / 1000
        if t >= seconds:
            break
        want = len(shots) < len(times) and t >= times[len(shots)] - 0.0001
        if t < next_t and not want:
            continue
        ok, im = cap.retrieve()
        if not ok:
            raise ValueError("Cannot sample " + file.name)
        if t >= next_t:
            small = cv2.resize(im, (64, 64), interpolation=cv2.INTER_AREA)
            if prev is not None:
                change = float(cv2.absdiff(small, prev).mean())
                if change > 27 and t - last_change > 0.44:
                    events.append(round(t, 2))
                    last_change = t
            prev = small
            next_t = t + 0.15
        if want:
            pic = cv2.resize(im, (tw, th), interpolation=cv2.INTER_AREA)
            card = cv2.copyMakeBorder(pic, 0, 25, 0, 4, cv2.BORDER_CONSTANT, value=(22, 23, 21))
            cv2.putText(
                card,
                f"{int(t // 60):02d}:{t % 60:05.2f}",
                (8, th + 17),
                cv2.FONT_HERSHEY_SIMPLEX,
                0.48,
                (225, 238, 232),
                1,
                cv2.LINE_AA,
            )
            shots.append(card)
            picked.append(round(t, 3))
    cap.release()
    if len(shots) < 2:
        raise ValueError("Check video timestamps in " + file.name)
    if len(shots) < len(times):
        notes.append("Not enough distinct timestamps to fill sheet.")
    shots.extend([np.zeros_like(shots[0])] * (-len(shots) % cols))
    page = np.vstack([np.hstack(shots[i : i + cols]) for i in range(0, len(shots), cols)])
    if not cv2.imwrite(str(out / (key + ".jpg")), page, [1, 94]):
        raise OSError("Could not write sheet")
    sha = hashlib.sha256()
    with file.open("rb") as inp:
        for block in iter(lambda: inp.read(1024**2), b""):
            sha.update(block)
    row = {
        "order": slot,
        "file": file.name,
        "id": str(meta.get("id", "")),
        "creator": str(meta.get("creator", "")),
        "duration_s": round(duration, 3),
        "lesson_s": round(seconds, 3),
        "audio": has_audio,
        "decoded": True,
        "sha256": sha.hexdigest(),
        "screenshot_times": picked,
        "large_change_candidates": events,
        "inspect": notes,
    }
    (out / (key + ".json")).write_text(
        json.dumps(row, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    return row


def safe(s):
    return "'" + s if s.lstrip().startswith(("=", "+", "-", "@")) else s


def main():
    pp = argparse.ArgumentParser(description=__doc__)
    pp.add_argument("folder", type=Path)
    pp.add_argument("--out", type=Path, required=True)
    pp.add_argument(
        "--audio",
        action="store_true",
        help="Prepare 16 kHz WAV for a permitted local transcription pass",
    )
    pp.add_argument(
        "--ids",
        type=Path,
        help="Expected video IDs, one per line. Each local video must have corresponding JSON metadata.",
    )
    pp.add_argument("--expected", type=int, help="Expected number of entries in the collection")
    pp.add_argument("--jobs", type=int, default=2, choices=[1, 2, 3, 4])
    args = pp.parse_args()
    if not args.folder.is_dir():
        raise SystemExit("Missing source folder")
    files = sorted(
        [
            p
            for p in args.folder.iterdir()
            if p.is_file() and p.suffix.lower() in {".mp4", ".m4v", ".mov", ".mkv", ".webm"}
        ]
    )
    if not files:
        raise SystemExit("No supported videos.")
    if args.out.resolve() == args.folder.resolve():
        raise SystemExit("Use a separate output folder.")
    args.out.mkdir(exist_ok=True, parents=True)
    if any(args.out.iterdir()):
        raise SystemExit("Select a fresh folder so prior evidence is preserved.")
    with ThreadPoolExecutor(max_workers=args.jobs) as pool:
        rows = list(
            pool.map(inspect, [(i, p, args.out, args.audio) for i, p in enumerate(files, 1)])
        )
    ids = [d["id"] for d in rows if d["id"]]
    errors = []
    if args.expected is not None and args.expected != len(rows):
        errors.append("File count differs from expected count")
    if len({x["sha256"] for x in rows}) < len(rows):
        errors.append("Repeated file content")
    if len(set(ids)) != len(ids):
        errors.append("Repeated video ID")
    if args.ids:
        expected = [
            x.strip() for x in args.ids.read_text(encoding="utf-8-sig").splitlines() if x.strip()
        ]
        if ids != expected or len(expected) != len(rows):
            errors.append("Video IDs or their order differ from inventory")
    with (args.out / "study.csv").open("w", encoding="utf-8-sig", newline="") as f:
        w = csv.writer(f)
        w.writerow(
            [
                "order",
                "file",
                "creator",
                "source_id",
                "seconds",
                "first image",
                "spoken question",
                "first proof",
                "turn",
                "ending",
                "what to borrow",
                "what to leave out",
            ]
        )
        for r in rows:
            w.writerow(
                [
                    r["order"],
                    safe(r["file"]),
                    safe(r["creator"]),
                    "id " + safe(r["id"]) if r["id"] else "",
                    r["lesson_s"],
                ]
                + [""] * 7
            )
    summary = {
        "clips": len(rows),
        "lesson_seconds": round(sum(x["lesson_s"] for x in rows), 3),
        "identified": len(ids),
        "errors": errors,
        "entries": rows,
    }
    (args.out / "inventory.json").write_text(
        json.dumps(summary, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    print(json.dumps({k: q for k, q in summary.items() if k != "entries"}))
    return int(bool(errors))


if __name__ == "__main__":
    sys.exit(main())
