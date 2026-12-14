"""
Render a line-up of the exported models with the baked textures, for review.
Run: blender -b --factory-startup --python tools/blender/preview_models.py -- --out lineup.png
"""
import os
import sys

import bpy

sys.path.insert(0, os.path.dirname(__file__))
from lib.common import ASSETS, args, reset_scene  # noqa: E402

TEX = os.path.join(ASSETS, 'textures')


def textured(m, name, alpha=False, color=None, rough=0.8, use_vcol=True):
    nt = m.node_tree
    nt.nodes.clear()
    bsdf = nt.nodes.new('ShaderNodeBsdfPrincipled')
    out = nt.nodes.new('ShaderNodeOutputMaterial')
    nt.links.new(bsdf.outputs[0], out.inputs['Surface'])
    bsdf.inputs['Roughness'].default_value = rough
    if color is not None:
        bsdf.inputs['Base Color'].default_value = (*color, 1)
        return
    img = nt.nodes.new('ShaderNodeTexImage')
    img.image = bpy.data.images.load(os.path.join(TEX, f'{name}.webp'))
    col = img.outputs['Color']
    if use_vcol:
        vc = nt.nodes.new('ShaderNodeVertexColor')
        mix = nt.nodes.new('ShaderNodeMix')
        mix.data_type = 'RGBA'
        mix.blend_type = 'MULTIPLY'
        mix.inputs['Factor'].default_value = 1
        nt.links.new(col, mix.inputs[6])
        nt.links.new(vc.outputs['Color'], mix.inputs[7])
        col = mix.outputs[2]
    nt.links.new(col, bsdf.inputs['Base Color'])
    if alpha:
        nt.links.new(img.outputs['Alpha'], bsdf.inputs['Alpha'])


def main():
    a = args()
    reset_scene()
    bpy.ops.import_scene.gltf(filepath=os.path.join(ASSETS, 'models', 'world.glb'))
    for m in bpy.data.materials:
        if m.name.startswith('leaves'):
            textured(m, 'leaves_card', alpha=True)
        elif m.name.startswith('pine'):
            textured(m, 'pine_card', alpha=True)
        elif m.name.startswith('bark'):
            textured(m, 'bark')
        elif m.name.startswith('rock'):
            textured(m, 'rock')
        elif m.name.startswith('crate'):
            textured(m, 'crate', use_vcol=False)
        elif m.name.startswith('glass'):
            textured(m, '', color=(0.15, 0.2, 0.22), rough=0.05)
        elif m.name.startswith('trim') or m.name.startswith('sill'):
            textured(m, '', color=(0.85, 0.83, 0.78), rough=0.6)
        elif 'metal' in m.name:
            textured(m, '', color=(0.4, 0.42, 0.43) if m.name.startswith('metal') else (0.12, 0.12, 0.13), rough=0.4)
        elif m.name.startswith('brick'):
            textured(m, 'brick', use_vcol=False)
        elif m.name.startswith('concrete'):
            textured(m, 'concrete', use_vcol=False)
    x = 0.0
    for o in sorted([o for o in bpy.data.objects if o.type == 'MESH'], key=lambda o: o.name):
        w = 8.0 if o.name.startswith('tree') else 2.6
        o.location.x = x + w / 2
        x += w
    bpy.ops.mesh.primitive_plane_add(size=400, location=(x / 2, 0, -0.4))
    ground = bpy.context.active_object
    gm = bpy.data.materials.new('ground')
    textured(gm, '', color=(0.25, 0.3, 0.15))
    ground.data.materials.append(gm)
    scene = bpy.context.scene
    world = bpy.data.worlds.new('w')
    scene.world = world
    sky = world.node_tree.nodes.new('ShaderNodeTexSky')
    sky.sky_type = 'MULTIPLE_SCATTERING'
    world.node_tree.links.new(sky.outputs[0], world.node_tree.nodes['Background'].inputs['Color'])
    sun_d = bpy.data.lights.new('sun', 'SUN')
    sun_d.energy = 4
    sun = bpy.data.objects.new('sun', sun_d)
    sun.rotation_euler = (0.8, 0.2, 0.6)
    scene.collection.objects.link(sun)
    cam_d = bpy.data.cameras.new('cam')
    cam_d.type = 'ORTHO'
    cam_d.ortho_scale = x * 1.02
    cam = bpy.data.objects.new('cam', cam_d)
    cam.location = (x / 2, -60, 6.5)
    cam.rotation_euler = (1.5708, 0, 0)
    scene.collection.objects.link(cam)
    scene.camera = cam
    scene.render.resolution_x = 2400
    scene.render.resolution_y = int(2400 * 15 / x)
    scene.cycles.samples = 24
    scene.view_settings.view_transform = 'AgX'
    scene.view_settings.exposure = -1.5
    sky.sun_elevation = 0.7
    scene.render.filepath = a['out']
    bpy.ops.render.render(write_still=True)


main()
