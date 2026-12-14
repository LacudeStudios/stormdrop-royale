"""
Retarget motion-captured-style clips from Quaternius' Universal Animation Library 1 and 2
(CC0, https://quaternius.itch.io/universal-animation-library) onto the MPFB character.

Imported by character.py (PHASE=anim / retarget / ship). The packs are downloaded and
extracted under tools/animations/ (see tools/animations/README.md); they are imported once
into their own scene, "SD_UAL", so the user's scene is left alone.

How it works: both skeletons use the Unreal mannequin bone names but stand in different rest
poses (theirs: T-pose; ours: MPFB A-pose) with different bone rolls. For each bone we find the
fixed rotation that maps their bone's rest frame onto ours *after* swinging ours to point the
same way, then every frame: our bone's world rotation = their bone's world rotation x that
offset. Hips height is scaled by the ratio of pelvis heights. Root motion (the packs' "_RM"
files) is removed, so clips play in place, and measured to give each loop's natural speed.
"""
import os

import bpy
from mathutils import Matrix

ROOT = r"D:\Stormdrop-Royale"
BASE = os.path.join(ROOT, "tools", "animations", "extracted")
FILES = {
    "ual1": os.path.join(BASE, "Universal Animation Library[Standard]", "Unreal-Godot", "UAL1_Standard_RM.glb"),
    "ual2": os.path.join(BASE, "Universal Animation Library 2[Standard]", "Unreal-Godot", "UAL2_Standard_RM.glb"),
}
SRC_SCENE = "SD_UAL"

# Game clip name -> (pack, source clip, first frame, last frame or None for the clip's end).
CLIPS = {
    "idle": ("ual1", "Idle_Loop", 0, None),
    "walk": ("ual1", "Walk_Loop", 0, None),
    "run": ("ual1", "Jog_Fwd_Loop", 0, None),
    "sprint": ("ual1", "Sprint_Loop", 0, None),
    "crouch_idle": ("ual1", "Crouch_Idle_Loop", 0, None),
    "crouch_walk": ("ual1", "Crouch_Fwd_Loop", 0, None),
    "jump": ("ual1", "Jump_Start", 0, None),
    "fall": ("ual1", "Jump_Loop", 0, None),
    "land": ("ual1", "Jump_Land", 0, None),
    "gun_idle": ("ual1", "Pistol_Idle_Loop", 0, None),
    "gun_aim": ("ual1", "Pistol_Aim_Neutral", 0, None),
    "gun_shoot": ("ual1", "Pistol_Shoot", 0, None),
    "gun_reload": ("ual1", "Pistol_Reload", 0, None),
    "harvest": ("ual2", "TreeChopping_Loop", 0, None),
    "consume": ("ual2", "Consume", 0, None),
    "hit": ("ual1", "Hit_Chest", 0, None),
    "death": ("ual1", "Death01", 0, None),
    "dance": ("ual1", "Dance_Loop", 0, None),
    # Knocked: the swim stroke played face-down along the ground reads as a crawl.
    "crawl": ("ual1", "Swim_Fwd_Loop", 0, None),
    "down_idle": ("ual1", "Swim_Idle_Loop", 0, None),
    # Emotes (cosmetics; see packages/shared/src/progression/catalog.ts).
    "emote_yes": ("ual2", "Yes", 0, None),
    "emote_cool": ("ual2", "Idle_FoldArms_Loop", 0, None),
    "emote_spell": ("ual1", "Spell_Simple_Shoot", 0, None),
    "emote_punch": ("ual1", "Punch_Jab", 0, None),
}

# Our bone -> their bone, where the names differ.
SRC_NAME = {"head": "Head"}


def log(*a):
    print("[retarget]", *a, flush=True)


def available():
    return all(os.path.exists(p) for p in FILES.values())


def load_sources():
    """Import both packs into the SD_UAL scene (once). Returns {pack: armature}."""
    win = bpy.context.window or bpy.context.window_manager.windows[0]
    user_scene = win.scene
    sc = bpy.data.scenes.get(SRC_SCENE) or bpy.data.scenes.new(SRC_SCENE)
    sc.render.fps = 30
    try:
        for key, path in FILES.items():
            if bpy.data.objects.get("UAL_" + key):
                continue
            win.scene = sc
            before = set(bpy.data.objects)
            acts_before = set(bpy.data.actions)
            with bpy.context.temp_override(window=win, scene=sc):
                bpy.ops.import_scene.gltf(filepath=path)
            for o in set(bpy.data.objects) - before:
                o["ual"] = key
                if o.type == 'ARMATURE':
                    o.name = "UAL_" + key
                elif o.type == 'MESH':
                    o.hide_viewport = o.hide_render = True
            for a in set(bpy.data.actions) - acts_before:
                a["ual"] = key
                a.use_fake_user = True
    finally:
        win.scene = user_scene
    return {k: bpy.data.objects["UAL_" + k] for k in FILES}


def source_action(pack, name):
    for a in bpy.data.actions:
        if a.get("ual") == pack and (a.name == name or a.name.rsplit(".", 1)[0] == name):
            return a
    raise KeyError(f"{pack}:{name}")


def bones_in_order(arm):
    out = []

    def walk(b):
        out.append(b)
        for c in b.children:
            walk(c)

    for b in arm.data.bones:
        if b.parent is None:
            walk(b)
    return out


def offsets(arm, src):
    """Per bone: (their bone name, fixed rotation offset) as described in the module doc."""
    tmw, smw = arm.matrix_world, src.matrix_world
    out = {}
    for b in arm.data.bones:
        sn = SRC_NAME.get(b.name, b.name)
        if b.name == "Root" or sn not in src.data.bones:
            continue
        rt = (tmw @ b.matrix_local).to_3x3().normalized()
        rs = (smw @ src.data.bones[sn].matrix_local).to_3x3().normalized()
        align = rt.col[1].normalized().rotation_difference(rs.col[1].normalized()).to_matrix()
        out[b.name] = (sn, rs.inverted() @ align @ rt)
    return out


