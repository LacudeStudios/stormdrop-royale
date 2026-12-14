"""
Model the weapons and floor pickups and export them to one glTF binary:
apps/client/public/assets/models/items.glb

Weapons (grip at the origin, barrel pointing forward = -Z in the game, metres):
  weapon_pistol, weapon_smg, weapon_ar, weapon_shotgun, weapon_sniper
Pickups (base at y=0, centred):
  item_bandage, item_medkit, item_shield_small, item_shield_big
  ammo_light, ammo_medium, ammo_heavy, ammo_shells

Hard-surface modelling from bevelled primitives with PBR materials (metal, polymer, wood,
glass). Bevels catch the light so the shapes read at game distances.

Run: blender -b --factory-startup --python tools/blender/weapons.py
"""
import math
import os
import sys

import bpy

sys.path.insert(0, os.path.dirname(__file__))
from lib.common import ASSETS, ensure_dir, reset_scene, srgb, update_manifest  # noqa: E402

OUT_DIR = ensure_dir(os.path.join(ASSETS, 'models'))
MATS = {}


def material(name, color, metal=0.0, rough=0.5, emit=None, emit_strength=0.0, alpha=1.0):
    if name in MATS:
        return MATS[name]
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = (*srgb(color), 1)
    b.inputs['Metallic'].default_value = metal
    b.inputs['Roughness'].default_value = rough
    if emit:
        b.inputs['Emission Color'].default_value = (*srgb(emit), 1)
        b.inputs['Emission Strength'].default_value = emit_strength
    if alpha < 1:
        b.inputs['Alpha'].default_value = alpha
        m.blend_method = 'BLEND' if hasattr(m, 'blend_method') else None
    MATS[name] = m
    return m


def M():
    return {
        'gunmetal': material('it_gunmetal', '#2c3036', metal=0.85, rough=0.32),
        'steel': material('it_steel', '#8d949c', metal=0.9, rough=0.25),
        'polymer': material('it_polymer', '#1c1e21', rough=0.62),
        'tan': material('it_tan', '#a08560', rough=0.55),
        'olive': material('it_olive', '#4d5638', rough=0.55),
        'wood': material('it_wood', '#6e4426', rough=0.45),
        'red': material('it_red', '#c0262b', rough=0.4),
        'white': material('it_white', '#e9e6df', rough=0.5),
        'lens': material('it_lens', '#1a4d75', metal=0.2, rough=0.05, emit='#3aa0ff', emit_strength=1.5),
        'shield': material('it_shield', '#2a7bff', rough=0.1, emit='#3d8cff', emit_strength=3.0),
        'glass': material('it_glass', '#cfe6ff', rough=0.05, alpha=0.45),
        'brass': material('it_brass', '#b8893a', metal=0.9, rough=0.3),
        'volt': material('it_volt', '#ffd400', rough=0.45),
        'cloth': material('it_cloth', '#d8cdb5', rough=0.9),
        'ammo_light': material('it_ammo_light', '#c9a227', rough=0.5),
        'ammo_medium': material('it_ammo_medium', '#3f7d3a', rough=0.5),
        'ammo_heavy': material('it_ammo_heavy', '#2f5c99', rough=0.5),
        'ammo_shells': material('it_ammo_shells', '#a33a2a', rough=0.5),
    }


def bevel(o, width=0.004, segs=2):
    mod = o.modifiers.new('bevel', 'BEVEL')
    mod.width = width
    mod.segments = segs
    mod.limit_method = 'ANGLE'
    o.modifiers.new('wn', 'WEIGHTED_NORMAL').keep_sharp = True
    return o


def box(size, loc, mat, bev=0.004, rot=(0, 0, 0)):
    """Box of `size` (x, y, z) centred at `loc`. Blender axes: +Y = forward (barrel), +Z = up."""
    bpy.ops.mesh.primitive_cube_add(size=1, location=loc, rotation=rot)
    o = bpy.context.active_object
    o.scale = size
    bpy.ops.object.transform_apply(scale=True)
    o.data.materials.append(mat)
    return bevel(o, bev)


