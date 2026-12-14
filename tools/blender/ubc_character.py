"""
Default player characters from Quaternius' free CC0 packs, assembled in Blender:

* Universal Base Characters (body, eyes, brows, hairstyles, beard)
* Modular Character Outfits - Fantasy (Peasant and Ranger outfits)
* Universal Animation Library 1 + 2 (clips, retargeted by retarget.py)

Downloaded and extracted under tools/animations/ (see tools/animations/README.md).
Exports apps/client/public/assets/models/character_<VARIANT>.glb (VARIANT=male|female) holding
the body, every outfit and every hairstyle; the game shows one outfit and one hairstyle per
player and tints skin, hair and clothes.

Run in Blender (the live session through the MCP socket, or headless):

    python tools/blender/mcp_client.py exec tools/blender/ubc_character.py VARIANT=male
    blender -b --factory-startup --python tools/blender/ubc_character.py -- (VARIANT defaults to male)

PHASE=build | anim | preview | export | ship (= build + anim + export, default "all" also previews).
Everything happens in its own scene ("SD_UBC"); the user's scene is left alone.
"""
import importlib
import math
import os
import sys

import bpy
import bmesh
import numpy as np
from mathutils import Euler, Vector
from mathutils.bvhtree import BVHTree

ROOT = r"D:\Stormdrop-Royale"
sys.path.insert(0, os.path.join(ROOT, "tools", "blender"))
import retarget  # noqa: E402

importlib.reload(retarget)

VARIANT = globals().get("VARIANT", "male")
G = "Male" if VARIANT == "male" else "Female"
OUT = os.path.join(ROOT, "apps", "client", "public", "assets", "models", f"character_{VARIANT}.glb")
CACHE = os.path.join(ROOT, "tools", "blender", ".cache", "ubc_" + VARIANT)
SCENE = "SD_UBC"
FPS = 30

X = os.path.join(ROOT, "tools", "animations", "extracted")
UBC = os.path.join(X, "Universal Base Characters[Standard]")
OUTFIT_DIR = os.path.join(X, "Modular Character Outfits - Fantasy[Standard]", "Exports", "glTF (Godot-Unreal)", "Outfits")
HAIR_DIR = os.path.join(UBC, "Hairstyles", "Rigged to Head Bone", "glTF (Godot -Unreal)")
BODY = os.path.join(UBC, "Base Characters", "Godot - UE", f"Superhero_{G}_FullBody.gltf")
SKIN_TEX = os.path.join(UBC, "Base Characters", "Textures",
                        "T_Superhero_Male_Ligh.png" if G == "Male" else "T_Superhero_Female_Light_BaseColor.png")
OUTFITS = {"peasant": f"{G}_Peasant.gltf", "ranger": f"{G}_Ranger.gltf"}
# Parts left out: a hood would hide the hairstyles, the pauldron reads as fantasy armour.
SKIP_PARTS = ("Hood", "Pauldron", "Icosphere")
HAIRS = {
    "male": {"parted": "Hair_SimpleParted", "buzzed": "Hair_Buzzed", "long": "Hair_Long", "beard": "Hair_Beard"},
    "female": {"long": "Hair_Long", "buns": "Hair_Buns", "parted": "Hair_SimpleParted", "buzzed": "Hair_BuzzedFemale"},
}[VARIANT]


def log(*a):
    print("[ubc]", *a, flush=True)


def window():
    return bpy.context.window or bpy.context.window_manager.windows[0]


class InScene:
    """Show the build scene in the window while working (operators act on the window's scene)."""

    def __enter__(self):
        self.win = window()
        self.prev = self.win.scene
        self.win.scene = bpy.data.scenes[SCENE]
        return self.win.scene

    def __exit__(self, *a):
        self.win.scene = self.prev


def fresh_scene():
    # Our scenes from earlier builds (and the retired MPFB character scene) go, along with
    # the data only they used, so names like "sd_skin" come out exact for the game.
    for name in (SCENE, "SD_Character"):
        old = bpy.data.scenes.get(name)
        if old:
            for o in list(old.objects):
                bpy.data.objects.remove(o, do_unlink=True)
            bpy.data.scenes.remove(old)
    for coll in (bpy.data.meshes, bpy.data.materials, bpy.data.images, bpy.data.armatures):
        for d in list(coll):
            if d.name.lower().startswith("sd_") and d.users == 0:
                coll.remove(d)
    sc = bpy.data.scenes.new(SCENE)
    sc.render.fps = FPS
    return sc


def import_gltf(path):
    sc = bpy.data.scenes[SCENE]
    before = set(bpy.data.objects)
    with bpy.context.temp_override(window=window(), scene=sc):
        bpy.ops.import_scene.gltf(filepath=path)
    new = [o for o in bpy.data.objects if o not in before]
    arm = next(o for o in new if o.type == 'ARMATURE')
    meshes = []
    for o in new:
        if o.type == 'MESH' and any(s in o.name for s in SKIP_PARTS):
            bpy.data.objects.remove(o, do_unlink=True)
        elif o.type == 'MESH':
            meshes.append(o)
    return arm, meshes


