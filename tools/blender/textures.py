"""
Bake every tileable surface texture used by the island.

Run:  blender -b --factory-startup --python tools/blender/textures.py -- [--only grass,rock] [--size 1024]

Each material is a procedural Cycles node graph (see lib/nodes.py) that is
seamless in U and V. It is baked to an albedo map and, from its height
output, a tangent-space normal map. `tile` is the real-world size in metres
the client uses for UV scaling, recorded in assets/manifest.json.
"""
import os
import sys

sys.path.insert(0, os.path.dirname(__file__))

from lib.bake import bake_material  # noqa: E402
from lib.common import ASSETS, args, ensure_dir, reset_scene, srgb, update_manifest  # noqa: E402
from lib.nodes import cells, edge_mask  # noqa: E402

C = srgb


# --------------------------------------------------------------------------- ground
def grass(g):
    big = g.noise(scale=1.2, detail=5, rough=0.55, seed=1)
    mid = g.noise(scale=7, detail=8, rough=0.6, seed=2)
    clump = g.voronoi(scale=30, seed=6)
    fine = g.noise(scale=70, detail=4, rough=0.75, seed=3)
    base = g.ramp(g.lerp(big, mid, 0.45), [
        (0.30, C('#3a4524')), (0.50, C('#4e5a2e')), (0.68, C('#646c3b')),
    ])
    dry = g.smooth(0.56, 0.72, g.noise(scale=1.6, detail=4, seed=4))
    base = g.mix(base, C('#8a8448'), g.mul(dry, 0.55))
    soil = g.smooth(0.6, 0.7, g.noise(scale=6, detail=5, seed=5))
    base = g.mix(base, C('#5a4631'), g.mul(soil, 0.6))
    # Tufts: bright blade tips around voronoi centres, dark gaps between them.
    tuft = g.sub(1.0, g.smooth(0.3, 0.75, clump))
    col = g.brightness(base, g.mul(g.remap(fine, 0.38, 0.62, 0.65, 1.25), g.remap(tuft, 0, 1, 0.75, 1.12)))
    height = g.add(g.mul(tuft, 0.5), g.add(g.mul(fine, 0.4), g.mul(mid, 0.2)))
    return col, height


def dirt(g):
    base_n = g.noise(scale=2.5, detail=7, rough=0.6, distortion=0.2, seed=11)
    col = g.ramp(base_n, [(0.35, C('#4a3a29')), (0.5, C('#66513b')), (0.65, C('#816a4b'))])
    pebble_d = g.voronoi(scale=26, seed=12)
    pebble_c = g.voronoi(scale=26, seed=12, output='Color')
    pr, pg, _ = g.separate(pebble_c)
    pebble = g.mul(g.sub(1.0, g.smooth(0.42, 0.55, pebble_d)), g.smooth(0.5, 0.55, pr))
    pebble_col = g.ramp(pg, [(0.0, C('#5e5a52')), (0.5, C('#8a8477')), (1.0, C('#a79f8e'))])
    pebble_col = g.brightness(pebble_col, g.remap(pebble_d, 0.2, 0.55, 1.15, 0.7))
    col = g.mix(col, pebble_col, pebble)
    fine = g.noise(scale=80, detail=4, rough=0.7, seed=14)
    clod = g.noise(scale=14, detail=5, seed=15)
    col = g.brightness(col, g.mul(g.remap(fine, 0.38, 0.62, 0.7, 1.25), g.remap(clod, 0.38, 0.62, 0.8, 1.15)))
    height = g.add(g.mul(clod, 0.4), g.add(g.mul(pebble, 0.7), g.mul(fine, 0.3)))
    return col, height


def rock(g):
    warp = g.noise(scale=2, detail=3, seed=26)
    d = g.voronoi(scale=1.3, feature='DISTANCE_TO_EDGE', seed=21, rand=1.0)
    crack = g.mul(g.sub(1.0, g.smooth(0.0, 0.02, d)), g.smooth(0.45, 0.6, warp))
    strata = g.noise(scale=3, detail=7, rough=0.6, ru=0.2, rv=2.6, seed=22, distortion=0.5)
    body = g.noise(scale=3.5, detail=9, rough=0.62, distortion=0.6, seed=23)
    col = g.ramp(g.lerp(body, strata, 0.5), [
        (0.3, C('#55514b')), (0.45, C('#736e66')), (0.6, C('#8f897e')), (0.75, C('#a8a296')),
    ])
    lichen = g.smooth(0.63, 0.7, g.noise(scale=9, detail=6, seed=24))
    col = g.mix(col, C('#7f7c4c'), g.mul(lichen, 0.5))
    col = g.mix(col, C('#2b2925'), g.mul(crack, 0.75))
    fine = g.noise(scale=45, detail=5, rough=0.7, seed=25)
    col = g.brightness(col, g.remap(fine, 0.38, 0.62, 0.75, 1.2))
    height = g.sub(g.add(g.mul(body, 0.6), g.add(g.mul(strata, 0.4), g.mul(fine, 0.25))), g.mul(crack, 0.5))
    return col, height


