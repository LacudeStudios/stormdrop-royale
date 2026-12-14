"""
Model the island's props in Blender and export them to one glTF binary:
apps/client/public/assets/models/world.glb

Objects (each at the origin, Y-up after export, metres):
  tree_broad_{a,b}[_lod1]   broadleaf trees: bark tubes + leaf cards
  tree_pine_{a,b}[_lod1]    firs: tapered trunk + whorls of branch cards
  rock_{a,b,c}              displaced boulders with baked AO in vertex colour
  crate                     1 m loot crate, base at y=0
  window                    frame, sills and glass for a 1.4 x 1.2 m opening in a 0.3 m wall (outside = +Z)
  door                      jambs and trim for a 1.7 x 2.5 m doorway (outside = +Z)
  ac_unit, roof_vent, chimney   rooftop clutter

Material names are a contract with the client (apps/client/src/game/assets.ts),
which swaps them for its own textured materials.

Run: blender -b --factory-startup --python tools/blender/models.py
"""
import math
import os
import random
import sys

import bmesh
import bpy
from mathutils import Matrix, Vector

sys.path.insert(0, os.path.dirname(__file__))
from lib.common import ASSETS, ensure_dir, reset_scene, update_manifest  # noqa: E402

OUT_DIR = ensure_dir(os.path.join(ASSETS, 'models'))
MATS = {}


def mat(name):
    if name not in MATS:
        m = bpy.data.materials.new(name)
        MATS[name] = m
    return MATS[name]


