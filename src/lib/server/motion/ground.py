# The set around the character, built in the shot's own 3D space so it is grounded the way a layout artist grounds it:
# one sun taken from the painted background, a floor that catches shadows, the heavy bag hung from a real stand, and
# the shadows all of them cast. Imported by rig.py after the pose guides (and Blender's own drawings, if any).
#
# Outputs (in the guide folder):
#   cast/NNNN.png, contact/NNNN.png  the character's sun shadow and its contact occlusion for each drawing frame
#   stand.png                        the stand, drawn in the toon style from the shot camera (transparent elsewhere)
#   stand_cast.png, stand_contact.png, bag_cast.png   the set's own shadows (the bag's moves with its swing)
#   set.json                         where things landed in shot pixels, and the sun
# Shadow images: alpha is the shadow's strength (0 to 1), rendered at half size; the compositor scales and tints them.
import bpy, bmesh, json, math, os
from mathutils import Vector
from bpy_extras.object_utils import world_to_camera_view

BAG_R = 0.178          # heavy bag radius (m): the cel bag's body
BAG_TOP = 1.75         # top of the bag body above the floor (m): where the compositor hangs it
BAG_LEN = 1.2          # bag body length (m)
HOOK_Z = 2.25          # the stand's hook: half a metre of chain above the bag
SINK = 0.017           # the fist sinks this far into the leather at contact (the compositor's 10 px)

def sun_toward(az, el):
    """Unit vector toward the sun. az: degrees from straight into the picture (+Y) toward the right (+X)."""
    a, e = math.radians(az), math.radians(el)
    return Vector((math.sin(a) * math.cos(e), math.cos(a) * math.cos(e), math.sin(e)))

def to_px(scn, cam, p, W, H):
    co = world_to_camera_view(scn, cam, Vector(p))
    return [round(co.x * W, 1), round((1 - co.y) * H, 1)]

def fist_point(scn, casters, frame):
    """The front of the striking glove at the contact frame: the casters' furthest point forward above the hips."""
    scn.frame_set(frame)
    dg = bpy.context.evaluated_depsgraph_get()
    best = None
    for o in casters:
        ev = o.evaluated_get(dg); me = ev.to_mesh()
        mw = ev.matrix_world
        for v in me.vertices:
            p = mw @ v.co
            if p.z > 0.9 and (best is None or p.x > best.x): best = p.copy()
        ev.to_mesh_clear()
    return best

def link(o):
    bpy.context.scene.collection.objects.link(o)
    return o

def box(name, a, b, w, d, mat):
    """A square beam of width w and depth d from point a to point b."""
    a, b = Vector(a), Vector(b); v = b - a
    me = bpy.data.meshes.new(name); bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    for vert in bm.verts: vert.co.x *= w; vert.co.y *= d; vert.co.z = (vert.co.z + 0.5) * v.length
    bm.to_mesh(me); bm.free()
    me.materials.append(mat)
    o = link(bpy.data.objects.new(name, me))
    o.location = a; o.rotation_euler = v.to_track_quat('Z', 'Y').to_euler()
    return o

def cylinder(name, centre, r, depth, axis, mat, seg=28):
    me = bpy.data.meshes.new(name); bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=seg, radius1=r, radius2=r, depth=depth)
    for f in bm.faces: f.smooth = True
    bm.to_mesh(me); bm.free()
    me.materials.append(mat)
    o = link(bpy.data.objects.new(name, me))
    o.location = Vector(centre); o.rotation_euler = Vector(axis).to_track_quat('Z', 'Y').to_euler()
    return o

