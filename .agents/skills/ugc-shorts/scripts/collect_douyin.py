#!/usr/bin/env python3
"""Batch-save permitted, public, watermarked videos from a list of Douyin share IDs.

Only use this for a collection the user asked to download. Keep source media private.
A missing public share or a download restriction is a stop for that item.
Use --verify-only to reconcile an existing collection without making network requests.
"""

import argparse
import hashlib
import json
import math
import os
import re
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import urljoin, urlparse


def read_inventory(path):
    """Map canonical Douyin links to string IDs and preserve other local identifiers."""
    ids = []
    for line in path.read_text(encoding="utf-8-sig").splitlines():
        line = line.strip()
        if not line:
            continue
        m = re.fullmatch(
            r"(?:https://(?:www\.)?douyin\.com/video/|https://www\.iesdouyin\.com/share/video/)([0-9]{12,24})/?(?:\?[^ ]*)?",
            line,
        )
        ids.append(m.group(1) if m else line)
    return ids


def read_ids(path):
    ids = read_inventory(path)
    if any(not re.fullmatch(r"[0-9]{12,24}", value) for value in ids):
        raise SystemExit("Use one canonical Douyin video link or numeric ID per line.")
    if not ids or len(set(ids)) != len(ids):
        raise SystemExit("Provide a nonempty list of distinct video IDs in collection order.")
    return ids


def require(test, why):
    if not test:
        raise ValueError(why)


def public_host(url):
    u = urlparse(url)
    host = (u.hostname or "").lower()
    suffixes = (
        "douyin.com",
        "iesdouyin.com",
        "douyinvod.com",
        "douyinpic.com",
        "snssdk.com",
        "douyincdn.com",
        "amemv.com",
        "bytecdn.cn",
        "bytedance.com",
    )
    return (
        u.scheme == "https"
        and not u.username
        and not u.password
        and u.port in (None, 443)
        and any(host == s or host.endswith("." + s) for s in suffixes)
    )


@contextmanager
def request(client, url):
    for _ in range(6):
        require(public_host(url), "Unexpected share destination")
        with client.get(url, stream=True, allow_redirects=False, timeout=(15, 65)) as r:
            if r.is_redirect:
                url = urljoin(url, r.headers["Location"])
                continue
            require(r.status_code == 200, "Public share unavailable")
            yield r
            return
    raise ValueError("Too many redirects")


def listing(html, vid):
    key = '"item_list":'
    require(key in html, "Public listing unavailable")
    items = json.JSONDecoder().raw_decode(html.split(key, 1)[1].lstrip())[0]
    item = next((o for o in items if str(o.get("aweme_id")) == vid), None)
    require(item, "No matching public ID")
    status = item.get("status") or {}
    ctrl = item.get("aweme_control") or {}
    require(
        not (
            status.get("is_delete")
            or status.get("is_prohibited")
            or status.get("private_status")
            or status.get("prevent_download")
            or item.get("prevent_download")
            or item.get("is_private")
            or ctrl.get("can_download") is False
            or status.get("allow_download") is False
            or item.get("allow_download") is False
            or item.get("video_control", {}).get("allow_download") is False
        ),
        "Download unavailable",
    )
    return item


def validate(path, meta, vid):
    require(meta["id"] == vid, "Existing item has a different ID")
    info = json.loads(
        subprocess.check_output(
            [
                "ffprobe",
                "-v",
                "error",
                "-show_entries",
                "stream=codec_type:format=duration",
                "-of",
                "json",
                str(path),
            ],
            stderr=subprocess.DEVNULL,
        )
    )
    require(
        {"video", "audio"} <= {s["codec_type"] for s in info["streams"]},
        "Missing picture or speech stream",
    )
    full = float(info["format"]["duration"])
    spoken = float(meta["content_s"])
    require(
        math.isfinite(full) and spoken > 0 and -0.3 < full - spoken < 3.5, "Unexpected duration"
    )
    sha = hashlib.sha256()
    with path.open("rb") as src:
        for b in iter(lambda: src.read(1024 * 1024), b""):
            sha.update(b)
    digest = sha.hexdigest()
    require(meta.get("sha256", digest) == digest, "Local file has changed")
    return full, digest