class MeshBuilder:
    """Accumulates geometry for one object with per-face material, UVs and vertex colours."""

    def __init__(self, name):
        self.name = name
        self.bm = bmesh.new()
        self.uv = self.bm.loops.layers.uv.new('UVMap')
        self.col = self.bm.loops.layers.float_color.new('Color')
        self.mat_index = {}
        self.custom_normals = {}  # loop -> normal (only for foliage)

    def _mi(self, name):
        if name not in self.mat_index:
            self.mat_index[name] = len(self.mat_index)
        return self.mat_index[name]

    def face(self, coords, uvs, material, color=(1, 1, 1, 1)):
        verts = [self.bm.verts.new(c) for c in coords]
        f = self.bm.faces.new(verts)
        f.material_index = self._mi(material)
        for i, loop in enumerate(f.loops):
            loop[self.uv].uv = uvs[i]
            loop[self.col] = color if len(color) == 4 else (*color, 1)
        return f

    def box(self, x0, y0, z0, x1, y1, z1, material, uv_scale=1.0, color=(1, 1, 1, 1)):
        """Axis-aligned box (Blender coords, Z up) with world-scaled box-mapped UVs."""
        s = 1.0 / uv_scale
        P = [Vector((x, y, z)) for z in (z0, z1) for y in (y0, y1) for x in (x0, x1)]
        quads = [
            ((0, 2, 3, 1), 'z'), ((4, 5, 7, 6), 'z'),
            ((0, 1, 5, 4), 'y'), ((2, 6, 7, 3), 'y'),
            ((0, 4, 6, 2), 'x'), ((1, 3, 7, 5), 'x'),
        ]
        for idx, axis in quads:
            pts = [P[i] for i in idx]
            if axis == 'z':
                uvs = [(p.x * s, p.y * s) for p in pts]
            elif axis == 'y':
                uvs = [(p.x * s, p.z * s) for p in pts]
            else:
                uvs = [(p.y * s, p.z * s) for p in pts]
            self.face(pts, uvs, material, color)

    def tube(self, pts, radii, sides, material, uv_tile=1.5, cap=False, color=(1, 1, 1, 1)):
        """Tapered tube through points (parallel-transport frames), bark-style UVs."""
        rings = []
        prev_n = None
        dist = 0.0
        vcoord = []
        for i, p in enumerate(pts):
            if i < len(pts) - 1:
                t = (pts[i + 1] - p).normalized()
            else:
                t = (p - pts[i - 1]).normalized()
            if prev_n is None:
                ref = Vector((0, 0, 1)) if abs(t.z) < 0.9 else Vector((1, 0, 0))
                n = t.cross(ref).normalized()
            else:
                n = (prev_n - t * prev_n.dot(t)).normalized()
            b = t.cross(n)
            prev_n = n
            if i > 0:
                dist += (p - pts[i - 1]).length
            vcoord.append(dist / uv_tile)
            ring = []
            for k in range(sides + 1):
                a = k / sides * math.tau
                ring.append(p + (n * math.cos(a) + b * math.sin(a)) * radii[i])
            rings.append(ring)
        circ = max(radii[0] * math.tau / uv_tile, 0.25)
        for i in range(len(rings) - 1):
            for k in range(sides):
                coords = [rings[i][k], rings[i][k + 1], rings[i + 1][k + 1], rings[i + 1][k]]
                uvs = [(k / sides * circ, vcoord[i]), ((k + 1) / sides * circ, vcoord[i]),
                       ((k + 1) / sides * circ, vcoord[i + 1]), (k / sides * circ, vcoord[i + 1])]
                self.face(coords, uvs, material, color)
        if cap:
            last = rings[-1][:-1]
            self.face(list(reversed(last)), [(0.5, 0.5)] * len(last), material, color)

    def card(self, center, axis_u, axis_v, material, uv_rect=(0, 0, 1, 1), color=(1, 1, 1, 1), normal=None):
        """Quad centred on `center` spanning +-axis_u/2, +-axis_v/2 (or anchored when center is a corner)."""
        u0, v0, u1, v1 = uv_rect
        c = [center - axis_u / 2 - axis_v / 2, center + axis_u / 2 - axis_v / 2,
             center + axis_u / 2 + axis_v / 2, center - axis_u / 2 + axis_v / 2]
        uvs = [(u0, v0), (u1, v0), (u1, v1), (u0, v1)]
        f = self.face(c, uvs, material, color)
        if normal is not None:
            f.smooth = True
            for loop in f.loops:
                self.custom_normals[loop] = normal
        return f

    def build(self, smooth=False):
        me = bpy.data.meshes.new(self.name)
        # Remember custom normals per loop before bmesh is written (loop order is preserved).
        loop_normals = []
        if self.custom_normals:
            for f in self.bm.faces:
                for loop in f.loops:
                    loop_normals.append(self.custom_normals.get(loop))
        self.bm.to_mesh(me)
        self.bm.free()
        order = sorted(self.mat_index.items(), key=lambda kv: kv[1])
        for name, _ in order:
            me.materials.append(mat(name))
        if smooth:
            for p in me.polygons:
                p.use_smooth = True
        if loop_normals:
            for p in me.polygons:
                p.use_smooth = True
            me.update()
            # A zero vector keeps Blender's own normal for that corner (bark, trunks).
            me.normals_split_custom_set([tuple(n) if n is not None else (0.0, 0.0, 0.0) for n in loop_normals])
        obj = bpy.data.objects.new(self.name, me)
        bpy.context.collection.objects.link(obj)
        return obj


# ----------------------------------------------------------------------------- trees
def leaf_shade(p, centre, radius):
    """Fake ambient occlusion for foliage: darker inside and underneath the crown."""
    d = (p - centre)
    radial = min(1.0, Vector((d.x / radius.x, d.y / radius.y, d.z / radius.z)).length)
    up = max(0.0, min(1.0, 0.5 + d.z / (2 * radius.z)))
    s = 0.45 + 0.35 * radial + 0.25 * up
    return (min(1.0, s), min(1.0, s), min(1.0, s), 1.0)


