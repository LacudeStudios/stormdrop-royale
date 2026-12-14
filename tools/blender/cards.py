"""
Render alpha "cards" (RGBA sprites) from real geometry: a leafy twig cluster,
a pine branch and a grass tuft. Trees and grass in the game are built from
these cards, so foliage gets real leaf shapes at a tiny triangle cost.

Run: blender -b --factory-startup --python tools/blender/cards.py
"""
import math
import os
import random
import sys

import bmesh
import bpy
from mathutils import Matrix, Vector

sys.path.insert(0, os.path.dirname(__file__))
from lib.common import ASSETS, ensure_dir, reset_scene, srgb  # noqa: E402

OUT = ensure_dir(os.path.join(ASSETS, 'textures'))


def flat_material(name, hex_lo, hex_hi):
    """Diffuse material whose colour varies per object (random) between two tones."""
    mat = bpy.data.materials.new(name)
    nt = mat.node_tree
    nt.nodes.clear()
    info = nt.nodes.new('ShaderNodeObjectInfo')
    ramp = nt.nodes.new('ShaderNodeValToRGB')
    ramp.color_ramp.elements[0].color = (*srgb(hex_lo), 1)
    ramp.color_ramp.elements[1].color = (*srgb(hex_hi), 1)
    nt.links.new(info.outputs['Random'], ramp.inputs['Fac'])
    bsdf = nt.nodes.new('ShaderNodeBsdfPrincipled')
    bsdf.inputs['Roughness'].default_value = 0.7
    nt.links.new(ramp.outputs['Color'], bsdf.inputs['Base Color'])
    out = nt.nodes.new('ShaderNodeOutputMaterial')
    nt.links.new(bsdf.outputs[0], out.inputs['Surface'])
    return mat


def leaf_mesh(name, length, width, segments=8, bend=0.15):
    """A leaf blade lying along +Y, pointed at both ends, slightly cupped."""
    bm = bmesh.new()
    verts_l, verts_r, mid = [], [], []
    for i in range(segments + 1):
        t = i / segments
        y = t * length
        w = width * math.sin(math.pi * min(1.0, t * 1.05)) ** 0.8 * 0.5
        z = -bend * (t - 0.5) ** 2 * length
        verts_l.append(bm.verts.new((-w, y, z - 0.02 * w)))
        mid.append(bm.verts.new((0, y, z + 0.01)))
        verts_r.append(bm.verts.new((w, y, z - 0.02 * w)))
    for i in range(segments):
        bm.faces.new((verts_l[i], verts_l[i + 1], mid[i + 1], mid[i]))
        bm.faces.new((mid[i], mid[i + 1], verts_r[i + 1], verts_r[i]))
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    return me


def add(me, mat, loc, rot_z=0.0, tilt=0.0, scale=1.0, roll=0.0):
    obj = bpy.data.objects.new(me.name, me)
    if not obj.data.materials:
        obj.data.materials.append(mat)
    bpy.context.collection.objects.link(obj)
    obj.matrix_world = (Matrix.Translation(loc) @ Matrix.Rotation(rot_z, 4, 'Z')
                        @ Matrix.Rotation(tilt, 4, 'X') @ Matrix.Rotation(roll, 4, 'Y')
                        @ Matrix.Scale(scale, 4))
    return obj


def stem(points, radius, mat):
    curve = bpy.data.curves.new('stem', 'CURVE')
    curve.dimensions = '3D'
    curve.bevel_depth = radius
    curve.bevel_resolution = 2
    sp = curve.splines.new('POLY')
    sp.points.add(len(points) - 1)
    for p, co in zip(sp.points, points):
        p.co = (*co, 1)
    obj = bpy.data.objects.new('stem', curve)
    obj.data.materials.append(mat)
    bpy.context.collection.objects.link(obj)
    return obj


def render_card(name, size, ortho, center=(0, 0), samples=32, height=None):
    scene = bpy.context.scene
    scene.render.resolution_x = size
    scene.render.resolution_y = height or size
    scene.render.film_transparent = True
    scene.cycles.samples = samples
    scene.render.image_settings.file_format = 'PNG'
    scene.render.image_settings.color_mode = 'RGBA'
    cam_data = bpy.data.cameras.new('cam')
    cam_data.type = 'ORTHO'
    cam_data.ortho_scale = ortho
    cam = bpy.data.objects.new('cam', cam_data)
    cam.location = (center[0], center[1], 10)
    bpy.context.collection.objects.link(cam)
    scene.camera = cam
    # Soft, mostly-top light so the card shades well from any in-game angle.
    world = bpy.data.worlds.new('w')
    world.node_tree.nodes['Background'].inputs['Color'].default_value = (1, 1, 1, 1)
    world.node_tree.nodes['Background'].inputs['Strength'].default_value = 0.9
    scene.world = world
    sun_data = bpy.data.lights.new('sun', 'SUN')
    sun_data.energy = 2.0
    sun = bpy.data.objects.new('sun', sun_data)
    sun.rotation_euler = (0.5, 0.3, 0.2)
    bpy.context.collection.objects.link(sun)
    tmp = os.path.join(OUT, f'_{name}.png')
    scene.render.filepath = tmp
    bpy.ops.render.render(write_still=True)
    img = bpy.data.images.load(tmp)
    img.file_format = 'WEBP'
    img.save(filepath=os.path.join(OUT, f'{name}.webp'), quality=90)
    bpy.data.images.remove(img)
    os.remove(tmp)


