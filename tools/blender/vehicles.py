"""
The drop vehicles, built from downloaded free models and exported to
apps/client/public/assets/models/vehicles.glb:

  bus     - Quaternius "LowPoly Public Transport" bus (CC0) hanging under a
            Poly by Google hot-air balloon (CC-BY 3.0). Origin at the centre of the coach;
            +Y (Blender) = forward = -Z in the game; about 9 m long.
  glider  - Poly by Google paraglider (CC-BY 3.0). Origin at the rider's feet, the harness
            at shoulder height (1.45 m), wing span along X.

Credits are in CREDITS.md. Downloads live in tools/vehicles/downloads (not committed):
  pt/Public Transport/Blends/Bus.blend   https://opengameart.org/content/lowpoly-public-transport
  polypizza/7Fej0Jd3_Di.glb              https://poly.pizza/m/7Fej0Jd3_Di  (Hot air balloon)
  polypizza/3Z7vJ96JIEB.glb              https://poly.pizza/m/3Z7vJ96JIEB  (Parachute)

Run headless (does not touch an open Blender session):
  D:\\Blender\\blender.exe -b --factory-startup --python tools/blender/vehicles.py
"""
import math
import os
import sys

import bpy
from mathutils import Matrix, Vector

sys.path.insert(0, os.path.dirname(__file__))
from lib.common import ASSETS, ensure_dir, srgb, update_manifest  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
DL = os.path.join(ROOT, 'tools', 'vehicles', 'downloads')
BUS_BLEND = os.path.join(DL, 'pt', 'Public Transport', 'Blends', 'Bus.blend')
BALLOON = os.path.join(DL, 'polypizza', '7Fej0Jd3_Di.glb')
GLIDER = os.path.join(DL, 'polypizza', '3Z7vJ96JIEB.glb')
OUT_DIR = ensure_dir(os.path.join(ASSETS, 'models'))


