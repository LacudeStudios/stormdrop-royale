"""
Default player character: a realistic human built with MPFB (MakeHuman for
Blender, CC0 assets), cleaned up for real-time use, given procedural
animations, and exported to apps/client/public/assets/models/character_<VARIANT>.glb
(VARIANT=male or female; each holds several hairstyles, the game shows one).

Runs inside a Blender that has the MPFB extension enabled, either the user's
live session through the Blender MCP socket:

    python tools/blender/mcp_client.py exec tools/blender/character.py

or headless (no --factory-startup, so the extension loads):

    blender -b --python tools/blender/character.py

Everything is built in its own scene ("SD_Character"), so the user's open
scene is left alone.
"""
import math
import os
import importlib

import bpy
from mathutils import Matrix, Quaternion, Vector, Euler

ROOT = r"D:\Stormdrop-Royale"
# VARIANT=male | female picks the body; each exports its own file with several hairstyles.
VARIANT = globals().get("VARIANT", "male")
OUT = os.path.join(ROOT, "apps", "client", "public", "assets", "models", f"character_{VARIANT}.glb")
TEX_DIR = os.path.join(ROOT, "tools", "blender", ".cache", "character_" + VARIANT)

SCENE = "SD_Character"
FPS = 30

# The default looks. Skin tone, hair colour and outfit colour are tinted in the game,
# so one light skin texture and grey-ish hair textures serve every variant.
MALE = {
    "name": "SD",
    "phenotype": {
        "gender": 1.0, "age": 0.5, "muscle": 0.62, "weight": 0.52, "proportions": 0.7,
        "height": 0.55, "cupsize": 0.5, "firmness": 0.5,
        "race": {"asian": 0.15, "caucasian": 0.7, "african": 0.15},
    },
    "rig": "game_engine",
    "eyes": "low-poly.mhclo",
    "eyebrows": "eyebrow001.mhclo",
    "eyelashes": "eyelashes01.mhclo",
    "hair": "short02.mhclo",
    "teeth": "", "tongue": "",
    "proxy": "",
    "clothes": ["male_casualsuit05.mhclo", "shoes06.mhclo"],
    "skin_mhmat": "young_caucasian_male.mhmat",
    "skin_material_type": "MAKESKIN",
    "eyes_material_type": "MAKESKIN",
}
FEMALE = dict(MALE, phenotype={
    "gender": 0.0, "age": 0.5, "muscle": 0.55, "weight": 0.48, "proportions": 0.7,
    "height": 0.5, "cupsize": 0.5, "firmness": 0.55,
    "race": {"asian": 0.15, "caucasian": 0.7, "african": 0.15},
}, hair="ponytail01.mhclo", eyebrows="eyebrow010.mhclo",
    clothes=["female_sportsuit01.mhclo", "shoes02.mhclo"], skin_mhmat="young_caucasian_female.mhmat")
HUMAN = FEMALE if VARIANT == "female" else MALE
# Extra hairstyles fitted to the same body (the game shows one of them).
EXTRA_HAIR = ["short04.mhclo", "afro01.mhclo", "short01.mhclo"] if VARIANT == "male" else ["bob01.mhclo", "long01.mhclo", "afro01.mhclo"]


def mpfb(mod):
    return importlib.import_module("bl_ext.user_default.mpfb." + mod)


def log(*a):
    print("[character]", *a)


def fresh_scene():
    old = bpy.data.scenes.get(SCENE)
    if old:
        for o in list(old.objects):
            bpy.data.objects.remove(o, do_unlink=True)
        bpy.data.scenes.remove(old)
    # Drop data left over from a previous build so names stay clean.
    for coll in (bpy.data.meshes, bpy.data.materials, bpy.data.images, bpy.data.armatures, bpy.data.actions):
        for d in list(coll):
            if d.users == 0 or d.name.startswith(("SD.", "SD_", "sd_")):
                try:
                    coll.remove(d)
                except Exception:
                    pass
    sc = bpy.data.scenes.new(SCENE)
    win = bpy.context.window or (bpy.context.window_manager.windows[0] if bpy.context.window_manager.windows else None)
    if win:
        win.scene = sc
    return sc


