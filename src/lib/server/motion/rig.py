# Blender previs: a colour-coded mannequin performs an action from a JSON spec and renders pose guides.
# Run: Blender -b --factory-startup -P rig.py -- <action.json> <outDir> [<extras.json>]
# extras.json (optional): {frames, look, prop} to draw the character too (cel.py), and/or {set: {...}} to build the
# floor, sun, bag stand and shadows around it (ground.py).
# Each frame renders a flat "part map": every body part has its own fixed colour, so a drawing model can
# tell near limbs from far limbs. Also writes guide.json with per-frame 2D joint positions in pixels.
import bpy, sys, json, math, os
from mathutils import Vector

argv = sys.argv[sys.argv.index('--') + 1:]
spec = json.load(open(argv[0]))
OUT = argv[1]
os.makedirs(OUT, exist_ok=True)

# Part colours (sRGB). Near = the side facing the camera.
COL = {
    'head': (0.95, 0.95, 0.95), 'torso': (0.55, 0.55, 0.6), 'pelvis': (0.4, 0.4, 0.45),
    'arm_near': (0.95, 0.15, 0.15), 'hand_near': (1.0, 0.55, 0.0),
    'arm_far': (0.15, 0.35, 0.95), 'hand_far': (0.0, 0.8, 0.95),
    'leg_near': (0.95, 0.85, 0.1), 'foot_near': (0.6, 0.45, 0.0),
    'leg_far': (0.1, 0.75, 0.25), 'foot_far': (0.0, 0.4, 0.15),
    'nose': (0.1, 0.1, 0.1),
}

GUIDE = {'head': 0.93, 'torso': 0.78, 'pelvis': 0.66, 'arm_near': 0.9, 'hand_near': 0.97, 'arm_far': 0.62, 'hand_far': 0.7,
         'leg_near': 0.86, 'foot_near': 0.75, 'leg_far': 0.58, 'foot_far': 0.5, 'nose': 0.15}
scn = bpy.context.scene
for o in list(bpy.data.objects): bpy.data.objects.remove(o, do_unlink=True)
fps = spec.get('fps', 24)
scn.render.fps = fps
scn.frame_start, scn.frame_end = 0, spec['frames'] - 1
W, H = spec.get('resolution', [540, 960])
scn.render.resolution_x, scn.render.resolution_y = W, H
scn.render.film_transparent = True
scn.render.engine = 'BLENDER_WORKBENCH'
sh = scn.display.shading
sh.light = 'FLAT'; sh.color_type = 'OBJECT'; sh.show_object_outline = False
scn.view_settings.view_transform = 'Standard'
scn.render.image_settings.file_format = 'PNG'; scn.render.image_settings.color_mode = 'RGBA'

# ---------- skeleton (metres). Character faces +X, up +Z; camera at -Y sees the character's right side (near).
S = spec.get('scale', 1.0)
L = {k: v * S for k, v in dict(thigh=0.44, shin=0.44, foot=0.24, spine=0.22, chest=0.26, neck=0.08, head=0.24,
                              upper=0.29, fore=0.27, hand=0.17, hipw=0.11, shoulderw=0.19).items()}
arm = bpy.data.armatures.new('rig'); rig = bpy.data.objects.new('rig', arm)
scn.collection.objects.link(rig)
bpy.context.view_layer.objects.active = rig
bpy.ops.object.mode_set(mode='EDIT')
eb = arm.edit_bones
def bone(name, head, tail, parent=None, connect=False):
    b = eb.new(name); b.head = Vector(head); b.tail = Vector(tail)
    if parent: b.parent = eb[parent]; b.use_connect = connect
    return b