def build_stand(cel, hook, S):
    """A free-standing steel bag stand, read side on like a gallows: the upright stands behind the fighter, left of the
    bag and further from the camera, and the boom reaches across and forward over the bag to the hook. A knee brace,
    a cross base clear of the fighter's feet, and weight plates on the back foot."""
    # Painted steel: three tones and a glint (cel.metal), so the stand reads as a drawn prop, not a grey block.
    steel, dark, plate = cel.metal('stand', '#4a4f5a'), cel.metal('standdark', '#2c3038', 0.45), cel.metal('plate', '#22252b', 0.75)
    hx, hy, hz = hook
    px, py = hx - 0.50, hy + 0.65                       # the upright
    top = hz + 0.07
    reach = Vector((hx - px, hy - py, 0)); reach_dir = reach.normalized()
    end = Vector((hx, hy, top)) + reach_dir * 0.07       # the boom runs a little past the hook
    knee = Vector((px, py, top)) + reach_dir * 0.38
    parts = [
        box('stand_post', (px, py, 0.05), (px, py, top + 0.04), 0.075, 0.075, steel),
        box('stand_boom', (px, py, top), end, 0.06, 0.07, steel),
        box('stand_brace', (px, py, top - 0.40), (knee.x, knee.y, top - 0.02), 0.04, 0.04, steel),
        # A welded cross base: the side beam runs through, the front-to-back beam is two halves butted against it
        # (one solid crossing the other would put two faces in the same plane and flicker; asset QA, z-fighting).
        box('stand_foot_x', (px - 0.45, py, 0.025), (px + 0.45, py, 0.025), 0.07, 0.05, dark),
        box('stand_foot_y', (px, py - 0.30, 0.025), (px, py - 0.035, 0.025), 0.07, 0.05, dark),
        box('stand_foot_y2', (px, py + 0.035, 0.025), (px, py + 0.58, 0.025), 0.07, 0.05, dark),
        box('stand_peg', (px, py + 0.42, 0.04), (px, py + 0.42, 0.32), 0.04, 0.04, steel),
        # The plates rest on the foot and on each other: no hairline gap (it reads as floating, and flickers).
        cylinder('stand_plate_1', (px, py + 0.42, 0.05 + 0.0225), 0.21, 0.045, (0, 0, 1), plate),
        cylinder('stand_plate_2', (px, py + 0.42, 0.095 + 0.0225), 0.17, 0.045, (0, 0, 1), plate),
        cylinder('stand_eye', (hx, hy, hz + 0.035), 0.022, 0.05, (0, 0, 1), dark, 12),
    ]
    # Steel reads by its edges: a small flat chamfer on every beam catches the key light on one side and falls into
    # shadow on the other, so even a face turned straight to the camera gets a bright and a dark contour (the
    # metal lookdev rule: describe the form with deliberate light and dark edges; the key that lights the character
    # stays as it is).
    for o in parts:
        if o.name.startswith(('stand_post', 'stand_boom', 'stand_brace', 'stand_foot', 'stand_peg')):
            bev = o.modifiers.new('chamfer', 'BEVEL'); bev.width = 0.011; bev.segments = 1; bev.limit_method = 'ANGLE'
    for o in parts: cel.outline(o, 0.005 * S)
    return parts

def bag_proxy(centre, hook):
    """The hung bag and its chain as plain shapes: they only cast the bag's shadow (the bag itself is drawn in 2D)."""
    cx, cy = centre
    mat = bpy.data.materials.new('bag_proxy')
    body = cylinder('setbag_body', (cx, cy, BAG_TOP - BAG_LEN / 2), BAG_R, BAG_LEN, (0, 0, 1), mat)
    chain = box('setbag_chain', (hook[0], hook[1], BAG_TOP), (hook[0], hook[1], hook[2]), 0.03, 0.03, mat)
    return [body, chain]

def floor_catcher():
    me = bpy.data.meshes.new('set_floor'); bm = bmesh.new()
    bmesh.ops.create_grid(bm, x_segments=1, y_segments=1, size=40.0)
    bm.to_mesh(me); bm.free()
    o = link(bpy.data.objects.new('set_floor', me))
    o.is_shadow_catcher = True
    return o