def fetch(vid, path, record):
    import requests

    with requests.Session() as client:
        client.trust_env = False
        client.headers.update(
            {
                "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1"
            }
        )
        url = "https://www.iesdouyin.com/share/video/" + vid + "/"
        with request(client, url) as r:
            data = listing(r.text, vid)
        v = data["video"]
        record.update(
            title=data.get("desc", ""),
            creator=data.get("author", {}).get("nickname", ""),
            content_s=v["duration"] / 1000,
        )
        address = v["play_addr"]["url_list"][0]
        require(
            urlparse(address).hostname
            in ("aweme.snssdk.com", "www.iesdouyin.com", "www.douyin.com"),
            "No official share address",
        )
        client.headers["Referer"] = "https://www.iesdouyin.com/"
        with request(client, address) as r:
            require(
                r.headers.get("Content-Type", "").startswith("video/"), "No public media response"
            )
            with path.open("xb") as f:
                for chunk in r.iter_content(512 * 1024):
                    f.write(chunk)
            length = r.headers.get("Content-Length")
            if length and not r.headers.get("Content-Encoding"):
                require(path.stat().st_size == int(length), "Incomplete file")


def process(args):
    i, vid, out, offline, width = args
    dst = out / (str(i).zfill(width) + ".mp4")
    info = dst.with_suffix(".json")
    try:
        if dst.exists() or info.exists() or offline:
            require(dst.is_file() and info.is_file(), "Missing local media or ID record")
            obj = json.loads(info.read_text(encoding="utf-8"))
            dur, sha = validate(dst, obj, vid)
            return (i, vid, "checked", sha)
        record = {"position": i, "id": vid}
        with tempfile.TemporaryDirectory(dir=out) as folder:
            tmp = Path(folder) / "candidate.mp4"
            fetch(vid, tmp, record)
            dur, sha = validate(tmp, record, vid)
            record.update(duration=dur, sha256=sha)
            sidecar = tmp.with_suffix(".json")
            sidecar.write_text(
                json.dumps(record, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
            )
            # Exclusive links avoid replacing prior files if an interrupted run left a different record.
            os.link(tmp, dst)
            try:
                os.link(sidecar, info)
            except Exception:
                dst.unlink()
                raise
        return (i, vid, "saved", sha)
    except Exception as e:  # noqa: BLE001 - keep other items running if a source fails.
        # Never print remote response contents, session state or expiring media addresses.
        why = (
            str(e)
            if type(e) is ValueError and "://" not in str(e) and len(str(e)) < 60
            else type(e).__name__
        )
        return (i, vid, "unavailable · " + why, None)


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("links", type=Path)
    cli.add_argument("--out", type=Path, required=True)
    cli.add_argument("--jobs", choices=(1, 2, 3, 4), type=int, default=2)
    cli.add_argument("--verify-only", action="store_true")
    arg = cli.parse_args()
    ids = read_ids(arg.links)
    os.umask(0o077)
    if arg.verify_only:
        require(arg.out.is_dir(), "Missing source folder")
    else:
        import requests  # noqa: F401 - check the optional dependency before starting workers.

        arg.out.mkdir(exist_ok=True, parents=True)
    width = max(2, len(str(len(ids))))
    with ThreadPoolExecutor(max_workers=arg.jobs) as pool:
        answers = list(
            pool.map(
                process, [(i, vid, arg.out, arg.verify_only, width) for i, vid in enumerate(ids, 1)]
            )
        )
    for i, vid, outcome, sha in answers:
        print(i, vid, outcome, flush=True)
    count = len({a[3] for a in answers if a[3]})
    files = sum(
        p.suffix.lower() in (".mp4", ".mov", ".mkv", ".webm", ".m4v")
        for p in arg.out.iterdir()
        if p.is_file()
    )
    print(count, "distinct verified videos for", len(ids), "IDs,", files, "files on disk")
    return int(count != len(ids) or files != len(ids))


if __name__ == "__main__":
    sys.exit(main())