def clear_objects():
    for o in list(bpy.data.objects):
        bpy.data.objects.remove(o, do_unlink=True)


def leaves_card():
    """Broadleaf cluster: twigs with ~70 leaves, viewed from above. 1 card = ~1.6 m."""
    random.seed(3)
    leaf_mat = flat_material('leaf', '#2f4a1c', '#6a8a33')
    twig_mat = flat_material('twig', '#4a3a2a', '#5b4733')
    me = leaf_mesh('leaf', 0.16, 0.085)
    for b in range(7):
        ang = b / 7 * math.tau + random.uniform(-0.3, 0.3)
        length = random.uniform(0.45, 0.72)
        pts = [(0, 0, 0)]
        for i in range(1, 5):
            t = i / 4 * length
            pts.append((math.cos(ang) * t + random.uniform(-0.03, 0.03), math.sin(ang) * t + random.uniform(-0.03, 0.03), 0))
        stem(pts, 0.008, twig_mat)
        n = 10
        for i in range(n):
            t = (i + 1) / n * length
            px, py = math.cos(ang) * t, math.sin(ang) * t
            for side in (-1, 1):
                rz = ang - math.pi / 2 + side * random.uniform(0.5, 1.1)
                add(me, leaf_mat, Vector((px, py, random.uniform(-0.02, 0.03))), rot_z=rz,
                    tilt=random.uniform(-0.4, 0.4), scale=random.uniform(0.75, 1.25), roll=random.uniform(-0.5, 0.5))
    render_card('leaves_card', 512, 1.6)
    clear_objects()


def pine_card():
    """Fir branch seen from above, pointing +X (stem at the left edge). 2.2 m x 1.1 m.
    A main twig with dense side twigs, every twig thickly covered in needles."""
    random.seed(7)
    needle_mat = flat_material('needle', '#1b3016', '#3d5826')
    twig_mat = flat_material('ptwig', '#3f3022', '#55412d')
    needle = leaf_mesh('needle', 0.11, 0.014, segments=3, bend=0.0)

    def twig(x0, y0, ang, ln, spacing):
        x1, y1 = x0 + math.cos(ang) * ln, y0 + math.sin(ang) * ln
        stem([(x0, y0, 0), (x1, y1, 0)], 0.005, twig_mat)
        steps = max(2, int(ln / spacing))
        for i in range(steps):
            t = i / steps
            px, py = x0 + (x1 - x0) * t, y0 + (y1 - y0) * t
            taper = 1.0 - 0.45 * t
            for side in (-1, 1):
                add(needle, needle_mat, Vector((px, py, random.uniform(-0.015, 0.015))),
                    rot_z=ang - math.pi / 2 + side * random.uniform(0.45, 0.9),
                    tilt=random.uniform(-0.5, 0.5), scale=taper * random.uniform(0.8, 1.25))

    main_len = 2.05
    x0 = -1.08
    twig(x0, 0, 0.0, main_len, 0.012)
    k = 0.12
    while k < main_len - 0.1:
        t = k / main_len
        for side in (-1, 1):
            ln = (1.0 - t) * 0.55 + 0.08 + random.uniform(-0.05, 0.05)
            twig(x0 + k, 0, side * random.uniform(0.75, 0.95), ln, 0.014)
        k += random.uniform(0.09, 0.13)
    render_card('pine_card', 512, 2.2, height=256)
    clear_objects()


def grass_card():
    """A clump of grass blades seen from the side (blades point +Y in the image). 1 m wide, 0.5 m tall."""
    random.seed(11)
    blade_mat = flat_material('blade', '#3d5222', '#7d8a44')
    for i in range(70):
        h = random.uniform(0.18, 0.46)
        me = leaf_mesh(f'blade{i}', h, random.uniform(0.012, 0.022), segments=5, bend=random.uniform(-0.6, 0.6))
        x = random.gauss(0, 0.17)
        add(me, blade_mat, Vector((x, -0.24, random.uniform(-0.1, 0.1))), rot_z=random.uniform(-0.35, 0.35))
    render_card('grass_card', 256, 1.0, center=(0, 0), height=128)
    clear_objects()


def main():
    reset_scene()
    leaves_card()
    pine_card()
    grass_card()
    print('[cards] done', flush=True)


main()
