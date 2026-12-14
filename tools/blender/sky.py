"""
Render the island's sky with Blender's physical sky model plus procedural clouds.

Outputs (apps/client/public/assets/sky/):
  sky.webp   2048x1024 equirectangular background (display-ready, sRGB)
  env.hdr    128x64 linear HDR of the same sky without the sun disc, for image-based lighting
manifest.json["sky"] records the sun direction (in three.js world space) and the
horizon colour used for fog, so the game's sunlight and shadows line up with the sky.

Equirect layout (verified empirically): column = 0.5 - atan2(by, bx) / tau,
row-from-bottom = 0.5 + elevation / pi, with Blender (bx, by, bz) = three (x, -z, y).

Run: blender -b --factory-startup --python tools/blender/sky.py -- [--elevation 42] [--azimuth -30.3]
"""
import math
import os
import sys

import bpy
import numpy as np

sys.path.insert(0, os.path.dirname(__file__))
from lib.common import ASSETS, args, ensure_dir, reset_scene, update_manifest  # noqa: E402
from lib.nodes import Graph  # noqa: E402

OUT = ensure_dir(os.path.join(ASSETS, 'sky'))


def build_world(elev, rot, sun_disc, clouds=True, strength=1.0):
    world = bpy.data.worlds.new('sky')
    nt = world.node_tree
    nt.nodes.clear()
    g = Graph(nt)
    sky = g.node('ShaderNodeTexSky', sky_type='MULTIPLE_SCATTERING')
    sky.sun_elevation = elev
    sky.sun_rotation = rot
    sky.sun_disc = sun_disc
    sky.sun_size = math.radians(1.2)
    sky.air_density = 1.0
    sky.aerosol_density = 1.4
    sky.ozone_density = 1.0
    sky_col = sky.outputs['Color']
    col = sky_col
    if clouds:
        tc = g.node('ShaderNodeTexCoord')
        dx, dy, dz = g.separate(tc.outputs['Generated'])
        zc = g.math('MAXIMUM', dz, 0.035)
        px = g.mul(g.math('DIVIDE', dx, zc), 1.0)
        py = g.mul(g.math('DIVIDE', dy, zc), 1.0)
        coord = (g.combine(px, py, 0.0), 0.0)
        shape = g.noise(scale=0.55, detail=7, rough=0.58, distortion=0.25, coord=coord, seed=0)
        detail = g.noise(scale=2.2, detail=5, rough=0.6, coord=coord, seed=0)
        dens = g.smooth(0.5, 0.68, g.lerp(shape, detail, 0.3))
        horizon_fade = g.smooth(0.03, 0.2, dz)
        alpha = g.mul(g.mul(dens, horizon_fade), 0.92)
        # Lit tops, grey undersides: darken where density keeps increasing toward the core.
        core = g.smooth(0.6, 0.85, g.lerp(shape, detail, 0.3))
        lum = g.remap(core, 0, 1, 1.0, 0.55)
        cloud = g.brightness(g.rgb(1.0, 0.98, 0.95), g.mul(lum, strength * 1.0))
        col = g.mix(sky_col, cloud, alpha)
    bg = g.node('ShaderNodeBackground')
    g.feed(bg.inputs['Color'], col)
    out = g.node('ShaderNodeOutputWorld')
    nt.links.new(bg.outputs[0], out.inputs['Surface'])
    return world, sky


def render_equirect(path, w, h, fmt, samples, view='Standard', exposure=0.0):
    scene = bpy.context.scene
    cd = bpy.data.cameras.new('pano')
    cd.type = 'PANO'
    cd.panorama_type = 'EQUIRECTANGULAR'
    cam = bpy.data.objects.new('pano', cd)
    cam.rotation_euler = (math.pi / 2, 0, -math.pi / 2)
    scene.collection.objects.link(cam)
    scene.camera = cam
    scene.render.resolution_x = w
    scene.render.resolution_y = h
    scene.render.resolution_percentage = 100
    scene.cycles.samples = samples
    scene.view_settings.view_transform = view
    scene.view_settings.exposure = exposure
    scene.render.image_settings.file_format = fmt
    if fmt == 'WEBP':
        scene.render.image_settings.quality = 90
    scene.render.filepath = path
    bpy.ops.render.render(write_still=True)
    bpy.data.objects.remove(cam, do_unlink=True)