def cyl(radius, depth, loc, mat, axis='Y', verts=20, bev=0.002):
    rot = {'X': (0, math.pi / 2, 0), 'Y': (math.pi / 2, 0, 0), 'Z': (0, 0, 0)}[axis]
    bpy.ops.mesh.primitive_cylinder_add(vertices=verts, radius=radius, depth=depth, location=loc, rotation=rot)
    o = bpy.context.active_object
    o.data.materials.append(mat)
    bpy.ops.object.shade_smooth()
    return bevel(o, bev, 1)


def join(objs, name):
    bpy.ops.object.select_all(action='DESELECT')
    for o in objs:
        o.select_set(True)
        bpy.context.view_layer.objects.active = o
        for mod in list(o.modifiers):
            bpy.ops.object.modifier_apply(modifier=mod.name)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.object.join()
    o = bpy.context.active_object
    o.name = name
    o.data.name = name
    return o


# ---------------------------------------------------------------- weapons
# Grip at the origin; the hand holds around z in [-0.1, 0]. Barrel along +Y.

def pistol(m):
    p = [
        box((0.034, 0.19, 0.036), (0, 0.06, 0.035), m['gunmetal'], 0.003),   # slide
        box((0.03, 0.15, 0.03), (0, 0.04, 0.006), m['polymer']),              # frame
        box((0.03, 0.045, 0.11), (0, -0.015, -0.045), m['polymer'], 0.006, (-0.25, 0, 0)),  # grip
        cyl(0.007, 0.03, (0, 0.165, 0.035), m['steel']),                      # muzzle
        box((0.006, 0.03, 0.022), (0, 0.035, -0.012), m['polymer'], 0.002),   # trigger guard
    ]
    return join(p, 'weapon_pistol')


def smg(m):
    p = [
        box((0.05, 0.3, 0.06), (0, 0.08, 0.03), m['polymer'], 0.006),         # receiver
        box((0.04, 0.12, 0.03), (0, 0.04, 0.07), m['gunmetal'], 0.003),       # top rail
        cyl(0.014, 0.12, (0, 0.28, 0.04), m['gunmetal']),                     # barrel shroud
        box((0.032, 0.04, 0.12), (0, 0.0, -0.06), m['polymer'], 0.006, (-0.2, 0, 0)),     # grip
        box((0.028, 0.035, 0.18), (0, 0.11, -0.08), m['gunmetal'], 0.003, (0.08, 0, 0)),  # magazine
        box((0.03, 0.18, 0.03), (0, -0.14, 0.04), m['tan'], 0.004),           # stock bar
        box((0.04, 0.03, 0.08), (0, -0.23, 0.02), m['tan'], 0.006),           # stock pad
        box((0.012, 0.03, 0.03), (0, 0.17, 0.085), m['steel'], 0.002),        # sight
    ]
    return join(p, 'weapon_smg')


def ar(m):
    p = [
        box((0.055, 0.34, 0.07), (0, 0.05, 0.03), m['gunmetal'], 0.005),      # upper receiver
        box((0.05, 0.2, 0.05), (0, 0.32, 0.035), m['olive'], 0.008),          # handguard
        cyl(0.011, 0.24, (0, 0.52, 0.04), m['gunmetal']),                     # barrel
        cyl(0.017, 0.05, (0, 0.65, 0.04), m['polymer']),                      # flash hider
        box((0.034, 0.045, 0.12), (0, -0.04, -0.06), m['polymer'], 0.006, (-0.25, 0, 0)), # grip
        box((0.03, 0.06, 0.17), (0, 0.11, -0.08), m['polymer'], 0.004, (0.25, 0, 0)),    # curved-ish magazine
        box((0.045, 0.22, 0.06), (0, -0.24, 0.02), m['olive'], 0.01),         # stock
        box((0.05, 0.03, 0.11), (0, -0.36, 0.0), m['polymer'], 0.008),        # butt pad
        box((0.03, 0.12, 0.012), (0, 0.06, 0.072), m['polymer'], 0.002),      # rail
        cyl(0.018, 0.11, (0, 0.06, 0.1), m['polymer']),                       # optic body
        cyl(0.015, 0.004, (0, 0.116, 0.1), m['lens'], verts=16),              # optic lens
    ]
    return join(p, 'weapon_ar')


