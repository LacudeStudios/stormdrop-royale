"""
Contact sheet of baked textures for visual review. Each texture is shown
tiled 2x2 so seams are easy to spot.

Run: blender -b --factory-startup --python tools/blender/preview.py -- --out sheet.png [--cell 256] [--normals]
"""
import glob
import os
import sys

import bpy
import numpy as np

sys.path.insert(0, os.path.dirname(__file__))
from lib.common import ASSETS, args  # noqa: E402


def load(path, cell):
    img = bpy.data.images.load(path)
    img.scale(cell // 2, cell // 2)
    w, h = img.size
    px = np.empty(w * h * 4, dtype=np.float32)
    img.pixels.foreach_get(px)
    px = px.reshape(h, w, 4)
    return np.tile(px, (2, 2, 1))


def main():
    a = args()
    cell = int(a.get('cell', 256))
    pattern = '*_n.webp' if a.get('normals') else '*.webp'
    files = sorted(f for f in glob.glob(os.path.join(ASSETS, a.get('dir', 'textures'), pattern))
                   if '@' not in f and (a.get('normals') or not f.endswith('_n.webp')))
    cols = 5
    rows = (len(files) + cols - 1) // cols
    sheet = np.ones((rows * (cell + 4), cols * (cell + 4), 4), dtype=np.float32)
    for i, f in enumerate(files):
        r, c = divmod(i, cols)
        tile = load(f, cell)
        y0 = (rows - 1 - r) * (cell + 4)
        x0 = c * (cell + 4)
        sheet[y0:y0 + cell, x0:x0 + cell] = tile[:cell, :cell]
        print('[preview]', i, os.path.basename(f))
    out = bpy.data.images.new('sheet', sheet.shape[1], sheet.shape[0], alpha=True)
    out.pixels.foreach_set(sheet.ravel())
    out.filepath_raw = a['out']
    out.file_format = 'PNG'
    out.save()


main()
