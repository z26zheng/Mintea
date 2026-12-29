#!/usr/bin/env python3
"""Compare decoded A/B openings, audio, frame timing and the shared tail. Offline, Python standard library + FFmpeg."""

import argparse
import json
import subprocess
import sys
from fractions import Fraction
from pathlib import Path


def run(cmd):
    return subprocess.check_output(cmd, stderr=None)


def probe(path):
    p = json.loads(run(["ffprobe", "-v", "error", "-show_streams", "-of", "json", str(path)]))
    v = next(s for s in p["streams"] if s["codec_type"] == "video")
    a = next(s for s in p["streams"] if s["codec_type"] == "audio")
    return (
        [
            v.get(k)
            for k in (
                "width",
                "height",
                "pix_fmt",
                "avg_frame_rate",
                "start_time",
                "duration",
                "color_space",
                "color_primaries",
                "color_transfer",
                "color_range",
                "sample_aspect_ratio",
                "display_aspect_ratio",
            )
        ]
        + [
            v.get("tags", {}).get("rotate"),
            [
                data
                for data in v.get("side_data_list", [])
                if data.get("side_data_type") == "Display Matrix"
            ],
        ]
        + [a.get(k) for k in ("sample_rate", "channels", "start_time", "duration")]
    )


def audio(path, copy):
    out = run(
        [
            "ffmpeg",
            "-v",
            "error",
            "-nostdin",
            "-xerror",
            "-i",
            str(path),
            "-map",
            "0:a:0",
            "-c:a",
            "copy" if copy else "pcm_s24le",
            "-f",
            "hash",
            "-hash",
            "sha256",
            "-",
        ]
    )
    return out.decode().strip().split("=")[-1]


def frames(path):
    out = (
        run(
            [
                "ffmpeg",
                "-v",
                "error",
                "-nostdin",
                "-xerror",
                "-i",
                str(path),
                "-map",
                "0:v:0",
                "-fps_mode",
                "passthrough",
                "-f",
                "framehash",
                "-hash",
                "sha256",
                "-",
            ]
        )
        .decode()
        .splitlines()
    )
    return [tuple(q.strip() for q in row.split(",")) for row in out if row and row[0] != "#"]


def main():
    pp = argparse.ArgumentParser(description=__doc__)
    pp.add_argument("a", type=Path)
    pp.add_argument("b", type=Path)
    pp.add_argument(
        "--same-from", type=int, required=True, help="First shared picture frame, zero-based"
    )
    pp.add_argument("--out", type=Path)
    args = pp.parse_args()
    aa, bb = probe(args.a), probe(args.b)
    f, g = frames(args.a), frames(args.b)
    at = args.same_from
    if at < 1 or at >= min(len(f), len(g)):
        raise SystemExit("Choose a first shared frame inside both videos.")
    early = sum(a[-1] != b[-1] for a, b in zip(f[:at], g[:at]))
    late = [j for j in range(at, min(len(f), len(g))) if f[j][-1] != g[j][-1]]
    pcm = audio(args.a, False) == audio(args.b, False)
    encoded = audio(args.a, True) == audio(args.b, True)
    reasons = []
    if aa != bb:
        reasons.append("Media properties differ")
    if len(f) != len(g):
        reasons.append("Decoded frame counts differ")
    if any(a[1:4] != b[1:4] for a, b in zip(f, g)):
        reasons.append("Picture timing differs")
    if not early:
        reasons.append("Openings match")
    if not pcm:
        reasons.append("Decoded sound differs")
    if late:
        reasons.append(
            "Some shared frames differ. Inspect for an actual edit or re-encoding effects."
        )
    res = {
        "a": args.a.name,
        "b": args.b.name,
        "same_from_frame": at,
        "same_from_s": round(float(at / Fraction(aa[3])), 4),
        "opening_frames_different": early,
        "shared_frames_compared": min(len(f), len(g)) - at,
        "shared_frames_different": len(late),
        "first_differences": late[:8],
        "encoded_audio_matches": encoded,
        "decoded_pcm_matches": pcm,
        "failures": reasons,
    }
    txt = json.dumps(res, ensure_ascii=False, indent=2)
    if args.out:
        args.out.parent.mkdir(exist_ok=True, parents=True)
        args.out.write_text(txt + "\n", encoding="utf-8")
    print(txt)
    return int(bool(reasons))


if __name__ == "__main__":
    sys.exit(main())