def broadleaf(name, seed, lod):
    rnd = random.Random(seed)
    mb = MeshBuilder(name)
    sides_trunk = 7 if lod == 0 else 5
    trunk_h = rnd.uniform(2.9, 3.5)
    # Trunk, slightly wobbling.
    pts = [Vector((0, 0, -0.4))]
    for i in range(1, 5):
        z = trunk_h * i / 4
        pts.append(Vector((rnd.uniform(-0.08, 0.08), rnd.uniform(-0.08, 0.08), z)))
    mb.tube(pts, [0.42, 0.34, 0.31, 0.29, 0.26], sides_trunk, 'bark')
    top = pts[-1]
    crown_c = Vector((0, 0, trunk_h + rnd.uniform(2.6, 3.1)))
    crown_r = Vector((rnd.uniform(3.2, 3.8), rnd.uniform(3.2, 3.8), rnd.uniform(2.6, 3.0)))
    tips = []
    limbs = rnd.randint(3, 4)
    for li in range(limbs):
        ang = li / limbs * math.tau + rnd.uniform(-0.4, 0.4)
        out = rnd.uniform(1.6, 2.6)
        rise = rnd.uniform(2.4, 3.6)
        end = top + Vector((math.cos(ang) * out, math.sin(ang) * out, rise))
        mid = top.lerp(end, 0.5) + Vector((0, 0, -0.3))
        mb.tube([top, mid, end], [0.22, 0.14, 0.06], 5 if lod == 0 else 4, 'bark')
        tips.append(end)
        if lod == 0:
            for _ in range(rnd.randint(2, 3)):
                base = top.lerp(end, rnd.uniform(0.35, 0.8))
                a2 = ang + rnd.uniform(-1.1, 1.1)
                ln = rnd.uniform(1.0, 1.8)
                e2 = base + Vector((math.cos(a2) * ln, math.sin(a2) * ln, rnd.uniform(0.3, 1.0)))
                mb.tube([base, e2], [0.07, 0.025], 4, 'bark')
                tips.append(e2)
    # Leaf cards: clustered around branch tips and spread through the crown shell.
    count = 95 if lod == 0 else 26
    size_k = 1.0 if lod == 0 else 1.6
    for i in range(count):
        if i < len(tips) * 2:
            p = tips[i % len(tips)] + Vector((rnd.uniform(-0.6, 0.6), rnd.uniform(-0.6, 0.6), rnd.uniform(-0.3, 0.5)))
        else:
            while True:
                d = Vector((rnd.uniform(-1, 1), rnd.uniform(-1, 1), rnd.uniform(-1, 1)))
                if 0.35 < d.length <= 1.0:
                    break
            p = crown_c + Vector((d.x * crown_r.x, d.y * crown_r.y, d.z * crown_r.z)) * rnd.uniform(0.55, 0.95)
        outward = (p - crown_c)
        outward = Vector((outward.x / crown_r.x, outward.y / crown_r.y, outward.z / crown_r.z)).normalized()
        nrm = (outward + Vector((0, 0, 0.5))).normalized()
        # Random card orientation, biased to face outward so the crown looks full from every side.
        rv = Vector((rnd.uniform(-1, 1), rnd.uniform(-1, 1), rnd.uniform(-1, 1))).normalized()
        face_n = (outward * 0.6 + rv * 0.7).normalized()
        ref = Vector((0, 0, 1)) if abs(face_n.z) < 0.95 else Vector((1, 0, 0))
        au = face_n.cross(ref).normalized()
        av = face_n.cross(au).normalized()
        spin = rnd.uniform(0, math.tau)
        au, av = au * math.cos(spin) + av * math.sin(spin), av * math.cos(spin) - au * math.sin(spin)
        s = rnd.uniform(1.8, 2.5) * size_k
        mb.card(p, au * s, av * s, 'leaves', color=leaf_shade(p, crown_c, crown_r), normal=nrm)
    return mb.build()