def pixels(path):
    img = bpy.data.images.load(path)
    w, h = img.size
    px = np.empty(w * h * 4, dtype=np.float32)
    img.pixels.foreach_get(px)
    return px.reshape(h, w, 4)


def main():
    a = args()
    elev = math.radians(float(a.get('elevation', 42)))
    azimuth = math.radians(float(a.get('azimuth', -30.3)))  # Blender XY plane, from +X toward +Y
    reset_scene()
    scene = bpy.context.scene

    # sun_rotation = 0 puts the sun toward Blender +Y; find the sign that hits our azimuth.
    target = (math.cos(azimuth), math.sin(azimuth))
    best = None
    for sign in (1, -1):
        rot = sign * (azimuth - math.pi / 2)
        world, _ = build_world(elev, rot, True, clouds=False)
        scene.world = world
        probe = os.path.join(OUT, '_probe.hdr')
        render_equirect(probe, 180, 90, 'HDR', 2)
        px = pixels(probe)
        lum = px[:, :, :3].sum(axis=2)
        r, c = np.unravel_index(np.argmax(lum), lum.shape)
        az = math.radians(180 - (c + 0.5) * 2)
        err = math.hypot(math.cos(az) - target[0], math.sin(az) - target[1])
        print(f'[sky] sign {sign}: sun at col {c} row {r} az {math.degrees(az):.1f} err {err:.3f}', flush=True)
        if best is None or err < best[0]:
            best = (err, rot)
        os.remove(probe)
    rot = best[1]

    # Measure the clear sky to scale cloud brightness and pick display exposure.
    world, _ = build_world(elev, rot, False, clouds=False)
    scene.world = world
    probe = os.path.join(OUT, '_probe.hdr')
    render_equirect(probe, 180, 90, 'HDR', 2)
    px = pixels(probe)
    os.remove(probe)
    upper = px[45:, :, :3]
    horizon_band = px[46:52, :, :3]
    sky_mean = float(upper.mean())
    horizon_lum = float(horizon_band.mean())
    print(f'[sky] mean upper sky {sky_mean:.3f}, horizon {horizon_lum:.3f}', flush=True)
    cloud_strength = horizon_lum * 1.25 / 0.98

    # Background (with sun disc), display-ready.
    world, _ = build_world(elev, rot, True, clouds=True, strength=cloud_strength)
    scene.world = world
    exposure = math.log2(0.72 / max(horizon_lum, 1e-4))
    render_equirect(os.path.join(OUT, 'sky.webp'), 2048, 1024, 'WEBP', 16, view='AgX', exposure=exposure)

    # Lighting environment (no disc: the game's directional light is the sun).
    world, _ = build_world(elev, rot, False, clouds=True, strength=cloud_strength)
    scene.world = world
    render_equirect(os.path.join(OUT, 'env.hdr'), 128, 64, 'HDR', 16)

    # Fog/horizon colour from the display image, just above the horizon.
    disp = pixels(os.path.join(OUT, 'sky.webp'))
    h = disp.shape[0]
    band = disp[int(h * 0.5) + 2:int(h * 0.5) + int(h * 0.03), :, :3]
    hc = band.reshape(-1, 3).mean(axis=0)
    horizon_hex = '#%02x%02x%02x' % tuple(int(max(0, min(1, v)) * 255) for v in hc)
    zen = disp[int(h * 0.92):, :, :3].reshape(-1, 3).mean(axis=0)
    zenith_hex = '#%02x%02x%02x' % tuple(int(max(0, min(1, v)) * 255) for v in zen)

    # Sun direction in three.js space: three (x, y, z) = Blender (bx, bz, -by).
    bx, by = math.cos(azimuth) * math.cos(elev), math.sin(azimuth) * math.cos(elev)
    bz = math.sin(elev)
    update_manifest('sky', {
        'background': 'sky/sky.webp',
        'environment': 'sky/env.hdr',
        'sunDirection': [round(bx, 4), round(bz, 4), round(-by, 4)],
        'sunElevationDeg': round(math.degrees(elev), 2),
        'horizon': horizon_hex,
        'zenith': zenith_hex,
        'environmentScale': round(1.0 / max(sky_mean, 1e-4), 4),
    })
    print(f'[sky] horizon {horizon_hex} zenith {zenith_hex}', flush=True)


main()