ANK = 0.08 * S  # ankle height above the floor with the foot flat
BALL = 0.21 * S  # toe tip, forward of the ankle: the pivot for heel lifts (the shoe has no toe hinge)
hipz = L['thigh'] + L['shin'] + ANK
bone('root', (0, 0, 0), (0, 0.3, 0))
bone('hips', (0, 0, hipz), (0, 0, hipz + L['spine']), 'root')
bone('chest', (0, 0, hipz + L['spine']), (0, 0, hipz + L['spine'] + L['chest']), 'hips', True)
top = hipz + L['spine'] + L['chest']
bone('neck', (0, 0, top), (0, 0, top + L['neck']), 'chest', True)
bone('head', (0, 0, top + L['neck']), (0, 0, top + L['neck'] + L['head']), 'neck', True)
for side, y in (('near', -1), ('far', 1)):
    sy = y * L['shoulderw']; hy = y * L['hipw']
    bone(f'upper_{side}', (0, sy, top - 0.03), (0, sy, top - 0.03 - L['upper']), 'chest')
    bone(f'fore_{side}', (0, sy, top - 0.03 - L['upper']), (0.001, sy, top - 0.03 - L['upper'] - L['fore']), f'upper_{side}', True)
    bone(f'hand_{side}', (0.001, sy, top - 0.03 - L['upper'] - L['fore']), (0.002, sy, top - 0.03 - L['upper'] - L['fore'] - L['hand']), f'fore_{side}', True)
    bone(f'thigh_{side}', (0, hy, hipz), (0.001, hy, hipz - L['thigh']), 'hips')
    bone(f'shin_{side}', (0.001, hy, hipz - L['thigh']), (0, hy, ANK), f'thigh_{side}', True)
    bone(f'foot_{side}', (0, hy, ANK), (L['foot'], hy, ANK), f'shin_{side}', True)
    # IK targets and poles live under root so they can be animated in world space.
    bone(f'ik_hand_{side}', (0.002, sy, top - 0.03 - L['upper'] - L['fore']), (0.002, sy + 0.1, top - 0.03 - L['upper'] - L['fore']), 'root')
    bone(f'pole_arm_{side}', (-0.4, sy, top - 0.2), (-0.4, sy + 0.1, top - 0.2), 'root')
    # The foot control has the same rest orientation as the foot, so Copy Rotation (world) lays the foot exactly
    # as the control is keyed: flat on the floor unless a heel lift or yaw is keyed.
    bone(f'ik_foot_{side}', (0, hy, ANK), (L['foot'], hy, ANK), 'root')
    bone(f'pole_leg_{side}', (0.5, hy, hipz - L['thigh']), (0.5, hy + 0.1, hipz - L['thigh']), 'root')
bpy.ops.object.mode_set(mode='POSE')
pb = rig.pose.bones
for side in ('near', 'far'):
    c = pb[f'fore_{side}'].constraints.new('IK'); c.target = rig; c.subtarget = f'ik_hand_{side}'; c.chain_count = 2
    c.pole_target = rig; c.pole_subtarget = f'pole_arm_{side}'; c.pole_angle = math.radians(-90 if side == 'near' else 90)
    c = pb[f'shin_{side}'].constraints.new('IK'); c.target = rig; c.subtarget = f'ik_foot_{side}'; c.chain_count = 2
    c.pole_target = rig; c.pole_subtarget = f'pole_leg_{side}'; c.pole_angle = math.radians(-90)
    c = pb[f'foot_{side}'].constraints.new('COPY_ROTATION'); c.target = rig; c.subtarget = f'ik_foot_{side}'
    c.owner_space = c.target_space = 'WORLD'
for b in pb: b.rotation_mode = 'XYZ'
bpy.ops.object.mode_set(mode='OBJECT')

# ---------- body: capsules bone-parented to the skeleton, each with its part colour.
def capsule(name, bone_name, length, radius, part, offset=(0, 0, 0), scale=(1, 1, 1)):
    bpy.ops.mesh.primitive_uv_sphere_add(radius=1, segments=24, ring_count=12)
    o = bpy.context.object; o.name = name
    o.scale = (radius * scale[0], length / 2 * scale[1], radius * scale[2])
    o.color = (*COL[part], 1); o['part'] = part
    o.parent = rig; o.parent_type = 'BONE'; o.parent_bone = bone_name
    # Bone-parented children sit at the bone tail; move to the middle of the bone (bone Y axis runs head->tail).
    o.location = (offset[0], -length / 2 + offset[1], offset[2])
    return o