def sand(g):
    _, v = g.uv()
    warp = g.noise(scale=1.4, detail=3, seed=31)
    ripple = g.math('SINE', g.mul(g.add(g.mul(v, 14), g.mul(warp, 2.5)), 6.2831853))
    big = g.noise(scale=2, detail=5, seed=32)
    grain = g.noise(scale=110, detail=3, rough=0.8, seed=33)
    shells = g.mul(g.sub(1.0, g.smooth(0.3, 0.4, g.voronoi(scale=40, seed=34))), g.smooth(0.85, 0.9, g.separate(g.voronoi(scale=40, seed=34, output='Color'))[0]))
    col = g.ramp(big, [(0.35, C('#bfaa82')), (0.5, C('#c9b58c')), (0.65, C('#d2c098'))])
    col = g.brightness(col, g.mul(g.remap(grain, 0.38, 0.62, 0.75, 1.2), g.remap(ripple, -1, 1, 0.9, 1.06)))
    col = g.mix(col, C('#e8e0cf'), shells)
    height = g.add(g.mul(ripple, 0.3), g.mul(grain, 0.3))
    return col, height


def paving(g):
    u, v = g.uv()
    rows = 6
    row, lv = cells(g, v, rows)
    shift = g.mul(g.math('FLOORED_MODULO', row, 2), 0.5)
    col_i, lu = cells(g, u, 6, shift)
    rnd = g.white(col_i, row, 0, seed=41)
    stone = g.mul(edge_mask(g, lu, 0.045, soft=0.6), edge_mask(g, lv, 0.045, soft=0.6))
    surf = g.noise(scale=12, detail=6, seed=42)
    base = g.ramp(rnd, [(0.0, C('#7a756c')), (0.5, C('#857f75')), (1.0, C('#958e82'))])
    base = g.brightness(base, g.remap(surf, 0.35, 0.65, 0.82, 1.1))
    grime = g.smooth(0.5, 0.75, g.noise(scale=2, detail=5, seed=43))
    base = g.mix(base, C('#5d584e'), g.mul(grime, 0.5))
    stains = g.smooth(0.6, 0.72, g.noise(scale=6, detail=4, seed=45))
    base = g.mix(base, C('#55504a'), g.mul(stains, 0.35))
    grout = g.mix(C('#3f3c33'), C('#4f5a33'), g.smooth(0.5, 0.65, g.noise(scale=10, seed=44)))
    col = g.mix(grout, base, stone)
    height = g.add(g.mul(stone, 0.8), g.mul(surf, 0.15))
    return col, height


# --------------------------------------------------------------------------- walls
def plaster(g):
    big = g.noise(scale=1.5, detail=5, seed=51)
    trowel = g.noise(scale=6, detail=6, distortion=0.6, seed=52)
    peel = g.noise(scale=120, detail=2, seed=53)
    col = g.ramp(g.lerp(big, trowel, 0.5), [(0.3, C('#c9c3b6')), (0.6, C('#dcd7cc')), (0.8, C('#e6e1d7'))])
    stain = g.smooth(0.62, 0.78, g.noise(scale=2.2, detail=6, ru=1.0, rv=0.35, seed=54))
    col = g.mix(col, C('#a7a093'), g.mul(stain, 0.35))
    col = g.brightness(col, g.remap(peel, 0.3, 0.7, 0.96, 1.03))
    height = g.add(g.mul(trowel, 0.3), g.mul(peel, 0.5))
    return col, height


