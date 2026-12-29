#!/usr/bin/env python3
"""Offline export review. A pass covers media integrity, never creativity or consent."""

import argparse
import json
import math
import re
import subprocess as sp
import sys
from fractions import Fraction
from pathlib import Path


def probe(src, *args):
    return json.loads(sp.check_output(["ffprobe", "-v", "error", *args, "-of", "json", str(src)]))


def check_display_aspect(stream, failures, review):
    """Calculate playback geometry from the coded size, pixel shape and rotation."""
    sample = stream.get("sample_aspect_ratio")
    display = stream.get("display_aspect_ratio")
    unknown = (None, "", "N/A", "0:1")
    try:
        aspect = Fraction(stream["width"], stream["height"])
        if sample not in unknown:
            aspect *= Fraction(sample.replace(":", "/"))
        elif display not in unknown:
            aspect = Fraction(display.replace(":", "/"))
        else:
            review.append("Unknown pixel shape. Check playback assuming square pixels.")
        if aspect <= 0:
            raise ValueError("Invalid display aspect")

        rotation = next(
            (side["rotation"] for side in stream.get("side_data_list", []) if "rotation" in side),
            stream.get("tags", {}).get("rotate", 0),
        )
        angle = float(rotation) % 360
        if angle in (90, 270):
            aspect = 1 / aspect
        elif angle not in (0, 180):
            raise ValueError("Non-orthogonal rotation")
    except (ValueError, ZeroDivisionError, TypeError, AttributeError):
        failures.append("Invalid display aspect or unsupported rotation")
        return None

    if abs(aspect - Fraction(9, 16)) > 0.001:
        failures.append("Display aspect is not 9:16")
    return f"{aspect.numerator}:{aspect.denominator}"


def stamp(t):
    h, m, s, f = map(int, re.split("[:,.]", t))
    if m >= 60 or s >= 60:
        raise ValueError(t)
    return h * 3600 + m * 60 + s + f / 1000


def check_srt(path, dur, fail, warn):
    blocks = re.split(r"\n[ \t]*\n", path.read_text(encoding="utf-8-sig").strip())
    prev = 0
    for i, part in enumerate(blocks, 1):
        try:
            lines = part.splitlines()
            if len(lines) < 3 or int(lines[0]) != i:
                raise ValueError("Missing caption text or unexpected cue number")
            x, y = re.fullmatch(
                r"(\d\d:\d\d:\d\d[.,]\d{3}) --> (\d\d:\d\d:\d\d[.,]\d{3})", lines[1]
            ).groups()
            a, b = stamp(x), stamp(y)
            if not prev <= a < b <= dur + 0.008:
                fail.append(f"Caption timing {i}")
            if len(lines) > 4 or max(map(len, lines[2:])) > 38:
                warn.append(f"Long caption {i}")
            if len(" ".join(lines[2:])) / (max(0.01, b - a)) > 24:
                warn.append(f"Read quickly at caption {i}")
            prev = b
        except (ValueError, IndexError, AttributeError):
            fail.append(f"Invalid cue {i}")
    return {"count": len(blocks), "end": prev}


def icon_fit(frame, icon):
    import cv2

    w = frame.shape[1]
    top = (-1, None, None)
    for side in range(int(w * 0.12), int(w * 0.57), 2):
        small = cv2.resize(icon, (side, side), interpolation=cv2.INTER_AREA)
        m = round(side * 0.15)
        sample = small[m:-m, m:-m]
        _, score, _, point = cv2.minMaxLoc(cv2.matchTemplate(frame, sample, cv2.TM_CCOEFF_NORMED))
        if score > top[0]:
            top = (score, side, point)
    return {
        "score": round(top[0], 4),
        "estimated_width_fraction": round(top[1] / w, 3),
        "location_in_review": top[2],
    }


