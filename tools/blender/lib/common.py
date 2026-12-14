"""Shared helpers for the Stormdrop asset scripts (run inside Blender)."""
import json
import os
import sys

import bpy

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..', '..'))
ASSETS = os.path.join(ROOT, 'apps', 'client', 'public', 'assets')
MANIFEST = os.path.join(ASSETS, 'manifest.json')


def args():
    """Arguments after `--` on the Blender command line, as a dict of --key value."""
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    out = {}
    i = 0
    while i < len(argv):
        if argv[i].startswith('--'):
            key = argv[i][2:]
            if i + 1 < len(argv) and not argv[i + 1].startswith('--'):
                out[key] = argv[i + 1]
                i += 2
            else:
                out[key] = True
                i += 1
        else:
            i += 1
    return out


def srgb(hex_or_tuple):
    """sRGB colour (hex string or 0..1 tuple) -> linear RGB tuple for Blender sockets."""
    if isinstance(hex_or_tuple, str):
        h = hex_or_tuple.lstrip('#')
        c = tuple(int(h[i:i + 2], 16) / 255 for i in (0, 2, 4))
    else:
        c = hex_or_tuple

    def lin(x):
        return x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4

    return tuple(lin(x) for x in c)


def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.engine = 'CYCLES'
    scene.cycles.device = 'CPU'
    scene.view_settings.view_transform = 'Standard'
    scene.view_settings.look = 'None'
    scene.view_settings.exposure = 0
    scene.view_settings.gamma = 1
    return scene


def ensure_dir(path):
    os.makedirs(path, exist_ok=True)
    return path


def update_manifest(section: str, data):
    """Merge one section into apps/client/public/assets/manifest.json."""
    ensure_dir(ASSETS)
    manifest = {}
    if os.path.exists(MANIFEST):
        with open(MANIFEST, 'r', encoding='utf-8') as f:
            manifest = json.load(f)
    manifest[section] = data
    with open(MANIFEST, 'w', encoding='utf-8') as f:
        json.dump(manifest, f, indent=2)