def arm_obj():
    return bpy.data.objects["SD_Armature"]


def conform(src_arm, meshes, dst_arm):
    """Re-fit meshes skinned to src_arm onto dst_arm: pose src_arm's bones where dst_arm's rest
    bones are, bake that into the meshes, then skin them to dst_arm."""
    vl = bpy.context.view_layer
    for b in retarget.bones_in_order(src_arm):
        if b.name in dst_arm.data.bones:
            pb = src_arm.pose.bones[b.name]
            pb.rotation_mode = 'QUATERNION'
            pb.matrix = dst_arm.data.bones[b.name].matrix_local
            vl.update()
    for o in meshes:
        if o.data.shape_keys:
            o.shape_key_clear()  # the game doesn't use them; they block baking the fit
        mod = next(m for m in o.modifiers if m.type == 'ARMATURE')
        with bpy.context.temp_override(object=o, active_object=o):
            bpy.ops.object.modifier_apply(modifier=mod.name)
        o.parent = dst_arm
        o.matrix_parent_inverse.identity()
        m = o.modifiers.new("Armature", 'ARMATURE')
        m.object = dst_arm
    bpy.data.objects.remove(src_arm, do_unlink=True)


def join(objs, name):
    main = objs[0]
    if len(objs) > 1:
        with bpy.context.temp_override(active_object=main, object=main, selected_objects=objs,
                                       selected_editable_objects=objs):
            bpy.ops.object.join()
    main.name = main.data.name = name
    return main


def cut_hidden_skin(body, outfit, name):
    """A copy of the body without the skin the outfit covers. Skin under the cloth goes (it
    would poke through as the body bends), and so does skin bulging out past it: the free
    body is the muscular "Superhero" build but the outfits were made for a slimmer one."""
    o = body.copy()
    o.data = body.data.copy()
    o.name = o.data.name = name
    bpy.data.scenes[SCENE].collection.objects.link(o)
    bm = bmesh.new()
    bm.from_mesh(outfit.data)
    tree = BVHTree.FromBMesh(bm)
    me = o.data
    covered = np.zeros(len(me.vertices), dtype=bool)
    for v in me.vertices:
        n = v.normal
        hit = tree.ray_cast(v.co + n * 0.002, n, 0.06)
        if hit[0] is not None:
            covered[v.index] = True
            continue
        # Cloth just inside the skin: the skin bulges through it here.
        hit = tree.ray_cast(v.co - n * 0.002, -n, 0.05)
        if hit[0] is not None:
            covered[v.index] = True
            continue
        near = tree.find_nearest(v.co, 0.006)
        if near[0] is not None:
            covered[v.index] = True
    bm.free()
    bm = bmesh.new()
    bm.from_mesh(me)
    bm.verts.ensure_lookup_table()
    dead = [f for f in bm.faces if all(covered[v.index] for v in f.verts)]
    bmesh.ops.delete(bm, geom=dead, context='FACES')
    bm.to_mesh(me)
    bm.free()
    log(f"{name}: removed {len(dead)} hidden skin faces")
    return o


def grey(arr, target=None, desat=1.0):
    """Desaturate an RGBA float image (so the game can tint it) and optionally set its mean luminance."""
    rgb = arr[..., :3]
    lum = rgb @ np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)
    out = rgb * (1 - desat) + lum[..., None] * desat
    if target:
        m = float(lum[arr[..., 3] > 0.5].mean()) if (arr[..., 3] > 0.5).any() else float(lum.mean())
        out = np.clip(out * (target / max(m, 1e-3)), 0, 1)
    arr[..., :3] = out
    return arr


def image_from(src, name, size, fn=None):
    """Copy an image at a smaller size, optionally transformed by fn(rgba array)."""
    im = src.copy() if isinstance(src, bpy.types.Image) else bpy.data.images.load(src, check_existing=False)
    im.name = name
    im.scale(size, size)
    if fn:
        a = np.empty(size * size * 4, dtype=np.float32)
        im.pixels.foreach_get(a)
        a = fn(a.reshape(size, size, 4))
        im.pixels.foreach_set(a.ravel())
    im.pack()
    return im