def pine(name, seed, lod):
    rnd = random.Random(seed)
    mb = MeshBuilder(name)
    h = rnd.uniform(11.0, 13.5)
    sides = 7 if lod == 0 else 4
    pts = [Vector((0, 0, -0.4 + h * i / 5)) for i in range(6)]
    for p in pts[1:-1]:
        p.x += rnd.uniform(-0.05, 0.05)
        p.y += rnd.uniform(-0.05, 0.05)
    mb.tube(pts, [0.38, 0.3, 0.23, 0.15, 0.08, 0.02], sides, 'bark')
    base_y = 1.9
    spacing = 0.5 if lod == 0 else 1.1
    per_whorl = (5, 6) if lod == 0 else (4, 5)
    width_k = 1.1 if lod == 0 else 1.5
    lmax = rnd.uniform(2.8, 3.3)
    y = base_y
    while y < h - 0.6:
        t = (y - base_y) / (h - base_y)
        length = lmax * (1 - t) ** 0.85 + 0.45
        n = rnd.randint(*per_whorl)
        a0 = rnd.uniform(0, math.tau)
        droop = math.radians(10 + 25 * (1 - t))
        for k in range(n):
            ang = a0 + k / n * math.tau + rnd.uniform(-0.2, 0.2)
            d = Vector((math.cos(ang) * math.cos(droop), math.sin(ang) * math.cos(droop), -math.sin(droop)))
            side = Vector((-math.sin(ang), math.cos(ang), 0))
            start = Vector((0, 0, y)) + d * 0.08
            centre = start + d * (length / 2)
            nrm = (Vector((d.x, d.y, 0)).normalized() + Vector((0, 0, 0.6))).normalized()
            shade = 0.55 + 0.45 * min(1.0, t * 1.2 + 0.25)
            # Two crossed cards per branch so the tree reads as solid from the side as well as above.
            base_roll = rnd.uniform(-0.3, 0.3)
            for roll in (base_roll, base_roll + math.radians(rnd.uniform(65, 90))):
                up = d.cross(side).normalized()
                w_axis = (side * math.cos(roll) + up * math.sin(roll)) * (length * 0.5 * width_k)
                flip = rnd.random() < 0.5
                uv = (0.01, 1, 0.95, 0) if flip else (0.01, 0, 0.95, 1)
                mb.card(centre, d * length, w_axis, 'pine', uv_rect=uv, color=(shade, shade, shade, 1), normal=nrm)
        y += spacing * rnd.uniform(0.85, 1.15)
    # Leader: two crossed vertical cards at the top.
    for k in range(2):
        ang = k * math.pi / 2
        d = Vector((0, 0, 1))
        w = Vector((math.cos(ang), math.sin(ang), 0)) * 0.9
        mb.card(Vector((0, 0, h - 0.4)), d * 1.8, w, 'pine', uv_rect=(0.01, 0, 0.95, 1), normal=Vector((0, 0, 1)))
    return mb.build()


# ----------------------------------------------------------------------------- rocks
def rock(name, seed):
    rnd = random.Random(seed)
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=4, radius=1.0)
    obj = bpy.context.active_object
    obj.name = name
    obj.data.name = name
    tex = bpy.data.textures.new(f'{name}_vor', 'VORONOI')
    tex.noise_scale = rnd.uniform(0.55, 0.8)
    tex.distance_metric = 'DISTANCE'
    d = obj.modifiers.new('big', 'DISPLACE')
    d.texture = tex
    d.strength = rnd.uniform(0.35, 0.5)
    d.texture_coords = 'LOCAL'
    tex2 = bpy.data.textures.new(f'{name}_clouds', 'CLOUDS')
    tex2.noise_scale = 0.35
    tex2.noise_depth = 4
    d2 = obj.modifiers.new('detail', 'DISPLACE')
    d2.texture = tex2
    d2.strength = 0.12
    d2.texture_coords = 'LOCAL'
    bpy.ops.object.modifier_apply(modifier='big')
    bpy.ops.object.modifier_apply(modifier='detail')
    # Fit to the collider footprint: x +-0.95, y +-0.85, z -0.4..0.95, flat-ish base.
    me = obj.data
    xs = [v.co.x for v in me.vertices]
    ys = [v.co.y for v in me.vertices]
    zs = [v.co.z for v in me.vertices]
    cx, cy = (max(xs) + min(xs)) / 2, (max(ys) + min(ys)) / 2
    sx, sy = 1.9 / (max(xs) - min(xs)), 1.7 / (max(ys) - min(ys))
    zmin, zmax = min(zs), max(zs)
    sz = rnd.uniform(1.1, 1.35) / (zmax - zmin)
    for v in me.vertices:
        z = (v.co.z - zmin) * sz - 0.4
        z = max(z, -0.4 + 0.12 * (z + 0.4))  # squash the underside
        v.co = Vector(((v.co.x - cx) * sx, (v.co.y - cy) * sy, z))
    dec = obj.modifiers.new('dec', 'DECIMATE')
    dec.ratio = 0.35
    bpy.ops.object.modifier_apply(modifier='dec')
    for p in me.polygons:
        p.use_smooth = True
    me.materials.append(mat('rock'))
    # Bake ambient occlusion into a colour attribute (crevices darker).
    me.color_attributes.new('Color', 'FLOAT_COLOR', 'CORNER')
    me.color_attributes.active_color = me.color_attributes['Color']
    m = mat('rock')
    if not m.node_tree.nodes.get('Principled BSDF'):
        m.node_tree.nodes.new('ShaderNodeBsdfPrincipled')
    scene = bpy.context.scene
    scene.cycles.samples = 64
    scene.render.bake.target = 'VERTEX_COLORS'
    for o in bpy.context.selected_objects:
        o.select_set(False)
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.bake(type='AO')
    scene.render.bake.target = 'IMAGE_TEXTURES'
    return obj