def shotgun(m):
    p = [
        box((0.05, 0.3, 0.065), (0, 0.05, 0.03), m['gunmetal'], 0.005),       # receiver
        cyl(0.016, 0.5, (0, 0.44, 0.05), m['gunmetal']),                      # barrel
        cyl(0.015, 0.38, (0, 0.38, 0.015), m['steel']),                       # tube magazine
        box((0.05, 0.16, 0.05), (0, 0.32, 0.01), m['wood'], 0.012),           # pump
        box((0.034, 0.05, 0.12), (0, -0.07, -0.05), m['wood'], 0.008, (-0.3, 0, 0)),     # grip
        box((0.045, 0.26, 0.07), (0, -0.27, 0.0), m['wood'], 0.012, (0.08, 0, 0)),        # stock
        box((0.008, 0.02, 0.012), (0, 0.66, 0.072), m['brass'], 0.002),       # bead sight
    ]
    return join(p, 'weapon_shotgun')


def sniper(m):
    p = [
        box((0.05, 0.42, 0.06), (0, 0.06, 0.03), m['gunmetal'], 0.005),       # action
        cyl(0.012, 0.6, (0, 0.55, 0.045), m['gunmetal']),                     # long barrel
        cyl(0.02, 0.08, (0, 0.87, 0.045), m['polymer']),                      # muzzle brake
        box((0.055, 0.5, 0.06), (0, 0.06, -0.005), m['tan'], 0.012),          # stock body
        box((0.035, 0.05, 0.11), (0, -0.07, -0.06), m['tan'], 0.008, (-0.3, 0, 0)),     # grip
        box((0.05, 0.2, 0.09), (0, -0.3, -0.005), m['tan'], 0.015),           # butt
        cyl(0.024, 0.3, (0, 0.08, 0.115), m['polymer']),                      # scope tube
        cyl(0.03, 0.06, (0, 0.24, 0.115), m['polymer']),                      # objective bell
        cyl(0.026, 0.004, (0, 0.271, 0.115), m['lens'], verts=20),            # lens
        box((0.02, 0.03, 0.04), (0, 0.02, 0.08), m['gunmetal'], 0.003),       # scope mount
        box((0.02, 0.03, 0.04), (0, 0.15, 0.08), m['gunmetal'], 0.003),       # scope mount
        cyl(0.006, 0.05, (0.035, -0.02, 0.05), m['steel'], axis='X'),         # bolt handle
    ]
    return join(p, 'weapon_sniper')


def pickaxe(m):
    """Harvesting tool: hand grip at the origin, ash handle along +Y, steel head at the far end."""
    p = [
        cyl(0.017, 0.78, (0, 0.3, 0), m['wood'], verts=12, bev=0.004),          # handle
        cyl(0.021, 0.16, (0, -0.02, 0), m['polymer'], verts=12, bev=0.004),     # rubber grip
        cyl(0.02, 0.02, (0, -0.1, 0), m['gunmetal'], verts=12),                  # end cap
        box((0.05, 0.07, 0.07), (0, 0.66, 0), m['gunmetal'], 0.006),            # head collar
        # Pick point (up) and adze blade (down), slightly curved by stacking tapered segments.
        box((0.034, 0.05, 0.14), (0, 0.655, 0.1), m['steel'], 0.006, (0.12, 0, 0)),
        box((0.026, 0.038, 0.12), (0, 0.635, 0.22), m['steel'], 0.005, (0.3, 0, 0)),
        box((0.016, 0.024, 0.07), (0, 0.6, 0.31), m['steel'], 0.004, (0.55, 0, 0)),
        box((0.06, 0.045, 0.13), (0, 0.655, -0.1), m['steel'], 0.006, (-0.12, 0, 0)),
        box((0.08, 0.03, 0.06), (0, 0.635, -0.19), m['steel'], 0.006, (-0.3, 0, 0)),
        box((0.008, 0.03, 0.06), (0, 0.69, 0.0), m['volt'], 0.002),              # painted stripe
    ]
    return join(p, 'weapon_pickaxe')