def brick(g):
    u, v = g.uv()
    row, lv = cells(g, v, 30)
    shift = g.mul(g.math('FLOORED_MODULO', row, 2), 0.5)
    col_i, lu = cells(g, u, 10, shift)
    rnd = g.white(col_i, row, 0, seed=61)
    rnd2 = g.white(col_i, row, 1, seed=62)
    face = g.mul(edge_mask(g, lu, 0.035, soft=0.5), edge_mask(g, lv, 0.09, soft=0.5))
    base = g.ramp(rnd, [(0.0, C('#6a3324')), (0.35, C('#8b4630')), (0.7, C('#a0573a')), (1.0, C('#b06a48'))])
    base = g.mix(base, C('#3b2620'), g.mul(g.smooth(0.9, 0.97, rnd2), 0.8))
    surf = g.noise(scale=35, detail=5, seed=63)
    base = g.brightness(base, g.remap(surf, 0.3, 0.7, 0.8, 1.15))
    soot = g.smooth(0.6, 0.8, g.noise(scale=1.4, detail=5, ru=1, rv=0.3, seed=64))
    base = g.mix(base, C('#4a3a33'), g.mul(soot, 0.3))
    mortar = g.ramp(g.noise(scale=25, seed=65), [(0.3, C('#8f877a')), (0.7, C('#b3aa98'))])
    col = g.mix(mortar, base, face)
    height = g.add(g.mul(face, 0.8), g.mul(surf, 0.2))
    return col, height


def wood_siding(g):
    u, v = g.uv()
    boards = 12
    row, lv = cells(g, v, boards)
    seam_off = g.white(row, 0, 0, seed=71)
    piece, lu = cells(g, u, 1, seam_off)
    rnd = g.white(piece, row, 0, seed=72)
    grain = g.noise(scale=4, detail=8, rough=0.65, ru=0.12, rv=3.0, seed=73)
    col = g.ramp(g.lerp(grain, rnd, 0.35), [(0.2, C('#9c8e79')), (0.55, C('#b8ab95')), (0.85, C('#cbbfa9'))])
    # Lap shadow under each board and a dark butt joint between boards.
    lap = g.smooth(0.0, 0.12, lv)
    joint = edge_mask(g, lu, 0.006, soft=0.5)
    col = g.brightness(col, g.mul(g.remap(lap, 0, 1, 0.3, 1.0), g.remap(joint, 0, 1, 0.4, 1.0)))
    weather = g.smooth(0.55, 0.75, g.noise(scale=2, detail=5, seed=74))
    col = g.mix(col, C('#837765'), g.mul(weather, 0.3))
    height = g.add(g.mul(g.sub(1.0, g.mul(lv, 0.6)), g.mul(lap, joint)), g.mul(grain, 0.15))
    return col, height


def metal_siding(g):
    u, v = g.uv()
    ribs = 20
    prof = g.math('SINE', g.mul(u, 6.2831853 * ribs))
    _, lv = cells(g, v, 2)
    seam = g.smooth(0.0, 0.03, lv)
    base = g.ramp(g.noise(scale=2, detail=5, seed=81), [(0.3, C('#9da2a5')), (0.7, C('#b8bcbe'))])
    streak = g.noise(scale=3, detail=6, ru=2.5, rv=0.25, seed=82)
    rust = g.mul(g.smooth(0.6, 0.75, streak), g.smooth(0.45, 0.6, g.noise(scale=5, detail=4, seed=83)))
    base = g.mix(base, C('#7a4a2c'), g.mul(rust, 0.75))
    dirt_ = g.smooth(0.55, 0.8, g.noise(scale=1.5, detail=4, ru=1.5, rv=0.4, seed=84))
    base = g.mix(base, C('#6f6a5f'), g.mul(dirt_, 0.35))
    col = g.brightness(base, g.mul(g.remap(prof, -1, 1, 0.7, 1.12), g.remap(seam, 0, 1, 0.75, 1.0)))
    height = g.add(g.mul(prof, 0.5), g.mul(seam, 0.4))
    return col, height


def concrete(g):
    big = g.noise(scale=1.6, detail=6, rough=0.6, seed=91)
    mid = g.noise(scale=8, detail=6, seed=92)
    col = g.ramp(g.lerp(big, mid, 0.4), [(0.3, C('#85837d')), (0.55, C('#9c9a94')), (0.75, C('#b0aea7'))])
    pores_d = g.voronoi(scale=70, seed=93)
    pores = g.sub(1.0, g.smooth(0.0, 0.12, pores_d))
    col = g.mix(col, C('#5d5b56'), g.mul(pores, 0.55))
    u, v = g.uv()
    _, tu = cells(g, u, 4)
    _, tv = cells(g, v, 4)
    tie = g.sub(1.0, g.smooth(0.012, 0.02, g.math('SQRT', g.add(g.mul(g.sub(tu, 0.5), g.sub(tu, 0.5)), g.mul(g.sub(tv, 0.5), g.sub(tv, 0.5))))))
    col = g.mix(col, C('#4c4a46'), g.mul(tie, 0.8))
    stain = g.smooth(0.6, 0.8, g.noise(scale=1.8, detail=6, ru=1, rv=0.3, seed=94))
    col = g.mix(col, C('#6f6d66'), g.mul(stain, 0.4))
    height = g.sub(g.add(g.mul(mid, 0.3), g.mul(big, 0.2)), g.add(g.mul(pores, 0.3), g.mul(tie, 0.5)))
    return col, height