def render_set(scn, cam, casters, cel, spec, out, S, W, H):
    sun_dir = sun_toward(spec['sun']['azimuth'], spec['sun']['elevation'])
    frames = spec['frames']
    # plate: the background the sun was read from, so a set cast for another background is never reused.
    info = {'sun': spec['sun'], 'frames': frames, 'scale': 0.5, 'plate': spec.get('plate')}

    # ---- the bag where the contact fist lands, and its stand
    stand, proxy = [], []
    if spec.get('bag'):
        tip = fist_point(scn, casters, spec['contact'])
        if tip is None: raise RuntimeError('The contact frame has no fist to hang the bag on.')
        cx, cy = tip.x - SINK + BAG_R, tip.y
        hook = (cx, cy, HOOK_Z)
        stand = build_stand(cel, hook, S)
        proxy = bag_proxy((cx, cy), hook)
        info['bag'] = {
            'fist': [round(tip.x, 4), round(tip.y, 4), round(tip.z, 4)],
            'centre': to_px(scn, cam, (cx, cy, BAG_TOP - BAG_LEN / 2), W, H),
            'hook': to_px(scn, cam, hook, W, H),
            'top': to_px(scn, cam, (cx, cy, BAG_TOP), W, H),
            'pxPerM': round(to_px(scn, cam, (cx, cy, 0), W, H)[1] - to_px(scn, cam, (cx, cy, 1), W, H)[1], 2),
        }
        # Where the bag's shadow falls (its middle, along the sun onto the floor), and the scale there: the
        # compositor slides that shadow sideways as the bag swings.
        mid = Vector((cx, cy, BAG_TOP - BAG_LEN / 2))
        on_floor = mid - sun_dir * (mid.z / max(0.05, sun_dir.z))
        a, b = to_px(scn, cam, on_floor, W, H), to_px(scn, cam, on_floor + Vector((1, 0, 0)), W, H)
        info['bag']['shadowPxPerM'] = round(b[0] - a[0], 2)

    # ---- the stand, drawn like the character (toon, ink line) from the shot camera
    if stand:
        if not any(o.type == 'LIGHT' and o.name == 'key' for o in scn.objects):
            cel.setup_render(scn, spec.get('keySide', -1))
        keep = set(stand)
        hidden = {}
        for o in scn.objects:
            if o.type in ('MESH', 'CURVE'):
                hidden[o.name] = o.hide_render; o.hide_render = o not in keep
        scn.frame_set(frames[0])
        scn.render.filepath = os.path.join(out, 'stand.png')
        bpy.ops.render.render(write_still=True)
        for o in scn.objects:
            if o.name in hidden: o.hide_render = hidden[o.name]

    # ---- shadows: Cycles, the floor as a shadow catcher, everything else visible to light only
    floor = floor_catcher()
    scn.render.engine = 'CYCLES'
    scn.cycles.device = 'CPU'
    scn.cycles.samples = 24
    scn.cycles.use_denoising = True
    scn.cycles.max_bounces = 0  # direct light only: a sun shadow and the sky's occlusion
    scn.render.film_transparent = True
    scn.render.resolution_percentage = 50
    scn.view_settings.view_transform = 'Standard'
    white = bpy.data.materials.new('set_white'); white.diffuse_color = (0.8, 0.8, 0.8, 1)
    bpy.context.view_layer.material_override = white
    if scn.world is None: scn.world = bpy.data.worlds.new('world')
    scn.world.use_nodes = True
    bgn = scn.world.node_tree.nodes.get('Background')
    if bgn is None: raise RuntimeError('The world has no Background node to light the contact shadows with.')
    sun = bpy.data.lights.new('set_sun', 'SUN'); sun.energy = 3.0; sun.angle = math.radians(2.5)
    so = link(bpy.data.objects.new('set_sun', sun))
    so.rotation_euler = (-sun_dir).to_track_quat('-Z', 'Y').to_euler()
    lights = [o for o in scn.objects if o.type == 'LIGHT']
    # Outlines are drawn ink, not body: they must not thicken a shadow.
    inks = [m for o in scn.objects if o.type == 'MESH' for m in o.modifiers if m.name == 'ink']
    for m in inks: m.show_render = False
    groups = {'char': set(casters), 'stand': set(stand), 'bag': set(proxy)}

    def shoot(group, light, path):
        for o in scn.objects:
            if o.type in ('MESH', 'CURVE'):
                o.hide_render = not (o is floor or o in groups[group])
                if o in groups[group]: o.visible_camera = False
        for l in lights: l.hide_render = not (light == 'sun' and l is so)
        bgn.inputs['Color'].default_value = (1, 1, 1, 1)
        bgn.inputs['Strength'].default_value = 1.0 if light == 'sky' else 0.0
        scn.render.filepath = path
        bpy.ops.render.render(write_still=True)

    for f in frames:
        scn.frame_set(f)
        shoot('char', 'sun', os.path.join(out, 'cast', f'{f:04d}.png'))
        shoot('char', 'sky', os.path.join(out, 'contact', f'{f:04d}.png'))
    if stand:
        scn.frame_set(frames[0])
        shoot('stand', 'sun', os.path.join(out, 'stand_cast.png'))
        shoot('stand', 'sky', os.path.join(out, 'stand_contact.png'))
        shoot('bag', 'sun', os.path.join(out, 'bag_cast.png'))
    json.dump(info, open(os.path.join(out, 'set.json'), 'w'))