r = S
capsule('pelvis', 'hips', 0.24 * r, 0.14 * r, 'pelvis', (0, -0.08 * r, 0), (1.05, 1, 0.9))
capsule('torso', 'chest', L['chest'] + L['spine'] * 0.9, 0.16 * r, 'torso', (0, 0.0, 0), (0.85, 1, 1.1))
capsule('neckm', 'neck', 0.1 * r, 0.05 * r, 'torso')
capsule('headm', 'head', L['head'], 0.11 * r, 'head', (0, 0.01, 0), (1.05, 1, 1))
capsule('nosem', 'head', 0.06 * r, 0.035 * r, 'nose', (0.0, -0.02 * r, 0.11 * r), (1, 1, 1))  # marks the face direction
for side in ('near', 'far'):
    capsule(f'upper_{side}m', f'upper_{side}', L['upper'] + 0.04, 0.055 * r, f'arm_{side}')
    capsule(f'fore_{side}m', f'fore_{side}', L['fore'] + 0.06, 0.05 * r, f'arm_{side}', (0, 0.02, 0))
    capsule(f'hand_{side}m', f'hand_{side}', 0.14 * r, 0.058 * r, f'hand_{side}', (0, -0.04 * r, 0), (1, 1, 1.1))
    capsule(f'thigh_{side}m', f'thigh_{side}', L['thigh'] + 0.05, 0.085 * r, f'leg_{side}')
    capsule(f'shin_{side}m', f'shin_{side}', L['shin'] + 0.04, 0.065 * r, f'leg_{side}')
# Shoes: flat sole on the floor, heel at the back, toe pointing +X (the facing direction). Built in world space
# at rest around the ankle, then bone-parented to the foot, so a flat foot control means a flat sole.
import bmesh
def shoe(side):
    hy = (-1 if side == 'near' else 1) * L['hipw']
    me = bpy.data.meshes.new(f'shoe_{side}'); bm = bmesh.new()
    # (x, half-width, top height) slices from heel to toe; the sole is z=0 for every slice.
    sl = [(-0.065, 0.04, 0.11), (0.0, 0.048, 0.12), (0.09, 0.05, 0.075), (0.17, 0.048, 0.05), (0.215, 0.035, 0.035)]
    rings = []
    for x, w, t in sl:
        rings.append([bm.verts.new((x * S, hy + y * S, z * S)) for y, z in ((-w, 0), (w, 0), (w, t), (-w, t))])
    for a, b in zip(rings, rings[1:]):
        for i in range(4): bm.faces.new((a[i], a[(i + 1) % 4], b[(i + 1) % 4], b[i]))
    bm.faces.new(list(reversed(rings[0]))); bm.faces.new(rings[-1])
    bm.normal_update(); bm.to_mesh(me); bm.free()
    o = bpy.data.objects.new(f'foot_{side}m', me); scn.collection.objects.link(o)
    bev = o.modifiers.new('bevel', 'BEVEL'); bev.width = 0.012 * S; bev.segments = 3
    o.color = (*COL[f'foot_{side}'], 1); o['part'] = f'foot_{side}'
    o.parent = rig; o.parent_type = 'BONE'; o.parent_bone = f'foot_{side}'
    bpy.context.view_layer.update()
    o.matrix_world = Matrix.Identity(4)
    return o
from mathutils import Matrix
shoes = [shoe('near'), shoe('far')]
# The nose marks the face direction (+X). Place it in world space at rest; the bone parent carries it after.
from mathutils import Matrix
bpy.context.view_layer.update()
nose = bpy.data.objects['nosem']
nose.matrix_world = Matrix.Translation((0.11 * r, 0, top + L['neck'] + L['head'] * 0.45)) @ Matrix.Diagonal((0.035 * r, 0.025 * r, 0.025 * r, 1))

# ---------- animation from keys: {frame, interp, hips:[x,z], hipsRot:[deg], chestRot:[x,y,z deg], headRot, hand_near:[x,y,z], ...}
def key_loc(bname, f, xyz, interp):
    b = pb[bname]
    rest = rig.data.bones[bname].head_local
    # Pose-space location is in bone-local axes; set via matrix to keep it world-space.
    m = b.matrix.copy(); m.translation = Vector(xyz)
    b.matrix = m
    bpy.context.view_layer.update()
    b.keyframe_insert('location', frame=f)