def build_human():
    HS = mpfb("services.humanservice").HumanService
    info = HS._create_default_human_info_dict()
    info.update(HUMAN)
    info["alternative_materials"] = {}
    settings = HS.get_default_deserialization_settings()
    settings["subdiv_levels"] = 0
    basemesh = HS.deserialize_from_dict(info, settings)
    AS = mpfb("services.assetservice").AssetService
    paths = {os.path.basename(p): p for p in AS.list_mhclo_assets("hair")}
    for h in EXTRA_HAIR:
        HS.add_mhclo_asset(paths[h], basemesh, asset_type="Hair", subdiv_levels=0)
    return basemesh



# --------------------------------------------------------------------------
# Game cleanup: bake shape keys and masks, slim vertex groups, clean names.
# --------------------------------------------------------------------------
PART_NAMES = {
    "body": "skin", "low-poly": "eyes", "eyelashes01": "lashes", "eyebrow001": "brows",
    "male_casualsuit05": "outfit", "shoes06": "shoes", "female_sportsuit01": "outfit", "shoes02": "shoes",
    "eyebrow010": "brows",
}
for _h in ("short01", "short02", "short04", "afro01", "ponytail01", "bob01", "long01"):
    PART_NAMES[_h] = "hair_" + _h


def objects():
    sc = bpy.data.scenes[SCENE]
    arm = next(o for o in sc.objects if o.type == 'ARMATURE')
    meshes = [o for o in sc.objects if o.type == 'MESH' and o.name.startswith(("SD.", "SD_"))]
    return arm, meshes


def part_of(o):
    key = o.name.split(".", 1)[1] if "." in o.name else o.name
    key = key.rsplit(".", 1)[0] if key.rsplit(".", 1)[-1].isdigit() else key
    return PART_NAMES.get(key, key)


def ctx(o):
    return bpy.context.temp_override(object=o, active_object=o, selected_objects=[o], selected_editable_objects=[o])


def game_cleanup():
    arm, meshes = objects()
    bones = {b.name for b in arm.data.bones}
    for o in meshes:
        if o.data.shape_keys:
            with ctx(o):
                bpy.ops.object.shape_key_remove(all=True, apply_mix=True)
        for m in list(o.modifiers):
            if m.type == 'ARMATURE':
                m.object = arm
                continue
            with ctx(o):
                bpy.ops.object.modifier_move_to_index(modifier=m.name, index=0)
                bpy.ops.object.modifier_apply(modifier=m.name)
        for vg in list(o.vertex_groups):
            if vg.name not in bones:
                o.vertex_groups.remove(vg)
        # Drop loose verts left by masking, keep at most 4 weights per vertex.
        with ctx(o):
            bpy.ops.object.mode_set(mode='OBJECT')
            bpy.ops.object.vertex_group_limit_total(group_select_mode='ALL', limit=4)
            bpy.ops.object.vertex_group_normalize_all(group_select_mode='ALL', lock_active=False)
        o.name = "SD_" + part_of(o)
        o.data.name = o.name
    arm.name = "SD_rig"
    arm.data.name = "SD_rig"


# --------------------------------------------------------------------------
# Materials: plain Principled + baked textures (what glTF/three.js can use).
# --------------------------------------------------------------------------
# part: (albedo size, roughness, alpha clip, normal size or 0)
MAT_SPEC = {
    "skin": (1024, 0.52, False, 0),
    "eyes": (256, 0.15, False, 0),
    "lashes": (256, 0.8, True, 0),
    "brows": (256, 0.8, True, 0),
    "hair": (512, 0.55, True, 0),
    "outfit": (1024, 0.88, False, 1024),
    "shoes": (512, 0.6, False, 0),
}