# ----------------------------------------------------------------------------- crate
def crate():
    mb = MeshBuilder('crate')
    h = 0.5
    P = [Vector((x, y, z)) for z in (0, 1) for y in (-h, h) for x in (-h, h)]
    faces = [(0, 2, 3, 1), (4, 5, 7, 6), (0, 1, 5, 4), (3, 2, 6, 7), (2, 0, 4, 6), (1, 3, 7, 5)]
    for idx in faces:
        mb.face([P[i] for i in idx], [(0, 0), (1, 0), (1, 1), (0, 1)], 'crate')
    obj = mb.build()
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-4)
    bm.to_mesh(obj.data)
    bm.free()
    bev = obj.modifiers.new('bevel', 'BEVEL')
    bev.width = 0.025
    bev.segments = 1
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.modifier_apply(modifier='bevel')
    return obj


# ----------------------------------------------------------------------------- building kit
WALL_HALF = 0.15


def window():
    """Opening x -0.7..0.7, z 0..1.2 (height), wall y -0.15..0.15, outside = +Y in Blender (+Z in glTF)."""
    mb = MeshBuilder('window')
    w, hgt, f = 0.7, 1.2, 0.07
    fy0, fy1 = 0.0, 0.09  # frame depth, near the outer face
    mb.box(-w, fy0, 0, -w + f, fy1, hgt, 'trim')
    mb.box(w - f, fy0, 0, w, fy1, hgt, 'trim')
    mb.box(-w, fy0, 0, w, fy1, f, 'trim')
    mb.box(-w, fy0, hgt - f, w, fy1, hgt, 'trim')
    mb.box(-0.03, fy0 + 0.01, f, 0.03, fy1 - 0.01, hgt - f, 'trim')          # mullion
    mb.box(-w + f, fy0 + 0.01, 0.74, w - f, fy1 - 0.01, 0.79, 'trim')        # transom
    # Exterior sill (projects past the wall face) and architrave.
    mb.box(-w - 0.08, WALL_HALF - 0.12, -0.07, w + 0.08, WALL_HALF + 0.07, 0.0, 'sill')
    t = 0.09
    mb.box(-w - t, WALL_HALF, 0.0, -w, WALL_HALF + 0.025, hgt + t, 'trim')
    mb.box(w, WALL_HALF, 0.0, w + t, WALL_HALF + 0.025, hgt + t, 'trim')
    mb.box(-w - t, WALL_HALF, hgt, w + t, WALL_HALF + 0.035, hgt + t + 0.03, 'trim')
    # Interior stool.
    mb.box(-w - 0.05, -WALL_HALF - 0.05, -0.03, w + 0.05, 0.0, 0.0, 'trim')
    # Glass: one pane per light, set into the frame.
    gy = 0.045
    for (x0, x1) in ((-w + f, -0.03), (0.03, w - f)):
        for (z0, z1) in ((f, 0.74), (0.79, hgt - f)):
            mb.face([Vector((x0, gy, z0)), Vector((x1, gy, z0)), Vector((x1, gy, z1)), Vector((x0, gy, z1))],
                    [(0, 0), (1, 0), (1, 1), (0, 1)], 'glass')
    return mb.build()