footstate = {'near': {'pos': None, 'heel': 0, 'yaw': 0}, 'far': {'pos': None, 'heel': 0, 'yaw': 0}}
def key_foot(side, f, st):
    """pos = the ankle when the foot is flat; heel = degrees of heel lift about the ball; yaw = toe-out degrees
    (+ turns the toe toward +Y, away from camera)."""
    name = f'ik_foot_{side}'; b = pb[name]
    rest = rig.data.bones[name].matrix_local.to_3x3()
    R = Matrix.Rotation(math.radians(st['yaw']), 3, 'Z') @ Matrix.Rotation(math.radians(st['heel']), 3, 'Y')
    ankle0 = Vector(st['pos'])
    ball_off = Vector((BALL, 0, -ANK))
    ball = ankle0 + Matrix.Rotation(math.radians(st['yaw']), 3, 'Z') @ ball_off
    ankle = ball - R @ ball_off
    m = (R @ rest).to_4x4(); m.translation = ankle
    b.matrix = m
    bpy.context.view_layer.update()
    b.keyframe_insert('location', frame=f); b.keyframe_insert('rotation_euler', frame=f)
for k in spec['keys']:
    f = k['frame']; scn.frame_set(f)
    for bname, rot in (('hips', k.get('hipsRot')), ('chest', k.get('chestRot')), ('head', k.get('headRot'))):
        if rot is not None:
            pb[bname].rotation_euler = [math.radians(a) for a in rot]; pb[bname].keyframe_insert('rotation_euler', frame=f)
    if 'hips' in k:
        key_loc('hips', f, (k['hips'][0], 0, k['hips'][1]), None)
    for t in ('hand_near', 'hand_far'):
        if t in k:
            key_loc(f'ik_{t}', f, k[t], k.get('interp'))
    for side, cap in (('near', 'Near'), ('far', 'Far')):
        if any(x in k for x in (f'foot_{side}', f'heel{cap}', f'yaw{cap}')):
            st = footstate[side]
            if f'foot_{side}' in k: st['pos'] = k[f'foot_{side}']
            if f'heel{cap}' in k: st['heel'] = k[f'heel{cap}']
            if f'yaw{cap}' in k: st['yaw'] = k[f'yaw{cap}']
            key_foot(side, f, st)
    for t, pole in (('pole_arm_near', 'poleArmNear'), ('pole_arm_far', 'poleArmFar'), ('pole_leg_near', 'poleLegNear'), ('pole_leg_far', 'poleLegFar')):
        if pole in k: key_loc(t, f, k[pole], None)
def fcurves_of(ad):
    """An object's animation curves, on Blender 4.x (action.fcurves) and 5.x (layered actions, one slot each)."""
    act = ad.action
    if hasattr(act, 'fcurves'):
        return list(act.fcurves)
    from bpy_extras import anim_utils
    bag = anim_utils.action_get_channelbag_for_slot(act, ad.action_slot)
    return list(bag.fcurves) if bag else []


# Easing: Bezier with auto-clamped handles by default; a key may ask for 'linear' or 'constant' going out.
if rig.animation_data and rig.animation_data.action:
    for fc in fcurves_of(rig.animation_data):
        for kp in fc.keyframe_points:
            kp.interpolation = 'BEZIER'; kp.handle_left_type = kp.handle_right_type = 'AUTO_CLAMPED'
        for k in spec['keys']:
            if k.get('interp') in ('LINEAR', 'CONSTANT'):
                for kp in fc.keyframe_points:
                    if int(round(kp.co[0])) == k['frame']: kp.interpolation = k['interp']

# ---------- camera
cam_spec = spec['camera']
cd = bpy.data.cameras.new('cam'); cd.lens = cam_spec.get('lens', 35); cam = bpy.data.objects.new('cam', cd)
scn.collection.objects.link(cam); scn.camera = cam
cam.location = Vector(cam_spec['location']); cam.rotation_euler = [math.radians(a) for a in cam_spec.get('rotation', [90, 0, 0])]