def _img_by_label(mat, *words):
    for n in mat.node_tree.nodes:
        if n.type == 'TEX_IMAGE' and n.image and any(w in (n.name + n.label).lower() for w in words):
            return n.image
    return None


def _pixels(img, size):
    import numpy as np
    im = img.copy()
    if im.size[0] != size:
        im.scale(size, size)
    a = np.empty(size * size * 4, dtype=np.float32)
    im.pixels.foreach_get(a)
    bpy.data.images.remove(im)
    return a.reshape(size, size, 4)


def _save(name, arr, non_color=False):
    import numpy as np
    os.makedirs(TEX_DIR, exist_ok=True)
    h, w = arr.shape[:2]
    img = bpy.data.images.new("sd_" + name, w, h, alpha=True)
    img.pixels.foreach_set(np.ascontiguousarray(arr, dtype=np.float32).ravel())
    img.filepath_raw = os.path.join(TEX_DIR, name + ".png")
    img.file_format = 'PNG'
    img.save()
    if non_color:
        img.colorspace_settings.name = 'Non-Color'
    return img


def game_materials():
    import numpy as np
    arm, meshes = objects()
    for o in meshes:
        part = o.name[3:]
        size, rough, clip, nsize = MAT_SPEC["hair" if part.startswith("hair") else part]
        src = o.data.materials[0]
        diffuse = _img_by_label(src, "diffuse")
        alb = _pixels(diffuse, size)
        ao_img = _img_by_label(src, "ao texture", "aomap")
        if ao_img:
            ao = _pixels(ao_img, size)[..., :1]
            alb[..., :3] *= 0.25 + 0.75 * ao
        if not clip:
            alb[..., 3] = 1.0
        if part == "skin":
            # A light, fairly neutral base: the game multiplies it by the player's skin tone.
            lum = alb[..., :3].mean(axis=2, keepdims=True)
            alb[..., :3] = lum + (alb[..., :3] - lum) * 0.75
            body = alb[..., :3][alb[..., 3] > 0.5].mean() if (alb[..., 3] > 0.5).any() else 0.6
            alb[..., :3] = np.clip(alb[..., :3] * (0.82 / max(body, 0.05)), 0, 1)
        if part.startswith("hair") or part == "brows":
            # Grey hair texture with its strand detail: the game tints it any colour.
            lum = alb[..., :3].mean(axis=2, keepdims=True)
            m = lum[alb[..., 3:] > 0.5].mean() if (alb[..., 3] > 0.5).any() else 0.3
            alb[..., :3] = np.clip(0.25 + (lum / max(m, 0.02)) * 0.55, 0, 1)
        albedo = _save(part, alb)
        normal = None
        n_img = _img_by_label(src, "normal")
        if n_img and nsize:
            normal = _save(part + "_n", _pixels(n_img, nsize), non_color=True)

        mat = bpy.data.materials.new("sd_" + part)
        mat.use_nodes = True
        nt = mat.node_tree
        for n in list(nt.nodes):
            nt.nodes.remove(n)
        out = nt.nodes.new("ShaderNodeOutputMaterial")
        bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
        nt.links.new(bsdf.outputs[0], out.inputs[0])
        tex = nt.nodes.new("ShaderNodeTexImage")
        tex.image = albedo
        nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
        bsdf.inputs["Roughness"].default_value = rough
        if clip:
            rnd = nt.nodes.new("ShaderNodeMath")
            rnd.operation = 'ROUND'
            nt.links.new(tex.outputs["Alpha"], rnd.inputs[0])
            nt.links.new(rnd.outputs[0], bsdf.inputs["Alpha"])
        if normal:
            nt_ = nt.nodes.new("ShaderNodeTexImage")
            nt_.image = normal
            nm = nt.nodes.new("ShaderNodeNormalMap")
            nt.links.new(nt_.outputs["Color"], nm.inputs["Color"])
            nt.links.new(nm.outputs["Normal"], bsdf.inputs["Normal"])
        o.data.materials.clear()
        o.data.materials.append(mat)