def sample(src, act, first, last):
    """World matrices of their bones relative to the (moving) root, per frame, plus root travel."""
    win = bpy.context.window or bpy.context.window_manager.windows[0]
    user_scene = win.scene
    sc = bpy.data.scenes[SRC_SCENE]
    ad = src.animation_data or src.animation_data_create()
    ad.action = act
    if hasattr(ad, "action_slot") and ad.action_slot is None and len(getattr(act, "slots", [])):
        ad.action_slot = act.slots[0]
    mw = src.matrix_world
    root_rest = mw @ src.data.bones["root"].matrix_local
    frames, travel = [], []
    win.scene = sc
    try:
        for f in range(first, last + 1):
            sc.frame_set(f)
            root = mw @ src.pose.bones["root"].matrix
            to_rest = root_rest @ root.inverted()
            frames.append({pb.name: to_rest @ mw @ pb.matrix for pb in src.pose.bones})
            travel.append(root.to_translation())
    finally:
        win.scene = user_scene
    return frames, travel


def write_action(arm, name, keys, fps):
    """keys: list (per frame) of {bone: (quaternion, location or None)}."""
    old = bpy.data.actions.get(name)
    if old:
        bpy.data.actions.remove(old)
    act = bpy.data.actions.new(name)
    act.use_fake_user = True
    ad = arm.animation_data or arm.animation_data_create()
    ad.action = act
    n = len(keys)
    for bone in keys[0]:
        paths = [("rotation_quaternion", 4, lambda k: k[0])]
        if keys[0][bone][1] is not None:
            paths.append(("location", 3, lambda k: k[1]))
        for prop, size, get in paths:
            dp = f'pose.bones["{bone}"].{prop}'
            for i in range(size):
                if hasattr(act, "fcurve_ensure_for_datablock"):
                    fc = act.fcurve_ensure_for_datablock(arm, dp, index=i, group_name=bone)
                else:
                    fc = act.fcurves.new(dp, index=i, action_group=bone)
                fc.keyframe_points.add(n)
                co = []
                for f, k in enumerate(keys):
                    co += [f, get(k[bone])[i]]
                fc.keyframe_points.foreach_set("co", co)
                for kp in fc.keyframe_points:
                    kp.interpolation = 'LINEAR'
                fc.update()
    ad.action = None
    for tr in list(ad.nla_tracks):
        if tr.name == name:
            ad.nla_tracks.remove(tr)
    tr = ad.nla_tracks.new()
    tr.name = name
    tr.strips.new(name, 0, act)
    tr.mute = True
    return act


def make_actions(arm, fps=30, only=None):
    """Retarget every clip in CLIPS onto `arm`. Returns {name: (frames, natural speed m/s)}."""
    if not available():
        log("animation packs not found under", BASE, "- keeping the procedural clips")
        return {}
    srcs = load_sources()
    for pb in arm.pose.bones:
        pb.rotation_mode = 'QUATERNION'
    tmw = arm.matrix_world
    tmw_inv = tmw.inverted()
    tr_inv = tmw.to_3x3().normalized().inverted()
    order = bones_in_order(arm)
    made = {}
    for name, (pack, clip, first, last) in CLIPS.items():
        if only and name not in only:
            continue
        src = srcs[pack]
        off = offsets(arm, src)
        k = (tmw @ arm.data.bones["pelvis"].head_local).z / (src.matrix_world @ src.data.bones["pelvis"].head_local).z
        pelvis_rest_s = (src.matrix_world @ src.data.bones["pelvis"].matrix_local).to_translation()
        pelvis_rest_t = (tmw @ arm.data.bones["pelvis"].matrix_local).to_translation()
        act = source_action(pack, clip)
        end = int(act.frame_range[1]) if last is None else last
        frames, travel = sample(src, act, first, end)
        keys = []
        prev = {}
        for S in frames:
            M, frame_keys = {}, {}
            for b in order:
                rest = b.matrix_local
                rel_rest = b.parent.matrix_local.inverted() @ rest if b.parent else rest
                base = M[b.parent.name] @ rel_rest if b.parent else rest.copy()
                if b.name in off:
                    sn, c = off[b.name]
                    rot = tr_inv @ (S[sn].to_3x3().normalized() @ c)
                    if b.name == "pelvis":
                        pos = tmw_inv @ (pelvis_rest_t + (S["pelvis"].to_translation() - pelvis_rest_s) * k)
                    else:
                        pos = base.to_translation()
                    mb = Matrix.Translation(pos) @ rot.to_4x4()
                else:
                    mb = base
                M[b.name] = mb
                basis = (rel_rest.inverted() @ M[b.parent.name].inverted() @ mb) if b.parent else rest.inverted() @ mb
                q = basis.to_quaternion()
                if b.name in prev:
                    q.make_compatible(prev[b.name])
                prev[b.name] = q
                loc = basis.to_translation() if b.name == "pelvis" else None
                frame_keys[b.name] = (q.copy(), loc)
            keys.append(frame_keys)
        write_action(arm, name, keys, fps)
        dist = (travel[-1] - travel[0]).to_2d().length * k
        secs = max(1, len(frames) - 1) / fps
        made[name] = (len(frames), round(dist / secs, 2))
        log(f"{name:12s} <- {clip:20s} frames={len(frames):3d} speed={made[name][1]} m/s")
    arm.animation_data.action = None
    return made
