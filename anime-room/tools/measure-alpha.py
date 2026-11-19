#!/usr/bin/env python3
"""量一张 PNG 的不透明包围盒（给 ingest-clip.mjs 用）。

用法: python measure-alpha.py <png> [--json]
输出: JSON {"w":..,"h":..,"x0":..,"y0":..,"x1":..,"y1":..,"bw":..,"bh":..,"alpha_px":..}
"""
import json
import sys

from PIL import Image


def measure(path):
    im = Image.open(path)
    if im.mode not in ("RGBA", "LA"):
        im = im.convert("RGBA")
    a = im.split()[-1]
    bb = a.getbbox()
    total = 0
    hist = a.histogram()
    for i in range(9, 256):
        total += hist[i]
    if not bb:
        return {"w": im.width, "h": im.height, "x0": 0, "y0": 0, "x1": 0, "y1": 0,
                "bw": 0, "bh": 0, "alpha_px": 0}
    x0, y0, x1, y1 = bb
    return {
        "w": im.width, "h": im.height,
        "x0": x0, "y0": y0, "x1": x1, "y1": y1,
        "bw": x1 - x0, "bh": y1 - y0,
        "alpha_px": total,
        "cx": (x0 + x1) / 2.0,
    }


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(2)
    print(json.dumps(measure(sys.argv[1]), ensure_ascii=False))