# --------------------------------------------------------------------------
# Procedural animation.
# Armature space: +X = character's left, -Y = forward, +Z = up.
# --------------------------------------------------------------------------
X = Vector((1, 0, 0))
Z = Vector((0, 0, 1))


def q(axis, ang):
    return Quaternion(axis, ang)


class Rig:
    def __init__(self, arm):
        self.arm = arm
        self.b = arm.data.bones
        self.pb = arm.pose.bones
        self.rest = {b.name: b.matrix_local.to_3x3().to_quaternion() for b in self.b}
        self.legs = {}
        for s in "lr":
            th, ca, fo = self.b["thigh_" + s], self.b["calf_" + s], self.b["foot_" + s]
            l1 = (th.tail_local - th.head_local).length
            l2 = (ca.tail_local - ca.head_local).length
            a0 = math.atan2(-(th.tail_local.y - th.head_local.y), th.head_local.z - th.tail_local.z)
            c0 = math.atan2(-(ca.tail_local.y - ca.head_local.y), ca.head_local.z - ca.tail_local.z)
            self.legs[s] = dict(l1=l1, l2=l2, a0=a0, c0=c0, hip=th.head_local.copy(), ankle=fo.head_local.copy())
        self.ground_ankle = (self.legs["l"]["ankle"].z + self.legs["r"]["ankle"].z) / 2

    def reset(self):
        for p in self.pb:
            p.rotation_mode = 'QUATERNION'
            p.rotation_quaternion = (1, 0, 0, 0)
            p.location = (0, 0, 0)

    def rot(self, name, R):
        """Rotate a bone by R, given in armature space, relative to its parent."""
        r = self.rest[name]
        self.pb[name].rotation_quaternion = r.inverted() @ R @ r

    def move(self, name, v):
        self.pb[name].location = self.rest[name].inverted() @ Vector(v)

    def swing(self, name, fwd):
        """Swing a downward-pointing bone forward by fwd radians."""
        self.rot(name, q(X, -fwd))

    def leg(self, s, target, pelvis_off, pitch=0.0):
        """2-bone IK in the sagittal plane: put the ankle at target (armature space)."""
        L = self.legs[s]
        hip = L["hip"] + Vector(pelvis_off)
        f = -(target[1] - hip.y)
        h = hip.z - target[2]
        l1, l2 = L["l1"], L["l2"]
        d = min(math.hypot(f, h), (l1 + l2) * 0.999)
        k = math.pi - math.acos(max(-1, min(1, (l1 * l1 + l2 * l2 - d * d) / (2 * l1 * l2))))
        a = math.atan2(f, h) + math.acos(max(-1, min(1, (l1 * l1 + d * d - l2 * l2) / (2 * l1 * d))))
        self.swing("thigh_" + s, a - L["a0"])
        self.swing("calf_" + s, L["a0"] - L["c0"] - k)
        self.rot("foot_" + s, q(X, pitch + a - L["c0"] - k))

    def arm_pose(self, s, out_deg, fwd, elbow, twist=-0.9):
        """Upper arm hanging out_deg from vertical (sideways), swung fwd, elbow bent
        forward by elbow; twist turns the palm towards the body."""
        side = 1 if s == "l" else -1
        ub, lb = self.b["upperarm_" + s], self.b["lowerarm_" + s]
        u_rest = (ub.tail_local - ub.head_local).normalized()
        f_rest = (lb.tail_local - lb.head_local).normalized()
        o = math.radians(out_deg)
        down = Vector((side * math.sin(o), 0, -math.cos(o)))
        Ru = q(X, -fwd) @ u_rest.rotation_difference(down)
        self.rot("upperarm_" + s, Ru)
        o2 = math.radians(max(0.0, out_deg - 5))
        fdown = Vector((side * math.sin(o2), 0, -math.cos(o2)))
        want = q(X, -(fwd + elbow)) @ fdown
        Rw = (Ru @ f_rest).rotation_difference(want)
        Rw = Quaternion(want, side * twist) @ Rw
        self.rot("lowerarm_" + s, Ru.inverted() @ Rw @ Ru)

    def spine(self, lean=0.0, yaw=0.0, roll=0.0, head_pitch=0.0):
        """lean > 0 tilts the upper body forward; spread over the spine bones."""
        for n, w in (("spine_01", 0.35), ("spine_02", 0.3), ("spine_03", 0.35)):
            self.rot(n, q(Z, yaw * w) @ q(Vector((0, 1, 0)), roll * w) @ q(X, lean * w))
        self.rot("neck_01", q(X, head_pitch * 0.5))
        self.rot("head", q(X, head_pitch * 0.5))

    def fingers(self, curl):
        for s in "lr":
            for f in ("index", "middle", "ring", "pinky"):
                for i, w in (("01", 0.8), ("02", 1.0), ("03", 0.7)):
                    n = f"{f}_{i}_{s}"
                    # +Z local curls the fingers into the palm on this rig (checked with renders).
                    self.pb[n].rotation_quaternion = Quaternion(Vector((0, 0, 1)), curl * w)

    def key(self, frame):
        for p in self.pb:
            p.keyframe_insert("rotation_quaternion", frame=frame)
            p.keyframe_insert("location", frame=frame)