# ---------------------------------------------------------------- pickups (base at z=0)

def bandage(m):
    p = [cyl(0.05, 0.08, (0, 0, 0.05), m['cloth'], axis='Z', verts=24),
         cyl(0.051, 0.012, (0, 0, 0.05), m['red'], axis='Z', verts=24)]
    o = join(p, 'item_bandage')
    return o


def medkit(m):
    p = [box((0.34, 0.22, 0.12), (0, 0, 0.06), m['white'], 0.015),
         box((0.12, 0.035, 0.005), (0, -0.112, 0.07), m['red'], 0.001, (math.pi / 2, 0, 0)),
         box((0.035, 0.12, 0.005), (0, 0, 0.123), m['red'], 0.001),
         box((0.12, 0.035, 0.005), (0, 0, 0.123), m['red'], 0.001),
         box((0.14, 0.03, 0.03), (0, 0, 0.135), m['polymer'], 0.008)]
    return join(p, 'item_medkit')


def flask(m, name, scale):
    s = scale
    p = [cyl(0.05 * s, 0.11 * s, (0, 0, 0.055 * s), m['shield'], axis='Z', verts=24, bev=0.01 * s),
         cyl(0.056 * s, 0.13 * s, (0, 0, 0.065 * s), m['glass'], axis='Z', verts=24, bev=0.01 * s),
         cyl(0.02 * s, 0.05 * s, (0, 0, 0.15 * s), m['glass'], axis='Z', verts=16),
         cyl(0.024 * s, 0.03 * s, (0, 0, 0.18 * s), m['steel'], axis='Z', verts=16)]
    return join(p, name)


def ammo(m, kind, size):
    w, d, h = size
    p = [box((w, d, h), (0, 0, h / 2), m['ammo_' + kind], 0.01),
         box((w * 1.01, d * 0.3, h * 1.01), (0, 0, h / 2), m['polymer'], 0.004),
         box((w * 0.5, 0.02, 0.02), (0, 0, h + 0.01), m['polymer'], 0.006)]
    return join(p, 'ammo_' + kind)


def main():
    reset_scene()
    m = M()
    made = [pickaxe(m), pistol(m), smg(m), ar(m), shotgun(m), sniper(m),
            bandage(m), medkit(m), flask(m, 'item_shield_small', 0.8), flask(m, 'item_shield_big', 1.25),
            ammo(m, 'light', (0.2, 0.12, 0.1)), ammo(m, 'medium', (0.22, 0.13, 0.11)),
            ammo(m, 'heavy', (0.24, 0.14, 0.12)), ammo(m, 'shells', (0.22, 0.15, 0.1))]
    stats = {}
    for o in made:
        o.data.update()
        stats[o.name] = sum(len(p.vertices) - 2 for p in o.data.polygons)
        print(f'[items] {o.name}: {stats[o.name]} tris', flush=True)
    bpy.ops.object.select_all(action='DESELECT')
    for o in made:
        o.select_set(True)
    path = os.path.join(OUT_DIR, 'items.glb')
    bpy.ops.export_scene.gltf(
        filepath=path, export_format='GLB', use_selection=True, export_apply=True,
        export_yup=True, export_normals=True, export_materials='EXPORT',
        export_cameras=False, export_lights=False,
    )
    update_manifest('items', {'file': 'models/items.glb', 'triangles': stats})
    print('[items] wrote', path, flush=True)


main()
