"""Bake procedural node materials into tileable image textures with Cycles."""
import os

import bpy

from .nodes import Graph


def _plane(size_m: float):
    bpy.ops.mesh.primitive_plane_add(size=size_m)
    obj = bpy.context.active_object
    return obj


def _save(img, path, quality=88):
    img.file_format = 'WEBP'
    img.save(filepath=path, quality=quality)


def bake_material(name, build, out_dir, size=1024, tile_m=2.0, normal=True,
                  bump_strength=1.0, bump_distance=0.02, small_size=512):
    """
    build(g) -> (color_socket, height_socket_or_None)
    Writes <name>.webp (albedo, sRGB) and <name>_n.webp (tangent normal) plus
    half-size copies <name>@512.webp for the low-quality preset.
    Returns a list of written file names.
    """
    scene = bpy.context.scene
    scene.cycles.samples = 4
    scene.render.bake.margin = 0
    scene.render.bake.use_clear = True

    obj = _plane(tile_m)
    mat = bpy.data.materials.new(name)
    obj.data.materials.append(mat)
    nt = mat.node_tree
    nt.nodes.clear()
    g = Graph(nt)
    color, height = build(g)
    out = g.node('ShaderNodeOutputMaterial')

    written = []

    def bake_into(img_name, colorspace, bake_type):
        img = bpy.data.images.new(img_name, size, size, alpha=False, float_buffer=False)
        img.colorspace_settings.name = colorspace
        tex = g.node('ShaderNodeTexImage')
        tex.image = img
        nt.nodes.active = tex
        for o in bpy.context.selected_objects:
            o.select_set(False)
        obj.select_set(True)
        bpy.context.view_layer.objects.active = obj
        if bake_type == 'NORMAL':
            bpy.ops.object.bake(type='NORMAL', normal_space='TANGENT')
        else:
            bpy.ops.object.bake(type='EMIT')
        return img

    # Albedo via emission.
    em = g.node('ShaderNodeEmission')
    g.feed(em.inputs['Color'], color)
    nt.links.new(em.outputs[0], out.inputs['Surface'])
    img = bake_into(name, 'sRGB', 'EMIT')
    path = os.path.join(out_dir, f'{name}.webp')
    _save(img, path)
    written.append(f'{name}.webp')
    if small_size:
        img.scale(small_size, small_size)
        _save(img, os.path.join(out_dir, f'{name}@{small_size}.webp'))
        written.append(f'{name}@{small_size}.webp')

    if normal and height is not None:
        bump = g.node('ShaderNodeBump')
        g.feed(bump.inputs['Strength'], bump_strength)
        g.feed(bump.inputs['Distance'], bump_distance)
        g.feed(bump.inputs['Height'], height)
        dif = g.node('ShaderNodeBsdfDiffuse')
        nt.links.new(bump.outputs['Normal'], dif.inputs['Normal'])
        nt.links.new(dif.outputs[0], out.inputs['Surface'])
        nimg = bake_into(f'{name}_n', 'Non-Color', 'NORMAL')
        # Normal maps are noisy (compress badly) and matter less than albedo: ship them at half size.
        nimg.scale(size // 2, size // 2)
        _save(nimg, os.path.join(out_dir, f'{name}_n.webp'), quality=85)
        written.append(f'{name}_n.webp')

    bpy.data.objects.remove(obj, do_unlink=True)
    return written