def smooth(t):
    t = max(0.0, min(1.0, t))
    return t * t * (3 - 2 * t)


def gait_foot(phase, duty, stride, lift, run_like):
    """Ankle offset (forward, up, pitch) for one leg at phase in [0,1)."""
    if phase < duty:
        u = phase / duty
        fwd = stride * (0.5 - u)
        pitch = 0.6 * smooth((u - 0.6) / 0.4)  # heel lifts before toe-off
        up = 0.1 * smooth((u - 0.55) / 0.45)
        return fwd, up, pitch
    u = (phase - duty) / (1 - duty)
    if run_like:
        # Heel kicks up behind first, then the knee drives forward.
        fwd = stride * (smooth(u) ** 1.6 - 0.5)
        up = lift * math.sin(math.pi * min(1.0, u ** 0.6)) + 0.1 * (1 - smooth(u * 3))
    else:
        fwd = stride * (smooth(u) - 0.5)
        up = lift * math.sin(math.pi * u) + 0.1 * (1 - smooth(u * 3))
    pitch = 0.6 * (1 - smooth(u * 2.2)) - 0.25 * smooth((u - 0.5) / 0.5)
    return fwd, up, pitch


GAITS = {
    # period s, duty, stride m, lift, pelvis drop, bob, lean, arm swing, elbow, arm out, hip yaw, stance shift
    "walk": (0.86, 0.6, 0.86, 0.13, 0.035, 0.022, 0.06, 0.42, 0.3, 8, 0.12, 0.0),
    "run": (0.68, 0.4, 0.95, 0.42, 0.075, 0.035, 0.2, 0.5, 1.35, 11, 0.15, 0.1),
    "sprint": (0.6, 0.34, 1.1, 0.5, 0.09, 0.045, 0.32, 0.7, 1.4, 11, 0.17, 0.14),
    "crouch_walk": (1.0, 0.62, 0.62, 0.11, 0.33, 0.012, 0.36, 0.2, 0.75, 10, 0.08, 0.0),
}