def tex_node(mat, socket_name):
    """The image node feeding a Principled BSDF input (through normal-map/separate nodes too)."""
    bsdf = next(n for n in mat.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')

    def find(sock):
        for link in sock.links:
            n = link.from_node
            if n.type == 'TEX_IMAGE':
                return n
            for s in n.inputs:
                r = find(s)
                if r:
                    return r
        return None

    return find(bsdf.inputs[socket_name])


def finish_material(o, name, base_size, color_fn=None, color_src=None, smaller=None):
    """Give o a single material called `name`, its textures shrunk for the web."""
    mat = o.data.materials[0].copy()
    old = bpy.data.materials.get(name)
    if old and old != mat:
        old.name = name + "_stale"  # the game looks materials up by exact name
    mat.name = name
    o.data.materials.clear()
    o.data.materials.append(mat)
    for socket in ("Base Color", "Normal", "Roughness", "Metallic"):
        n = tex_node(mat, socket)
        if not n or not n.image or n.image.name.startswith("sd_"):
            continue
        size = base_size if socket == "Base Color" else (smaller or base_size)
        src = color_src if (socket == "Base Color" and color_src) else n.image
        try:
            n.image = image_from(src, f"{name}_{socket.split()[0].lower()}", size,
                                 color_fn if socket == "Base Color" else None)
        except RuntimeError as e:
            # A texture file the pack references but doesn't ship: drop that input.
            log(f"{name}: {socket} texture missing ({e}); left out")
            for link in list(n.outputs[0].links):
                mat.node_tree.links.remove(link)
            continue
        if socket != "Base Color":
            n.image.colorspace_settings.name = 'Non-Color'
    return mat


def build():
    sc = fresh_scene()
    with InScene():
        arm, body_parts = import_gltf(BODY)
        arm.name = "SD_Armature"
        body = eyes = brows = None
        for o in body_parts:
            mname = o.data.materials[0].name if o.data.materials else ""
            if "Superhero" in mname:
                body = o
            elif "Eyes" in mname:
                eyes = o
            else:
                brows = o
        eyes.name = eyes.data.name = "SD_eyes"
        brows.name = brows.data.name = "SD_brows"
        finish_material(eyes, "sd_eyes", 256)
        finish_material(brows, "sd_brows", 256, color_fn=lambda a: grey(a, 0.55))
        # Skin: the light texture, desaturated a little and normalised, so the game's tones tint it.
        finish_material(body, "sd_skin", 1024, color_src=SKIN_TEX,
                        color_fn=lambda a: grey(a, 0.8, 0.55), smaller=512)

        outfits = {}
        for key, fname in OUTFITS.items():
            src_arm, parts = import_gltf(os.path.join(OUTFIT_DIR, fname))
            conform(src_arm, parts, arm)
            o = join(parts, "SD_outfit_" + key)
            tris = sum(len(p.vertices) - 2 for p in o.data.polygons)
            if tris > 13000:
                # The Ranger's buckles and boot straps are very dense for a 50-player game.
                dec = o.modifiers.new("Decimate", 'DECIMATE')
                dec.ratio = 12000 / tris
                with bpy.context.temp_override(object=o, active_object=o):
                    bpy.ops.object.modifier_move_to_index(modifier=dec.name, index=0)
                    bpy.ops.object.modifier_apply(modifier=dec.name)
            # Several material slots that share one texture set: keep the first.
            finish_material(o, "sd_outfit_" + key, 1024, smaller=512)
            outfits[key] = o
        for key, fname in HAIRS.items():
            src_arm, parts = import_gltf(os.path.join(HAIR_DIR, fname + ".gltf"))
            conform(src_arm, parts, arm)
            o = join(parts, "SD_beard" if key == "beard" else "SD_hair_" + key)
            finish_material(o, "sd_hair_" + key, 512, color_fn=lambda a: grey(a, 0.5))
        for key, o in outfits.items():
            cut_hidden_skin(body, o, "SD_body_" + key)
        bpy.data.objects.remove(body, do_unlink=True)
        for o in sc.objects:
            if o.type == 'MESH':
                o.data.materials[0].blend_method = 'HASHED' if o.name.startswith(("SD_hair", "SD_beard", "SD_brows")) else 'OPAQUE'


def anim():
    with InScene():
        made = retarget.make_actions(arm_obj(), FPS)
    log("clips", made)
    return made


def preview(path=None, looks=None, shots=None):
    os.makedirs(CACHE, exist_ok=True)
    path = path or os.path.join(CACHE, "preview.jpg")
    sc = bpy.data.scenes[SCENE]
    arm = arm_obj()
    sc.render.engine = 'BLENDER_EEVEE'
    sc.render.resolution_x, sc.render.resolution_y = 360, 600
    sc.view_settings.view_transform = 'AgX'
    w = bpy.data.worlds.get("sd_preview") or bpy.data.worlds.new("sd_preview")
    w.use_nodes = True
    w.node_tree.nodes["Background"].inputs[0].default_value = (0.55, 0.62, 0.72, 1)
    w.node_tree.nodes["Background"].inputs[1].default_value = 0.7
    sc.world = w
    if "sd_cam" not in sc.objects:
        sun = bpy.data.objects.new("sd_sun", bpy.data.lights.new("sd_sun", 'SUN'))
        sun.data.energy = 3.5
        sun.rotation_euler = Euler((math.radians(50), 0, math.radians(-40)))
        sc.collection.objects.link(sun)
        cam = bpy.data.objects.new("sd_cam", bpy.data.cameras.new("sd_cam"))
        cam.data.lens = 50
        sc.collection.objects.link(cam)
    cam = sc.objects["sd_cam"]
    sc.camera = cam
    outfits = sorted(o.name[10:] for o in sc.objects if o.name.startswith("SD_outfit_"))
    hairs = sorted(o.name[8:] for o in sc.objects if o.name.startswith("SD_hair_"))
    looks = looks or [(outfits[i % len(outfits)], hairs[i % len(hairs)]) for i in range(max(len(hairs), 2))]
    shots = shots or [("idle", 0.0)] * len(looks)
    tiles = []
    with InScene():
        for (outfit, hair), (clip, phase) in zip(looks, shots):
            for o in sc.objects:
                if o.type != 'MESH':
                    continue
                n = o.name
                show = True
                if n.startswith("SD_outfit_"):
                    show = n == "SD_outfit_" + outfit
                elif n.startswith("SD_body_"):
                    show = n == "SD_body_" + outfit
                elif n.startswith("SD_hair_"):
                    show = n == "SD_hair_" + hair
                elif n == "SD_beard":
                    show = hair == "buzzed"
                o.hide_render = not show
            act = bpy.data.actions.get(clip)
            arm.animation_data.action = act
            if act:
                fr = act.frame_range
                sc.frame_set(int(fr[0] + (fr[1] - fr[0]) * phase))
            a = math.radians(30)
            cam.location = (math.sin(a) * 4.4, -math.cos(a) * 4.4, 1.05)
            cam.rotation_euler = Euler((math.radians(88), 0, a))
            sc.render.filepath = os.path.join(CACHE, "_tile.png")
            bpy.ops.render.render(write_still=True)
            im = bpy.data.images.load(sc.render.filepath, check_existing=False)
            px = np.empty(im.size[0] * im.size[1] * 4, dtype=np.float32)
            im.pixels.foreach_get(px)
            tiles.append(px.reshape(im.size[1], im.size[0], 4))
            bpy.data.images.remove(im)
        arm.animation_data.action = None
        for o in sc.objects:
            o.hide_render = False
    sheet = np.concatenate(tiles, axis=1)
    out = bpy.data.images.new("sd_sheet", sheet.shape[1], sheet.shape[0])
    out.pixels.foreach_set(sheet.ravel())
    out.filepath_raw = path
    out.file_format = 'JPEG'
    out.save()
    bpy.data.images.remove(out)
    log("preview", path)


def unload_sources():
    """Drop the imported animation packs: their 86 clips use our bone names, so the glTF
    exporter would ship them all. retarget.load_sources() re-imports them when needed."""
    src = bpy.data.scenes.get(retarget.SRC_SCENE)
    if src:
        for o in list(src.objects):
            bpy.data.objects.remove(o, do_unlink=True)
        bpy.data.scenes.remove(src)
    for a in list(bpy.data.actions):
        if a.get("ual"):
            bpy.data.actions.remove(a)


def export():
    unload_sources()
    sc = bpy.data.scenes[SCENE]
    arm = arm_obj()
    with InScene():
        for o in sc.objects:
            o.select_set(o == arm or (o.type == 'MESH' and o.name.startswith("SD_")))
        bpy.context.view_layer.objects.active = arm
        bpy.ops.export_scene.gltf(
            filepath=OUT, export_format='GLB', use_selection=True, use_active_scene=True,
            export_image_format='WEBP', export_image_quality=82,
            export_animations=True, export_animation_mode='ACTIONS', export_force_sampling=True,
            export_frame_step=1, export_optimize_animation_size=True,
            export_skins=True, export_all_influences=False, export_def_bones=False,
            export_morph=False, export_apply=False, export_yup=True, export_texcoords=True,
            export_normals=True, export_tangents=False, export_materials='EXPORT',
            export_cameras=False, export_lights=False,
        )
    log("exported", OUT, os.path.getsize(OUT) // 1024, "KB")


def report():
    for o in bpy.data.scenes[SCENE].objects:
        if o.type == 'MESH':
            log(f"{o.name:22s} tris={sum(len(p.vertices) - 2 for p in o.data.polygons):6d} "
                f"mats={[m.name for m in o.data.materials]}")


PHASE = globals().get("PHASE", "all")
if PHASE in ("all", "ship", "build"):
    build()
if PHASE in ("all", "ship", "anim"):
    anim()
if PHASE in ("all", "preview"):
    preview()
if PHASE in ("all", "ship", "export"):
    export()
report()
