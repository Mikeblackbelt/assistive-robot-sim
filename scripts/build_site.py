"""Assemble the static site that is published to Netlify (a copy of the viewer, plus the rendered videos).

    python scripts/build_site.py            -> _site/
    netlify deploy --prod --dir _site       (from the repository root)

The viewer reads everything from viewer/ except stage 14's videos, which it loads from ../video/out/.
Only the two current cuts (hero_2m30.mp4, cut_60s.mp4 and their .srt files) are copied, if they exist;
the revision 2.1 renders (rev21_*) are never published. The site root redirects to /viewer/.
"""
from __future__ import annotations

import os
import shutil

ROOT = os.path.join(os.path.dirname(__file__), "..")
OUT = os.path.join(ROOT, "_site")
VIDEOS = ["hero_2m30.mp4", "hero_2m30.srt", "cut_60s.mp4", "cut_60s.srt"]


def main():
    if os.path.isdir(OUT):
        shutil.rmtree(OUT)
    shutil.copytree(os.path.join(ROOT, "viewer"), os.path.join(OUT, "viewer"),
                    ignore=shutil.ignore_patterns("qa.mjs", "*.py", "__pycache__"))
    os.makedirs(os.path.join(OUT, "video", "out"), exist_ok=True)
    copied = []
    for name in VIDEOS:
        src = os.path.join(ROOT, "video", "out", name)
        if os.path.exists(src):
            shutil.copy2(src, os.path.join(OUT, "video", "out", name))
            copied.append(name)
    with open(os.path.join(OUT, "_redirects"), "w", encoding="utf-8") as fh:
        fh.write("/  /viewer/  302\n")
    with open(os.path.join(OUT, "_headers"), "w", encoding="utf-8") as fh:
        fh.write("/viewer/data/*\n  Cache-Control: no-cache\n")
    size = sum(os.path.getsize(os.path.join(d, f)) for d, _, fs in os.walk(OUT) for f in fs)
    print(f"_site: {size / 1e6:.1f} MB; videos: {', '.join(copied) if copied else 'none yet (stage 14 shows them as missing)'}")


if __name__ == "__main__":
    main()