def gait_action(rig, name):
    period, duty, stride, lift, drop, bob, lean, swing, elbow, out, yaw, shift = GAITS[name]
    frames = round(period * FPS)
    run_like = duty < 0.5
    for f in range(0, frames + 1, 2 if frames > 16 else 1):
        p = f / frames
        off_l = gait_foot(p % 1.0, duty, stride, lift, run_like)
        off_r = gait_foot((p + 0.5) % 1.0, duty, stride, lift, run_like)
        mid = duty / 2
        b = math.cos(4 * math.pi * (p - mid))
        z = -drop + (-b if run_like else b) * bob
        pel = (0, 0, z)
        rig.reset()
        hip_yaw = -yaw * math.cos(2 * math.pi * p)
        rig.rot("pelvis", q(Z, hip_yaw) @ q(X, lean * 0.25))
        rig.move("pelvis", pel)
        for s, (fw, up, pitch) in (("l", off_l), ("r", off_r)):
            a = rig.legs[s]["ankle"]
            rig.leg(s, (a.x, a.y - fw + shift, rig.ground_ankle + up), pel, pitch)
        rig.spine(lean=lean * 0.75, yaw=-hip_yaw * 1.6, head_pitch=-lean * 0.8)
        c = math.cos(2 * math.pi * p)
        base = 0.12 if run_like else 0.04
        rig.arm_pose("l", out, -swing * c + base, elbow + (0.15 if run_like else 0.1) * max(0, -c))
        rig.arm_pose("r", out, swing * c + base, elbow + (0.15 if run_like else 0.1) * max(0, c))
        rig.fingers(0.9 if run_like else 0.45)
        rig.key(f)
    return frames


def idle_action(rig, name):
    crouch = name == "crouch_idle"
    frames = 3 * FPS
    for f in range(0, frames + 1, 6):
        t = f / frames
        br = math.sin(2 * math.pi * t)
        rig.reset()
        if crouch:
            pel = (0.0, 0.02, -0.33 + br * 0.006)
            rig.rot("pelvis", q(X, 0.15))
            rig.move("pelvis", pel)
            rig.leg("l", (rig.legs["l"]["ankle"].x + 0.02, rig.legs["l"]["ankle"].y - 0.16, rig.ground_ankle), pel)
            rig.leg("r", (rig.legs["r"]["ankle"].x - 0.02, rig.legs["r"]["ankle"].y + 0.14, rig.ground_ankle + 0.04), pel, 0.35)
            rig.spine(lean=0.3 + br * 0.015, head_pitch=-0.35)
            rig.arm_pose("l", 10, 0.3, 0.7)
            rig.arm_pose("r", 10, 0.3, 0.7)
        else:
            sway = math.sin(2 * math.pi * t) * 0.008
            pel = (sway, 0, -0.012)
            rig.rot("pelvis", q(Vector((0, 1, 0)), sway * 1.5))
            rig.move("pelvis", pel)
            rig.leg("l", (rig.legs["l"]["ankle"].x + 0.03, rig.legs["l"]["ankle"].y - 0.03, rig.ground_ankle), pel)
            rig.leg("r", (rig.legs["r"]["ankle"].x - 0.03, rig.legs["r"]["ankle"].y + 0.04, rig.ground_ankle), pel)
            rig.spine(lean=0.02 + br * 0.012, head_pitch=-0.02 + math.sin(2 * math.pi * t + 1) * 0.02)
            rig.arm_pose("l", 8 + br * 0.6, 0.04, 0.22 + br * 0.02)
            rig.arm_pose("r", 8 + br * 0.6, 0.04, 0.22 + br * 0.02)
        rig.fingers(0.5)
        rig.key(f)
    return frames


def air_action(rig, name):
    jump = name == "jump"
    frames = round((0.8 if jump else 1.2) * FPS)
    for f in range(0, frames + 1, 3):
        t = f / frames
        w = math.sin(2 * math.pi * t)
        rig.reset()
        pel = (0, 0, -0.06)
        rig.move("pelvis", pel)
        la, ra = rig.legs["l"]["ankle"], rig.legs["r"]["ankle"]
        if jump:
            rig.leg("l", (la.x, la.y - 0.22, rig.ground_ankle + 0.34 + w * 0.01), pel, -0.1)
            rig.leg("r", (ra.x, ra.y + 0.16, rig.ground_ankle + 0.2), pel, 0.45)
            rig.spine(lean=0.12, head_pitch=-0.15)
            rig.arm_pose("l", 30, 0.55 + w * 0.03, 0.9)
            rig.arm_pose("r", 34, -0.25 - w * 0.03, 0.6)
        else:
            rig.leg("l", (la.x + 0.03, la.y - 0.1 + w * 0.04, rig.ground_ankle + 0.16), pel, 0.25)
            rig.leg("r", (ra.x - 0.03, ra.y + 0.08 - w * 0.04, rig.ground_ankle + 0.1), pel, 0.35)
            rig.spine(lean=0.05 + w * 0.02, head_pitch=-0.1)
            rig.arm_pose("l", 62 + w * 6, 0.1, 0.45)
            rig.arm_pose("r", 62 - w * 6, 0.1, 0.45)
        rig.fingers(0.35)
        rig.key(f)
    return frames