def pbr(name, color, metal=0.0, rough=0.5, emit=None, strength=0.0):
    m = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    m.use_nodes = True
    b = next(n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    b.inputs['Base Color'].default_value = (*srgb(color), 1)
    b.inputs['Metallic'].default_value = metal
    b.inputs['Roughness'].default_value = rough
    if emit:
        b.inputs['Emission Color'].default_value = (*srgb(emit), 1)
        b.inputs['Emission Strength'].default_value = strength
    return m


def meshes(objs):
    return [o for o in objs if o.type == 'MESH']


def bounds(objs):
    pts = [o.matrix_world @ Vector(c) for o in meshes(objs) for c in o.bound_box]
    mn = Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
    mx = Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
    return mn, mx


def bake(objs, m):
    for o in meshes(objs):
        o.matrix_world = m @ o.matrix_world


def join(objs, name):
    ms = meshes(objs)
    bpy.ops.object.select_all(action='DESELECT')
    for o in ms:
        o.select_set(True)
    bpy.context.view_layer.objects.active = ms[0]
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    bpy.ops.object.join()
    o = bpy.context.active_object
    o.name = o.data.name = name
    o.parent = None
    return o


def import_glb(path):
    before = set(bpy.context.scene.objects)
    bpy.ops.import_scene.gltf(filepath=path)
    bpy.context.view_layer.update()
    new = [o for o in bpy.context.scene.objects if o not in before]
    for o in new:
        if o.parent:
            mw = o.matrix_world.copy()
            o.parent = None
            o.matrix_world = mw
    return new


def append_blend(path):
    with bpy.data.libraries.load(path) as (src, dst):
        dst.objects = [n for n in src.objects]
    for o in dst.objects:
        bpy.context.scene.collection.objects.link(o)
    # World matrices of freshly linked objects are stale until the scene is evaluated.
    bpy.context.view_layer.update()
    return list(dst.objects)


def rope(a, b, r, mat):
    a, b = Vector(a), Vector(b)
    d = b - a
    bpy.ops.mesh.primitive_cylinder_add(vertices=6, radius=r, depth=d.length, location=(a + b) / 2)
    o = bpy.context.active_object
    o.rotation_mode = 'QUATERNION'
    o.rotation_quaternion = Vector((0, 0, 1)).rotation_difference(d)
    o.data.materials.append(mat)
    return o


BUS_COLOURS = {
    'Bottom': dict(color='#1f5fd6', metal=0.3, rough=0.35),
    'Top': dict(color='#eef1f5', metal=0.1, rough=0.35),
    'Windows': dict(color='#16283a', metal=0.6, rough=0.08),
    'Details': dict(color='#ffcc12', metal=0.2, rough=0.4),
    'Bumper': dict(color='#c9ced6', metal=1.0, rough=0.2),
    'Lights': dict(color='#fff6d8', emit='#fff1c0', strength=3.0),
    'Material': dict(color='#141516', rough=0.85),  # wheels
}


def bus():
    parts = append_blend(BUS_BLEND)
    for o in meshes(parts):
        for i, m in enumerate(o.data.materials):
            key = m.name.split('.')[0]
            if key in BUS_COLOURS:
                o.data.materials[i] = pbr('bus_' + key, **BUS_COLOURS[key])
    mn, mx = bounds(parts)
    size = mx - mn
    if size.x > size.y:
        bake(parts, Matrix.Rotation(math.pi / 2, 4, 'Z'))
        mn, mx = bounds(parts)
        size = mx - mn
    k = 9.0 / size.y
    c = (mn + mx) / 2
    bake(parts, Matrix.Scale(k, 4) @ Matrix.Translation(-c))
    mn, mx = bounds(parts)
    roof = mx.z

    bal = import_glb(BALLOON)
    bmn, bmx = bounds(bal)
    kb = 15.5 / (bmx.z - bmn.z)
    bc = Vector(((bmn.x + bmx.x) / 2, (bmn.y + bmx.y) / 2, bmn.z))
    gap = 2.2
    bake(bal, Matrix.Translation((0, 0, roof + gap)) @ Matrix.Scale(kb, 4) @ Matrix.Translation(-bc))

    rope_mat = pbr('bus_rope', '#3b2a1a', rough=0.9)
    ropes = []
    top = roof + gap + 0.1
    for sx in (-1, 1):
        for sy in (-1, 1):
            ropes.append(rope((sx * 0.35, sy * 0.35, top), (sx * (mx.x - 0.25), sy * (mx.y - 0.9), roof), 0.04, rope_mat))
    return join(parts + bal + ropes, 'bus')


def glider():
    parts = import_glb(GLIDER)
    mn, mx = bounds(parts)
    size = mx - mn
    if size.y > size.x:
        bake(parts, Matrix.Rotation(math.pi / 2, 4, 'Z'))
        mn, mx = bounds(parts)
        size = mx - mn
    k = 5.0 / size.x
    c = Vector(((mn.x + mx.x) / 2, (mn.y + mx.y) / 2, mn.z))
    bake(parts, Matrix.Translation((0, 0, 1.45)) @ Matrix.Scale(k, 4) @ Matrix.Translation(-c))
    return join(parts, 'glider')


def main():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    made = [bus(), glider()]
    stats = {}
    for o in made:
        stats[o.name] = sum(len(p.vertices) - 2 for p in o.data.polygons)
        mn, mx = bounds([o])
        print(f'[vehicles] {o.name}: {stats[o.name]} tris, size {[round(v, 2) for v in (mx - mn)]}', flush=True)
    for o in list(bpy.context.scene.objects):
        if o not in made:
            bpy.data.objects.remove(o)
    bpy.ops.object.select_all(action='DESELECT')
    for o in made:
        o.select_set(True)
    path = os.path.join(OUT_DIR, 'vehicles.glb')
    bpy.ops.export_scene.gltf(
        filepath=path, export_format='GLB', use_selection=True, export_apply=True,
        export_yup=True, export_normals=True, export_materials='EXPORT',
        export_cameras=False, export_lights=False,
    )
    update_manifest('vehicles', {'file': 'models/vehicles.glb', 'triangles': stats,
                                 'credits': 'Bus: Quaternius (CC0). Balloon, parachute: Poly by Google (CC-BY 3.0).'})
    print('[vehicles] wrote', path, flush=True)
    out = os.environ.get('VEHICLE_PREVIEW')
    if out:
        render_preview(made, out)


def render_preview(objs, out):
    scene = bpy.context.scene
    scene.render.engine = 'BLENDER_EEVEE'
    scene.render.resolution_x, scene.render.resolution_y = 900, 700
    world = bpy.data.worlds.new('w')
    world.use_nodes = True
    world.node_tree.nodes['Background'].inputs['Color'].default_value = (0.55, 0.7, 0.9, 1)
    scene.world = world
    bpy.ops.object.light_add(type='SUN', rotation=(0.8, 0.2, 0.6))
    bpy.context.active_object.data.energy = 4
    bpy.ops.object.camera_add()
    cam = bpy.context.active_object
    scene.camera = cam
    for i, o in enumerate(objs):
        for other in objs:
            other.hide_render = other is not o
        mn, mx = bounds([o])
        c = (mn + mx) / 2
        r = (mx - mn).length / 2
        pos = c + Vector((1.0, 1.2, 0.35)).normalized() * r * 2.4
        cam.location = pos
        cam.rotation_mode = 'QUATERNION'
        cam.rotation_quaternion = (c - pos).to_track_quat('-Z', 'Y')
        scene.render.filepath = out.replace('.png', f'_{i}.png')
        bpy.ops.render.render(write_still=True)


main()