# ---------- render + 2D joint export
from bpy_extras.object_utils import world_to_camera_view
joints = {}
names = ['head', 'neck', 'chest', 'hips', 'hand_near', 'hand_far', 'fore_near', 'fore_far', 'upper_near', 'upper_far', 'foot_near', 'foot_far', 'shin_near', 'shin_far', 'thigh_near', 'thigh_far']
# (QA per frame: sole_* = lowest point of each shoe in metres, should be ~0 when planted; reach_* = gap between the
# shin end and its foot control, >0.01 means the leg could not reach; lowest = lowest point of any body part.)
os.makedirs(os.path.join(OUT, 'guide'), exist_ok=True); os.makedirs(os.path.join(OUT, 'id'), exist_ok=True)
parts = [o for o in scn.objects if 'part' in o]
def set_pass(kind):
    for o in parts:
        o.color = (*COL[o['part']], 1) if kind == 'id' else (*(GUIDE[o['part']],) * 3, 1)
    if kind == 'id':
        sh.light = 'FLAT'; sh.show_cavity = False; sh.show_object_outline = False; sh.show_specular_highlight = False
    else:
        sh.light = 'STUDIO'; sh.show_cavity = True; sh.cavity_type = 'BOTH'; sh.cavity_ridge_factor = 1.0; sh.cavity_valley_factor = 1.0
        sh.show_object_outline = True; sh.object_outline_color = (0.05, 0.05, 0.05); sh.show_specular_highlight = False
# Extras (a third argument): with a look, Blender also draws the character itself (cel.py); with a set, it builds the
# ground around it and renders the shadows (ground.py).
EXTRA = json.load(open(argv[2])) if len(argv) > 2 else {}
CEL = EXTRA if EXTRA.get('look') is not None and EXTRA.get('frames') else None
SET = EXTRA.get('set')
for f in range(scn.frame_start, scn.frame_end + 1):
    scn.frame_set(f)
    j = {}
    for n in names:
        b = pb[n]
        for end, p in (('h', b.head), ('t', b.tail)):
            co = world_to_camera_view(scn, cam, rig.matrix_world @ p)
            j[f'{n}.{end}'] = [round(co.x * W, 1), round((1 - co.y) * H, 1)]
    dg = bpy.context.evaluated_depsgraph_get()
    q = {}
    for o in shoes:
        ev = o.evaluated_get(dg); me = ev.to_mesh()
        zs = [(o.matrix_world @ v.co).z for v in me.vertices]; ev.to_mesh_clear()
        side = 'near' if 'near' in o.name else 'far'
        q[f'sole_{side}'] = round(min(zs), 4)
        q[f'reach_{side}'] = round(((rig.matrix_world @ pb[f'shin_{side}'].tail) - (rig.matrix_world @ pb[f'ik_foot_{side}'].head)).length, 4)
    q['lowest'] = round(min(min((o.matrix_world @ Vector(c)).z for c in o.bound_box) for o in parts), 4)
    j['qa'] = q
    joints[f] = j
    for kind in ('guide', 'id'):
        set_pass(kind)
        scn.render.filepath = os.path.join(OUT, kind, f'{f:04d}.png')
        bpy.ops.render.render(write_still=True)
json.dump({'size': [W, H], 'fps': fps, 'frames': spec['frames'], 'joints': joints}, open(os.path.join(OUT, 'guide.json'), 'w'))
print('PREVIS_DONE', OUT)

if CEL or SET:
    sys.path.insert(0, os.path.dirname(os.path.abspath(sys.argv[sys.argv.index('-P') + 1])))
    sys.dont_write_bytecode = True  # no __pycache__ in the source folder
    import cel
casters = [o for o in parts]
if CEL:
    rig.data.pose_position = 'REST'; bpy.context.view_layer.update()
    toon = cel.build(rig, L, S, CEL.get('look', {}), hipz, top, ANK)
    cel.shoes_toon(shoes, CEL.get('look', {}), S)
    rig.data.pose_position = 'POSE'; bpy.context.view_layer.update()
    cel.setup_render(scn, (SET or {}).get('keySide', -1))
    casters = toon + list(shoes)
    cel.render_cels(scn, cam, toon, [o for o in parts if o not in shoes], CEL['frames'], os.path.join(OUT, 'cel'))
    print('CELS_DONE', OUT)
    if CEL.get('prop'):
        cel.render_bag(scn, os.path.join(OUT, 'prop.png'), S)
        print('PROP_DONE', OUT)
if SET:
    # The set is polish on top of the guides: if it fails (say a pose with no fist high enough to hang the bag on),
    # say why and leave the guides and drawings made above intact; the studio falls back to a simple 2D shadow.
    import ground, traceback
    try:
        ground.render_set(scn, cam, casters, cel, SET, OUT, S, W, H)
        print('SET_DONE', OUT)
    except Exception as e:
        traceback.print_exc()
        print('SET_FAILED', f'{type(e).__name__}: {e}'.replace('\n', ' ')[:300])