def roof_gravel(g):
    d = g.voronoi(scale=45, seed=101)
    c = g.voronoi(scale=45, seed=101, output='Color')
    cr, _, _ = g.separate(c)
    stone = g.sub(1.0, g.smooth(0.25, 0.55, d))
    col = g.ramp(cr, [(0.0, C('#4a4844')), (0.5, C('#67645e')), (1.0, C('#8a867e'))])
    col = g.mix(C('#2e2c29'), col, g.smooth(0.0, 0.3, stone))
    big = g.noise(scale=1.5, detail=4, seed=102)
    col = g.brightness(col, g.remap(big, 0.3, 0.7, 0.85, 1.1))
    return col, stone


def roof_shingles(g):
    """Overlapping shingle rows (v runs up the roof slope). Neutral grey-brown, tinted per building."""
    u, v = g.uv()
    row, lv = cells(g, v, 14)
    shift = g.mul(g.white(row, 0, 0, seed=151), 1.0)
    tab, lu = cells(g, u, 8, shift)
    rnd = g.white(tab, row, 0, seed=152)
    gap = edge_mask(g, lu, 0.025, soft=0.5)
    # Each row's lower edge casts a shadow on the row below.
    lip = g.smooth(0.0, 0.18, lv)
    grit = g.noise(scale=60, detail=4, rough=0.7, seed=153)
    base = g.ramp(rnd, [(0.0, C('#8d8780')), (0.5, C('#a59f96')), (1.0, C('#bcb6ac'))])
    base = g.brightness(base, g.mul(g.remap(grit, 0.38, 0.62, 0.78, 1.18), g.remap(lip, 0, 1, 0.5, 1.0)))
    moss = g.smooth(0.62, 0.75, g.noise(scale=3, detail=6, seed=154))
    base = g.mix(base, C('#6e7448'), g.mul(moss, 0.35))
    col = g.mix(C('#3a3632'), base, gap)
    height = g.add(g.mul(g.sub(1.0, g.mul(lv, 0.7)), gap), g.mul(grit, 0.15))
    return col, height


def wood_floor(g):
    u, v = g.uv()
    row, lv = cells(g, v, 16)
    off = g.white(row, 0, 0, seed=111)
    piece, lu = cells(g, u, 2, off)
    rnd = g.white(piece, row, 0, seed=112)
    grain = g.noise(scale=4, detail=9, rough=0.65, ru=0.1, rv=4.0, seed=113, distortion=0.15)
    rings = g.math('SINE', g.mul(g.add(g.mul(grain, 18), g.mul(rnd, 6)), 1.0))
    base = g.ramp(rnd, [(0.0, C('#7a5233')), (0.5, C('#94693f')), (1.0, C('#a97c4d'))])
    base = g.brightness(base, g.mul(g.remap(grain, 0.3, 0.7, 0.8, 1.15), g.remap(rings, -1, 1, 0.93, 1.04)))
    gap = g.mul(edge_mask(g, lv, 0.03, soft=0.5), edge_mask(g, lu, 0.004, soft=0.5))
    col = g.mix(C('#2a1c12'), base, gap)
    height = g.add(g.mul(gap, 0.6), g.mul(grain, 0.1))
    return col, height


def crate(g):
    """Not tiled: one crate face (0..1). Frame, five vertical boards and a diagonal brace."""
    u, v = g.uv()
    board, lu = cells(g, u, 5)
    rnd = g.white(board, 0, 0, seed=121)
    grain = g.noise(scale=4, detail=8, rough=0.6, ru=3.0, rv=0.12, seed=122)
    wood = g.ramp(g.lerp(grain, rnd, 0.3), [(0.2, C('#8a6a44')), (0.55, C('#a8845a')), (0.85, C('#bf9c70'))])
    boards = g.brightness(wood, g.remap(edge_mask(g, lu, 0.02, soft=0.6), 0, 1, 0.35, 1))
    fw = 0.11
    frame_u = g.math('MAXIMUM', g.math('LESS_THAN', u, fw), g.math('GREATER_THAN', u, 1 - fw))
    frame_v = g.math('MAXIMUM', g.math('LESS_THAN', v, fw), g.math('GREATER_THAN', v, 1 - fw))
    frame = g.math('MAXIMUM', frame_u, frame_v)
    diag = g.math('ABSOLUTE', g.sub(u, v))
    brace = g.mul(g.math('LESS_THAN', diag, 0.075), g.sub(1.0, frame))
    plank2 = g.ramp(g.noise(scale=4, detail=8, ru=2.0, rv=2.0, seed=123), [(0.3, C('#9b7a50')), (0.7, C('#b99467'))])
    top = g.math('MAXIMUM', frame, brace)
    col = g.mix(boards, plank2, top)
    # Thin dark line where the frame meets the boards.
    inner = g.math('MINIMUM', g.math('MINIMUM', u, g.sub(1, u)), g.math('MINIMUM', v, g.sub(1, v)))
    col = g.brightness(col, g.remap(g.math('ABSOLUTE', g.sub(inner, fw)), 0.0, 0.01, 0.45, 1.0))
    dirt_ = g.smooth(0.55, 0.8, g.noise(scale=2, detail=5, seed=125))
    col = g.mix(col, C('#5a4632'), g.mul(dirt_, 0.35))
    height = g.add(g.mul(top, 0.6), g.mul(grain, 0.15))
    return col, height