CLIPS = [("idle", idle_action), ("walk", gait_action), ("run", gait_action), ("sprint", gait_action),
         ("crouch_idle", idle_action), ("crouch_walk", gait_action), ("jump", air_action), ("fall", air_action)]


def make_actions():
    arm, _ = objects()
    sc = bpy.data.scenes[SCENE]
    sc.render.fps = FPS
    rig = Rig(arm)
    if not arm.animation_data:
        arm.animation_data_create()
    for tr in list(arm.animation_data.nla_tracks):
        arm.animation_data.nla_tracks.remove(tr)
    made = {}
    for name, fn in CLIPS:
        old = bpy.data.actions.get(name)
        if old:
            bpy.data.actions.remove(old)
        act = bpy.data.actions.new(name)
        act.use_fake_user = True
        arm.animation_data.action = act
        frames = fn(rig, name)
        made[name] = frames
        # Cyclic interpolation keeps loops seamless.
        for fc in all_fcurves(act):
            fc.modifiers.new('CYCLES')
            for kp in fc.keyframe_points:
                kp.interpolation = 'BEZIER'
        tr = arm.animation_data.nla_tracks.new()
        tr.name = name
        tr.strips.new(name, 0, act)
        tr.mute = True
    arm.animation_data.action = None
    rig.reset()
    return made


def all_fcurves(act):
    if hasattr(act, "fcurves") and len(getattr(act, "fcurves", [])):
        return list(act.fcurves)
    out = []
    for layer in act.layers:
        for strip in layer.strips:
            for bag in strip.channelbags:
                out.extend(bag.fcurves)
    return out


# --------------------------------------------------------------------------
# Preview and export.
# --------------------------------------------------------------------------
def preview(path=None, shots=(("idle", 0.0), ("walk", 0.25), ("run", 0.2), ("sprint", 0.7),
                         ("crouch_idle", 0.0), ("crouch_walk", 0.3), ("jump", 0.0), ("fall", 0.0)), angle=35):
    path = path or os.path.join(TEX_DIR, "preview.jpg")
    arm, _ = objects()
    sc = bpy.data.scenes[SCENE]
    sc.render.engine = 'BLENDER_EEVEE'
    sc.render.resolution_x, sc.render.resolution_y = 420, 640
    sc.render.film_transparent = False
    sc.view_settings.view_transform = 'AgX'
    w = bpy.data.worlds.get("sd_preview") or bpy.data.worlds.new("sd_preview")
    w.use_nodes = True
    w.node_tree.nodes["Background"].inputs[0].default_value = (0.55, 0.62, 0.72, 1)
    w.node_tree.nodes["Background"].inputs[1].default_value = 0.6
    sc.world = w
    if "sd_sun" not in sc.objects:
        sun = bpy.data.objects.new("sd_sun", bpy.data.lights.new("sd_sun", 'SUN'))
        sun.data.energy = 3.5
        sun.rotation_euler = Euler((math.radians(50), 0, math.radians(-40)))
        sc.collection.objects.link(sun)
        cam = bpy.data.objects.new("sd_cam", bpy.data.cameras.new("sd_cam"))
        cam.data.lens = 50
        sc.collection.objects.link(cam)
        floor = bpy.data.objects.new("sd_floor", bpy.data.meshes.new("sd_floor"))
        floor.data.from_pydata([(-3, -3, 0), (3, -3, 0), (3, 3, 0), (-3, 3, 0)], [], [(0, 1, 2, 3)])
        sc.collection.objects.link(floor)
    cam = sc.objects["sd_cam"]
    a = math.radians(angle)
    cam.location = (math.sin(a) * 4.6, -math.cos(a) * 4.6, 1.05)
    cam.rotation_euler = Euler((math.radians(88), 0, a))
    sc.camera = cam
    import numpy as np
    tiles = []
    for name, ph in shots:
        act = bpy.data.actions[name]
        arm.animation_data.action = act
        fr = act.frame_range
        sc.frame_set(int(fr[0] + (fr[1] - fr[0]) * ph))
        sc.render.filepath = os.path.join(TEX_DIR, "_tile.png")
        bpy.ops.render.render(write_still=True)
        im = bpy.data.images.load(sc.render.filepath, check_existing=False)
        a_ = np.empty(im.size[0] * im.size[1] * 4, dtype=np.float32)
        im.pixels.foreach_get(a_)
        tiles.append(a_.reshape(im.size[1], im.size[0], 4))
        bpy.data.images.remove(im)
    arm.animation_data.action = None
    n = len(tiles) // 2
    sheet = np.concatenate([np.concatenate(tiles[n:], axis=1), np.concatenate(tiles[:n], axis=1)], axis=0)
    out = bpy.data.images.new("sd_sheet", sheet.shape[1], sheet.shape[0])
    out.pixels.foreach_set(sheet.ravel())
    out.filepath_raw = path
    out.file_format = 'JPEG'
    out.save()
    bpy.data.images.remove(out)