def door():
    """Doorway x -0.85..0.85, z 0..2.5, wall y -0.15..0.15, outside = +Y in Blender."""
    mb = MeshBuilder('door')
    w, hgt, lin = 0.85, 2.5, 0.035
    mb.box(-w, -WALL_HALF, 0, -w + lin, WALL_HALF, hgt, 'trim')
    mb.box(w - lin, -WALL_HALF, 0, w, WALL_HALF, hgt, 'trim')
    mb.box(-w, -WALL_HALF, hgt - lin, w, WALL_HALF, hgt, 'trim')
    t = 0.12
    for sgn in (1, -1):
        y0, y1 = (WALL_HALF, WALL_HALF + 0.03) if sgn > 0 else (-WALL_HALF - 0.03, -WALL_HALF)
        mb.box(-w - t, y0, 0, -w, y1, hgt + t, 'trim')
        mb.box(w, y0, 0, w + t, y1, hgt + t, 'trim')
        mb.box(-w - t, y0, hgt, w + t, y1, hgt + t, 'trim')
    mb.box(-w, -WALL_HALF, 0, w, WALL_HALF + 0.06, 0.02, 'sill')  # threshold
    return mb.build()


def ac_unit():
    mb = MeshBuilder('ac_unit')
    mb.box(-0.5, -0.35, 0, 0.5, 0.35, 0.75, 'metal', uv_scale=1.0)
    mb.box(-0.55, -0.4, -0.05, 0.55, 0.4, 0.0, 'darkmetal')
    obj = mb.build()
    # Fan grille on top.
    bpy.ops.mesh.primitive_cylinder_add(vertices=16, radius=0.28, depth=0.04, location=(0, 0, 0.77))
    fan = bpy.context.active_object
    fan.data.materials.append(mat('darkmetal'))
    return join([obj, fan], 'ac_unit')


def roof_vent():
    bpy.ops.mesh.primitive_cylinder_add(vertices=10, radius=0.12, depth=0.9, location=(0, 0, 0.45))
    pipe = bpy.context.active_object
    pipe.data.materials.append(mat('metal'))
    bpy.ops.mesh.primitive_cone_add(vertices=10, radius1=0.26, radius2=0.04, depth=0.22, location=(0, 0, 1.0))
    cap = bpy.context.active_object
    cap.data.materials.append(mat('darkmetal'))
    return join([pipe, cap], 'roof_vent')


def chimney():
    mb = MeshBuilder('chimney')
    mb.box(-0.35, -0.35, -0.2, 0.35, 0.35, 1.3, 'brick', uv_scale=2.25)
    mb.box(-0.42, -0.42, 1.3, 0.42, 0.42, 1.4, 'concrete', uv_scale=4.0)
    mb.box(-0.12, -0.12, 1.4, 0.12, 0.12, 1.6, 'darkmetal')
    return mb.build()


def join(objs, name):
    for o in bpy.context.selected_objects:
        o.select_set(False)
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.object.join()
    obj = bpy.context.active_object
    obj.name = name
    obj.data.name = name
    return obj


def main():
    reset_scene()
    made = []
    for name, seed in (('tree_broad_a', 101), ('tree_broad_b', 202)):
        made.append(broadleaf(name, seed, 0))
        made.append(broadleaf(name + '_lod1', seed, 1))
    for name, seed in (('tree_pine_a', 303), ('tree_pine_b', 404)):
        made.append(pine(name, seed, 0))
        made.append(pine(name + '_lod1', seed, 1))
    for name, seed in (('rock_a', 1), ('rock_b', 2), ('rock_c', 3)):
        made.append(rock(name, seed))
    made += [crate(), window(), door(), ac_unit(), roof_vent(), chimney()]

    stats = {}
    for o in made:
        o.data.update()
        tris = sum(len(p.vertices) - 2 for p in o.data.polygons)
        stats[o.name] = tris
        print(f'[models] {o.name}: {tris} tris', flush=True)

    for o in bpy.context.selected_objects:
        o.select_set(False)
    for o in made:
        o.select_set(True)
    path = os.path.join(OUT_DIR, 'world.glb')
    bpy.ops.export_scene.gltf(
        filepath=path, export_format='GLB', use_selection=True, export_apply=True,
        export_yup=True, export_texcoords=True, export_normals=True, export_materials='EXPORT',
        export_vertex_color='ACTIVE', export_cameras=False, export_lights=False,
    )
    update_manifest('models', {'file': 'models/world.glb', 'triangles': stats})
    print('[models] wrote', path, flush=True)


main()