def main():
    import cv2
    import numpy as np

    cv2.setNumThreads(2)
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("video", type=Path)
    p.add_argument("--out", type=Path, default=Path("review"))
    p.add_argument("--srt", type=Path)
    p.add_argument("--icon", type=Path)
    p.add_argument("--shots", default="0,.8,1.96,4,7,10")
    p.add_argument(
        "--hold",
        type=float,
        default=1.0,
        help="Minimum tail interval containing the icon, in seconds",
    )
    args = p.parse_args()
    if not math.isfinite(args.hold) or args.hold <= 0:
        p.error("--hold must be a positive duration in seconds.")
    src = args.video
    out = args.out
    out.mkdir(exist_ok=True, parents=True)
    fail, flags = [], []
    data = probe(src, "-show_streams")
    video, audio = (
        [s for s in data["streams"] if s["codec_type"] == k] for k in ("video", "audio")
    )
    if len(video) != 1 or len(audio) != 1:
        raise SystemExit("Exactly one video and one audio stream expected")
    v, a = video[0], audio[0]
    try:
        fps = float(Fraction(v["avg_frame_rate"]))
    except (KeyError, ValueError, ZeroDivisionError) as error:
        raise SystemExit("Missing or invalid video frame rate") from error
    w, h = v["width"], v["height"]
    times = [
        float(f["best_effort_timestamp_time"])
        for f in probe(
            src,
            "-select_streams",
            "v:0",
            "-show_frames",
            "-show_entries",
            "frame=best_effort_timestamp_time",
        )["frames"]
    ]
    if not times or fps < 1:
        raise SystemExit("No timed video stream")
    dur = len(times) / fps
    if args.icon and args.hold > dur:
        p.error("The requested icon hold exceeds the video duration.")
    hold = max(0, len(times) - math.ceil(args.hold * fps - 1e-9))
    if (w, h) != (1080, 1920):
        flags.append("Check delivery resolution")
    display_aspect = check_display_aspect(v, fail, flags)
    if v["codec_name"] != "h264" or v.get("pix_fmt") != "yuv420p" or a["codec_name"] != "aac":
        flags.append("Review platform codec support")
    color = {
        key: v.get(key)
        for key in ("color_space", "color_primaries", "color_transfer", "color_range")
    }
    missing = [
        key
        for key, value in color.items()
        if value in (None, "", "unknown", "unspecified", "reserved")
    ]
    if missing:
        flags.append("Review missing display metadata: " + ", ".join(missing))
    if (
        abs(float(a["duration"]) - dur) > 1 / fps
        or abs(float(a.get("start_time", 0)) - times[0]) > 1 / fps
    ):
        fail.append("Audio and video timing differ by over one frame")
    if np.max(np.abs(np.array(times) - np.arange(len(times)) / fps)) > 0.002:
        flags.append("Unexpected cadence or initial PTS")
    log = sp.run(
        [
            "ffmpeg",
            "-nostdin",
            "-xerror",
            "-hide_banner",
            "-nostats",
            "-i",
            str(src),
            "-af",
            "loudnorm=I=-16:TP=-1:LRA=9:print_format=json",
            "-f",
            "null",
            "-",
        ],
        capture_output=True,
        text=True,
        check=True,
    ).stderr
    q = json.loads(re.findall(r'\{[^{}]*"input_i"[^{}]*\}', log)[-1])
    loud, peak = float(q["input_i"]), float(q["input_tp"])
    if not math.isfinite(loud) or loud < -40:
        fail.append("Silent or nearly silent audio")
    elif not -20 <= loud <= -12 or peak > -0.8:
        flags.append("Check loudness/peak")
    snaps = sorted(
        set(
            [round(float(k) * fps) for k in args.shots.split(",") if k and 0 <= float(k) < dur]
            + [len(times) - 1, hold]
        )
    )
    video = cv2.VideoCapture(str(src))
    if not video.isOpened():
        raise SystemExit("Could not open video")
    stills = []
    dark = []
    freezes = []
    single = []
    last = None
    before = None
    counter = 0
    d0 = 0.0
    begin = 0
    icon = cv2.imread(str(args.icon)) if args.icon else None
    if args.icon and icon is None:
        raise SystemExit("Cannot read icon")
    tail = []
    while True:
        ok, img = video.read()
        if not ok:
            break
        j = counter
        counter += 1
        if j in snaps or (icon is not None and j >= hold):
            thumb = cv2.resize(img, (243, 432), interpolation=cv2.INTER_AREA)
            if icon is not None and j >= hold:
                tail.append(thumb)
            if j in snaps:
                card = cv2.copyMakeBorder(
                    thumb, 0, 24, 0, 3, cv2.BORDER_CONSTANT, value=(25, 25, 25)
                )
                cv2.putText(
                    card,
                    "%.2f s" % (j / fps),
                    (8, 17 + 432),
                    cv2.FONT_HERSHEY_SIMPLEX,
                    0.5,
                    (255, 255, 255),
                    1,
                    cv2.LINE_AA,
                )
                stills.append(card)
        small = cv2.resize(img, (90, 160), interpolation=cv2.INTER_AREA)
        if small.mean() < 6 and np.percentile(small, 98) < 20:
            dark.append(j)
        if last is not None:
            d = float(cv2.absdiff(small, last).mean())
            if d > 0.15:
                if j - begin >= fps * 0.56:
                    freezes.append([begin, j - 1])
                begin = j
            if (
                before is not None
                and min(d0, d) > 28
                and float(cv2.absdiff(small, before).mean()) < 10
            ):
                single.append(j - 1)
            d0 = d
        before, last = last, small
    video.release()
    if counter - begin >= fps * 0.56:
        freezes.append([begin, counter - 1])
    if len(times) != counter:
        fail.append("Decode count mismatch")
    if dark:
        flags.append("Inspect near-black frames")
    if single:
        flags.append("Inspect possible one-frame cuts")
    if any(start < hold - fps * 0.65 for start, end in freezes):
        flags.append("Inspect possible static intervals")
    res = {
        "file": src.name,
        "size": [w, h],
        "sample_aspect_ratio": v.get("sample_aspect_ratio"),
        "display_aspect_ratio": display_aspect,
        "fps": round(fps, 5),
        "frames": counter,
        "duration_s": round(dur, 4),
        "formats": [
            v["codec_name"],
            v["pix_fmt"],
            v.get("color_space"),
            a["codec_name"],
            a["sample_rate"],
            a["channels"],
        ],
        "lufs": q["input_i"],
        "true_peak_dbtp": q["input_tp"],
        "near_black_frames": dark,
        "one_frame_candidates": single,
        "still_intervals": freezes,
        "failures": fail,
        "review": flags,
    }
    res["color"] = color
    if args.srt:
        res["srt"] = check_srt(args.srt, dur, fail, flags)
    if icon is not None:
        if not tail:
            fail.append("No closing frames")
        else:
            ref = icon_fit(tail[-1], icon)
            s = round(ref["estimated_width_fraction"] * tail[-1].shape[1])
            m = round(s * 0.15)
            x, y = ref["location_in_review"]
            t = s - 2 * m
            patch = cv2.resize(icon, (s, s), interpolation=cv2.INTER_AREA)[m:-m, m:-m]
            score = [
                float(cv2.matchTemplate(f[y : y + t, x : x + t], patch, cv2.TM_CCOEFF_NORMED)[0, 0])
                for f in tail
            ]
            res["end_icon"] = {
                **ref,
                "frames_checked": len(tail),
                "min_score": round(min(score), 4),
            }
            if ref["score"] < 0.75:
                fail.append("No reliable final icon match")
            if min(score) < 0.72:
                flags.append("Inspect moving, missing or short icon hold")
    if stills:
        cols = min(4, len(stills))
        stills.extend([np.zeros_like(stills[0])] * (-len(stills) % cols))
        sheet = np.vstack([np.hstack(stills[i : i + cols]) for i in range(0, len(stills), cols)])
        if not cv2.imwrite(str(out / (src.stem + ".jpg")), sheet, [cv2.IMWRITE_JPEG_QUALITY, 95]):
            raise OSError("Could not write review sheet")
    (out / (src.stem + ".json")).write_text(json.dumps(res, ensure_ascii=False, indent=2) + "\n")
    print(json.dumps(res, ensure_ascii=False))
    return int(bool(fail))


if __name__ == "__main__":
    sys.exit(main())
