#!/usr/bin/env python3
"""Pair decoded video frames with detail crops and the corresponding sound for a human reviewer."""

import argparse
import json
import math
import subprocess as sp
from pathlib import Path

import cv2
import numpy as np


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("video", type=Path)
    p.add_argument("--seconds", type=float, nargs=2, metavar=("START", "STOP"), required=True)
    p.add_argument(
        "--region",
        type=float,
        nargs=4,
        metavar=("LEFT", "TOP", "RIGHT", "BOTTOM"),
        required=True,
        help="Detail crop in fractions of the full image, measured from the top left.",
    )
    p.add_argument("--count", type=int, default=12)
    p.add_argument("--out", type=Path, default=Path("review"))
    a = p.parse_args()
    x0, y0, x1, y1 = a.region
    if not (0 <= x0 < x1 <= 1 and 0 <= y0 < y1 <= 1 and 2 <= a.count <= 36):
        p.error("Use an ordered crop within [0, 1] and a count between 2 and 36.")
    start, stop = a.seconds
    if not (0 <= start < stop < math.inf):
        p.error("Use positive clip times with stop later than start.")
    path = str(a.video.resolve())

    def probe(*flags):
        return json.loads(sp.check_output(["ffprobe", "-v", "error", *flags, "-of", "json", path]))

    frames = probe(
        "-select_streams",
        "v:0",
        "-show_frames",
        "-show_entries",
        "frame=best_effort_timestamp_time",
    )["frames"]
    ts = np.asarray([float(f["best_effort_timestamp_time"]) for f in frames])
    if not len(ts):
        p.error("No video frames.")
    origin = ts[0]
    ts -= origin
    ids = np.flatnonzero((ts >= start - 1e-5) & (ts < stop - 1e-5))
    if len(ids) < 2:
        p.error("Choose a span containing at least two frames.")
    ids = ids[np.rint(np.linspace(0, len(ids) - 1, min(len(ids), a.count))).astype(int)]
    rate = 16000
    tracks = probe(
        "-select_streams", "a:0", "-show_streams", "-show_entries", "stream=start_time"
    ).get("streams", [])
    if tracks:
        lead = float(tracks[0].get("start_time", origin)) - origin
        pcm = np.frombuffer(
            sp.check_output(
                [
                    "ffmpeg",
                    "-v",
                    "error",
                    "-i",
                    path,
                    "-map",
                    "0:a:0",
                    "-ac",
                    "1",
                    "-ar",
                    str(rate),
                    "-f",
                    "f32le",
                    "-",
                ]
            ),
            "<f4",
        )
    else:
        lead = 0
        pcm = np.empty(0, "float32")
    scale = max(0.001, float(np.max(np.abs(pcm))) if len(pcm) else 1)
    canvas = np.full((math.ceil(len(ids) / 4) * 320, 4 * 368, 3), (24, 22, 22), dtype="uint8")

    def put(img, x, y, w, h):
        k = min(w / img.shape[1], h / img.shape[0])
        tw, th = max(1, round(k * img.shape[1])), max(1, round(k * img.shape[0]))
        u = x + (w - tw) // 2
        v = y + (h - th) // 2
        canvas[v : v + th, u : u + tw] = cv2.resize(
            img, (tw, th), interpolation=cv2.INTER_AREA if k < 1 else cv2.INTER_CUBIC
        )

    def label(txt, x, y):
        cv2.putText(
            canvas, txt, (x, y), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (233, 238, 239), 1, cv2.LINE_AA
        )

    cap = cv2.VideoCapture(path)
    try:
        for m, i in enumerate(ids):
            while cap.get(cv2.CAP_PROP_POS_FRAMES) < i:
                if not cap.grab():
                    raise ValueError("Video decoder stopped early.")
            ok, pix = cap.read()
            if not ok:
                raise ValueError("Unable to decode frame " + str(i))
            h, w = pix.shape[:2]
            left, right, top, bottom = (
                int(x0 * w),
                math.ceil(x1 * w),
                int(y0 * h),
                math.ceil(y1 * h),
            )
            u, v = m % 4 * 368, m // 4 * 320
            put(pix, u + 3, v + 4, 154, 280)
            put(pix[top:bottom, left:right], u + 163, v + 4, 198, 188)
            label(f"{ts[i]:.3f}s  frame {i}", u + 6, v + 304)
            if len(pcm):
                pos = round((ts[i] - lead) * rate)
                # Half a second, centered at the frame's presentation time.
                q = np.zeros(8000)
                lo = max(0, pos - 4000)
                hi = min(len(pcm), pos + 4000)
                if hi > lo:
                    q[lo - pos + 4000 : hi - pos + 4000] = pcm[lo:hi]
                peaks = np.max(abs(q.reshape(200, 40)), axis=1)
                center = (u + 262, v + 238)
                cv2.line(canvas, (u + 162, v + 238), (u + 361, v + 238), (83, 81, 77), 1)
                for column, val in enumerate(peaks):
                    r = round(36 * np.sqrt(val / scale))
                    if r:
                        cv2.line(
                            canvas,
                            (u + 162 + column, v + 238 - r),
                            (u + 162 + column, v + 238 + r),
                            (169, 213, 116),
                            1,
                        )
                cv2.line(canvas, (center[0], v + 200), (center[0], v + 276), (111, 144, 255), 2)
                label("audio  +/- 250 ms", u + 173, v + 304)
            else:
                label("silent video", u + 173, v + 304)
    finally:
        cap.release()
    a.out.mkdir(parents=True, exist_ok=True)
    dest = a.out / (a.video.stem + f"-{ids[0]}-{ids[-1]}-crop{int(1000 * x0)}-{int(1000 * y0)}.jpg")
    if not cv2.imwrite(str(dest), canvas, [cv2.IMWRITE_JPEG_QUALITY, 94]):
        raise OSError(str(dest))
    print(dest)


if __name__ == "__main__":
    main()