def bark(g):
    d = g.voronoi(scale=3, feature='DISTANCE_TO_EDGE', ru=2.4, rv=0.35, seed=131)
    furrow = g.sub(1.0, g.smooth(0.0, 0.12, d))
    n = g.noise(scale=6, detail=8, ru=1.5, rv=0.5, seed=132)
    col = g.ramp(n, [(0.3, C('#3c3128')), (0.6, C('#5a4a3b')), (0.8, C('#6f6150'))])
    col = g.mix(col, C('#1e1813'), g.mul(furrow, 0.85))
    moss = g.smooth(0.62, 0.72, g.noise(scale=3, detail=5, seed=133))
    col = g.mix(col, C('#56602e'), g.mul(moss, 0.4))
    height = g.sub(g.mul(n, 0.4), g.mul(furrow, 0.8))
    return col, height


def water(g):
    a = g.noise(scale=3, detail=4, rough=0.5, ru=1.0, rv=0.7, seed=141)
    b = g.noise(scale=9, detail=5, rough=0.55, seed=142)
    c = g.noise(scale=25, detail=3, seed=143)
    height = g.add(g.mul(a, 0.5), g.add(g.mul(b, 0.35), g.mul(c, 0.15)))
    return g.rgb(0.5, 0.5, 0.5), height


# name: (builder, tile metres, bump strength, bump distance, use building tint)
MATERIALS = {
    'grass': (grass, 4.0, 0.6, 0.12, False),
    'dirt': (dirt, 4.0, 0.8, 0.12, False),
    'rock': (rock, 6.0, 1.0, 0.2, False),
    'sand': (sand, 4.0, 0.5, 0.05, False),
    'paving': (paving, 2.2, 0.9, 0.04, False),
    'plaster': (plaster, 3.0, 0.35, 0.04, True),
    'brick': (brick, 2.25, 1.0, 0.02, False),
    'wood_siding': (wood_siding, 2.4, 1.0, 0.03, True),
    'metal_siding': (metal_siding, 2.0, 1.0, 0.03, True),
    'concrete': (concrete, 4.0, 0.5, 0.05, False),
    'roof_gravel': (roof_gravel, 3.0, 0.8, 0.08, False),
    'roof_shingles': (roof_shingles, 2.5, 1.0, 0.03, True),
    'wood_floor': (wood_floor, 2.4, 0.7, 0.015, False),
    'crate': (crate, 1.0, 0.8, 0.06, False),
    'bark': (bark, 1.5, 1.0, 0.015, False),
    'water': (water, 8.0, 1.0, 0.6, False),
}


def main():
    a = args()
    only = set(a['only'].split(',')) if 'only' in a else None
    size = int(a.get('size', 1024))
    out_dir = ensure_dir(os.path.join(ASSETS, 'textures'))
    reset_scene()
    info = {}
    for name, (fn, tile, strength, dist, tint) in MATERIALS.items():
        if only and name not in only:
            continue
        print(f'[textures] baking {name}...', flush=True)
        files = bake_material(name, fn, out_dir, size=size, tile_m=tile, bump_strength=strength, bump_distance=dist)
        info[name] = {'tile': tile, 'tint': tint, 'normal': f'{name}_n.webp' in files}
    if not only:
        update_manifest('textures', info)
    else:
        import json
        from lib.common import MANIFEST
        existing = {}
        if os.path.exists(MANIFEST):
            with open(MANIFEST, encoding='utf-8') as f:
                existing = json.load(f).get('textures', {})
        existing.update(info)
        update_manifest('textures', existing)
    print('[textures] done', flush=True)


main()