def export():
    arm, meshes = objects()
    sc = bpy.data.scenes[SCENE]
    win = bpy.context.window or bpy.context.window_manager.windows[0]
    win.scene = sc
    vl = bpy.context.view_layer
    for o in sc.objects:
        o.select_set(o in meshes or o == arm)
    vl.objects.active = arm
    _gltf()
    log("exported", OUT, os.path.getsize(OUT) // 1024, "KB")


def _gltf():
    bpy.ops.export_scene.gltf(
        filepath=OUT, export_format='GLB', use_selection=True, use_active_scene=True,
        export_image_format='WEBP', export_image_quality=82,
        export_animations=True, export_animation_mode='ACTIONS', export_force_sampling=True,
        export_frame_step=1, export_optimize_animation_size=True,
        export_skins=True, export_all_influences=False, export_def_bones=False,
        export_morph=False, export_apply=False, export_yup=True, export_texcoords=True, export_normals=True,
        export_tangents=False, export_materials='EXPORT', export_cameras=False, export_lights=False,
    )


def report():
    sc = bpy.data.scenes[SCENE]
    for o in sc.objects:
        line = f"{o.name:28s} {o.type:9s}"
        if o.type == 'MESH':
            tris = sum(len(p.vertices) - 2 for p in o.data.polygons)
            line += f" tris={tris:6d} mats={[m.name for m in o.data.materials if m]} mods={[m.type for m in o.modifiers]}"
        if o.type == 'ARMATURE':
            line += f" bones={len(o.data.bones)}"
        log(line)


PHASE = globals().get("PHASE", "all")
if PHASE in ("all", "ship", "build"):
    fresh_scene()
    build_human()
if PHASE in ("all", "ship", "game"):
    game_cleanup()
    game_materials()
if PHASE in ("all", "ship", "anim"):
    log("clips", make_actions())
if PHASE in ("all", "preview"):
    preview()
if PHASE == "side":
    preview(os.path.join(TEX_DIR, "side.jpg"), angle=90, shots=(
        ("walk", 0.0), ("walk", 0.25), ("walk", 0.5), ("walk", 0.75),
        ("run", 0.0), ("run", 0.2), ("run", 0.4), ("run", 0.6)))
if PHASE in ("all", "ship", "export"):
    export()
report()
