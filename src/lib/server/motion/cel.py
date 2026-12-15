# Cel mode: Blender draws the character itself. rig.py builds the skeleton and the action, then calls build() and
# render_cels() from here. The character is a toon-shaded anime figure on the same bones as the pose mannequin:
# lofted body parts skinned to their own bone chain, hard two-tone shading with a cool shadow colour, an inverted-hull
# ink line (the Guilty Gear Xrd method) and a flat-drawn face. Nothing here calls a picture model.
import bpy, bmesh, math, os
from mathutils import Vector, Matrix

# ---------------------------------------------------------------- colours and materials
def lin(hexstr):
    """sRGB hex to linear RGB (node colours are linear; the Standard view transform shows them as sRGB again)."""
    h = hexstr.lstrip('#')
    c = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    return tuple((v / 12.92) if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4 for v in c)

def shade_of(rgb, k=(0.62, 0.58, 0.78)):
    """The shadow tone: darker and cooler, the way anime colour design picks a shadow colour for every lit colour."""
    return tuple(max(0.0, min(1.0, c * m)) for c, m in zip(rgb, k))

MATS = {}
def toon(name, hexstr, steps=None):
    """Lit or in shadow, nothing between: diffuse light -> Shader to RGB -> a constant ramp -> emission."""
    key = (name, hexstr)
    if key in MATS: return MATS[key]
    lit = lin(hexstr)
    m = bpy.data.materials.new(f'toon_{name}')
    m.use_nodes = True
    nt = m.node_tree; nt.nodes.clear()
    out = nt.nodes.new('ShaderNodeOutputMaterial')
    dif = nt.nodes.new('ShaderNodeBsdfDiffuse'); dif.inputs['Color'].default_value = (1, 1, 1, 1)
    s2r = nt.nodes.new('ShaderNodeShaderToRGB')
    ramp = nt.nodes.new('ShaderNodeValToRGB'); ramp.color_ramp.interpolation = 'CONSTANT'
    els = ramp.color_ramp.elements
    els[0].position = 0.0; els[0].color = (*shade_of(lit), 1)
    els[1].position = 0.32; els[1].color = (*lit, 1)
    for pos, col in (steps or []):
        e = els.new(pos); e.color = (*col, 1)
    em = nt.nodes.new('ShaderNodeEmission'); em.inputs['Strength'].default_value = 1.0
    nt.links.new(dif.outputs[0], s2r.inputs[0]); nt.links.new(s2r.outputs['Color'], ramp.inputs['Fac'])
    nt.links.new(ramp.outputs['Color'], em.inputs['Color']); nt.links.new(em.outputs[0], out.inputs['Surface'])
    MATS[key] = m
    return m

def flat(name, hexstr):
    """Unlit flat colour (eyes, brows, mouth: drawn shapes, never shaded)."""
    key = ('flat', name, hexstr)
    if key in MATS: return MATS[key]
    m = bpy.data.materials.new(f'flat_{name}'); m.use_nodes = True
    nt = m.node_tree; nt.nodes.clear()
    out = nt.nodes.new('ShaderNodeOutputMaterial'); em = nt.nodes.new('ShaderNodeEmission')
    em.inputs['Color'].default_value = (*lin(hexstr), 1)
    nt.links.new(em.outputs[0], out.inputs['Surface'])
    MATS[key] = m
    return m

def ink():
    if 'ink' in MATS: return MATS['ink']
    m = flat('ink_line', '#1b1418')
    m.use_backface_culling = True
    MATS['ink'] = m
    return m

def metal(name, hexstr, glint=0.6):
    """Painted steel for props, the way anime colour design paints metal: three tones (a cool shadow, the base, a lit
    band) and a hard white glint where the key light reflects. The same constant-ramp method as toon(), so it reads as
    drawn, not rendered; Blender 4.2 safe (no node defaults that only Blender 5 sets)."""
    key = ('metal', name, hexstr, glint)
    if key in MATS: return MATS[key]
    base = lin(hexstr)
    m = bpy.data.materials.new(f'metal_{name}')
    m.use_nodes = True
    nt = m.node_tree; nt.nodes.clear()
    out = nt.nodes.new('ShaderNodeOutputMaterial')
    # Tones by how much the surface faces the key light (diffuse, through Shader to RGB).
    dif = nt.nodes.new('ShaderNodeBsdfDiffuse'); dif.inputs['Color'].default_value = (1, 1, 1, 1)
    s2r = nt.nodes.new('ShaderNodeShaderToRGB')
    ramp = nt.nodes.new('ShaderNodeValToRGB'); ramp.color_ramp.interpolation = 'CONSTANT'
    els = ramp.color_ramp.elements
    els[0].position = 0.0; els[0].color = (*shade_of(base, (0.55, 0.56, 0.74)), 1)
    els[1].position = 0.28; els[1].color = (*base, 1)
    e = els.new(0.62); e.color = (*(min(1.0, c * 1.55) for c in base), 1)
    # The glint: a tight reflection of the key light, cut hard to white.
    gl = nt.nodes.new('ShaderNodeBsdfGlossy'); gl.inputs['Roughness'].default_value = 0.22
    gl.inputs['Color'].default_value = (1, 1, 1, 1)
    g2r = nt.nodes.new('ShaderNodeShaderToRGB')
    gramp = nt.nodes.new('ShaderNodeValToRGB'); gramp.color_ramp.interpolation = 'CONSTANT'
    gels = gramp.color_ramp.elements
    gels[0].position = 0.0; gels[0].color = (0, 0, 0, 1)
    gels[1].position = 0.45; gels[1].color = (glint, glint, glint, 1)
    add = nt.nodes.new('ShaderNodeMix'); add.data_type = 'RGBA'; add.blend_type = 'ADD'; add.clamp_result = True
    add.inputs[0].default_value = 1.0
    em = nt.nodes.new('ShaderNodeEmission'); em.inputs['Strength'].default_value = 1.0
    nt.links.new(dif.outputs[0], s2r.inputs[0]); nt.links.new(s2r.outputs['Color'], ramp.inputs['Fac'])
    nt.links.new(gl.outputs[0], g2r.inputs[0]); nt.links.new(g2r.outputs['Color'], gramp.inputs['Fac'])
    nt.links.new(ramp.outputs['Color'], add.inputs[6]); nt.links.new(gramp.outputs['Color'], add.inputs[7])
    nt.links.new(add.outputs[2], em.inputs['Color']); nt.links.new(em.outputs[0], out.inputs['Surface'])
    MATS[key] = m
    return m

# ---------------------------------------------------------------- geometry helpers
def loft(name, stations, mats, axis_pt, cap_top=True, cap_bottom=True, seg=20):
    """A smooth tube along world Z through elliptical rings. stations: (z, x_off, rx, ry, mat_index[, y_off]).
    axis_pt = (x, y) of the tube's axis. Faces between two rings take the lower ring's material."""
    me = bpy.data.meshes.new(name); bm = bmesh.new()
    rings = []
    for st in stations:
        z, xo, rx, ry = st[:4]; yo = st[5] if len(st) > 5 else 0.0
        ring = []
        for i in range(seg):
            a = 2 * math.pi * i / seg
            ring.append(bm.verts.new((axis_pt[0] + xo + rx * math.cos(a), axis_pt[1] + yo + ry * math.sin(a), z)))
        rings.append(ring)
    for k, (a, b) in enumerate(zip(rings, rings[1:])):
        mi = stations[k][4] if stations[k][0] < stations[k + 1][0] else stations[k + 1][4]
        for i in range(seg):
            f = bm.faces.new((a[i], a[(i + 1) % seg], b[(i + 1) % seg], b[i])); f.material_index = mi; f.smooth = True
    for end, ring, idx in ((cap_bottom, rings[0], 0), (cap_top, rings[-1], -1)):
        if not end: continue
        st = stations[idx]
        c = bm.verts.new((axis_pt[0] + st[1], axis_pt[1] + (st[5] if len(st) > 5 else 0.0), st[0]))
        for i in range(seg):
            f = bm.faces.new((ring[i], ring[(i + 1) % seg], c)); f.material_index = st[4]; f.smooth = True
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(me); bm.free()
    o = bpy.data.objects.new(name, me); bpy.context.scene.collection.objects.link(o)
    for m in mats: o.data.materials.append(m)
    return o

def ellipsoid(name, center, radii, mat, seg=20, rings=12):
    me = bpy.data.meshes.new(name); bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=seg, v_segments=rings, radius=1.0)
    for v in bm.verts: v.co = Vector((center[0] + v.co.x * radii[0], center[1] + v.co.y * radii[1], center[2] + v.co.z * radii[2]))
    for f in bm.faces: f.smooth = True
    bm.to_mesh(me); bm.free()
    o = bpy.data.objects.new(name, me); bpy.context.scene.collection.objects.link(o)
    o.data.materials.append(mat)
    return o

def spike(name, root, tip, base_r, mat, bend=(0, 0, 0), seg=10, n=7):
    """A tapered, slightly curved cone from root to tip: one lock of anime hair."""
    root, tip, bend = Vector(root), Vector(tip), Vector(bend)
    axis = (tip - root)
    me = bpy.data.meshes.new(name); bm = bmesh.new()
    up = Vector((0, 0, 1)) if abs(axis.normalized().z) < 0.9 else Vector((1, 0, 0))
    u = axis.cross(up).normalized(); w = axis.cross(u).normalized()
    rings = []
    for k in range(n):
        t = k / (n - 1)
        c = root + axis * t + bend * math.sin(math.pi * t)
        r = base_r * (1 - t) ** 1.15
        ring = [bm.verts.new(c + (u * math.cos(2 * math.pi * i / seg) + w * math.sin(2 * math.pi * i / seg) * 0.7) * r) for i in range(seg)]
        rings.append(ring)
    for a, b in zip(rings, rings[1:]):
        for i in range(seg):
            f = bm.faces.new((a[i], a[(i + 1) % seg], b[(i + 1) % seg], b[i])); f.smooth = True
    bmesh.ops.remove_doubles(bm, verts=rings[-1], dist=1e-5)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(me); bm.free()
    o = bpy.data.objects.new(name, me); bpy.context.scene.collection.objects.link(o)
    o.data.materials.append(mat)
    return o

def decal(name, pts, mat, y, push=0.0):
    """A flat drawn shape (eye, brow, mouth) in the XZ plane at depth y, facing the camera (-Y)."""
    me = bpy.data.meshes.new(name); bm = bmesh.new()
    vs = [bm.verts.new((x, y - push, z)) for x, z in pts]
    f = bm.faces.new(vs)
    if f.normal.y > 0: f.normal_flip()
    bm.to_mesh(me); bm.free()
    o = bpy.data.objects.new(name, me); bpy.context.scene.collection.objects.link(o)
    o.data.materials.append(mat)
    return o

def ellipse_pts(cx, cz, rx, rz, n=16, rot=0.0):
    out = []
    for i in range(n):
        a = 2 * math.pi * i / n
        x, z = rx * math.cos(a), rz * math.sin(a)
        out.append((cx + x * math.cos(rot) - z * math.sin(rot), cz + x * math.sin(rot) + z * math.cos(rot)))
    return out

def outline(o, width):
    """Inverted hull: a slightly larger shell with flipped normals and back faces culled leaves only a rim of ink."""
    n = len(o.data.materials)
    for _ in range(n): o.data.materials.append(ink())
    s = o.modifiers.new('ink', 'SOLIDIFY')
    s.thickness = width; s.offset = 1.0; s.use_flip_normals = True; s.use_rim = False; s.material_offset = n
    s.use_quality_normals = True

def smooth(o, levels=1):
    m = o.modifiers.new('smooth', 'SUBSURF'); m.levels = levels; m.render_levels = levels

# ---------------------------------------------------------------- skinning
def seg_dist(p, a, b):
    ab = b - a; t = max(0.0, min(1.0, (p - a).dot(ab) / max(1e-9, ab.length_squared)))
    return (p - (a + ab * t)).length

def skin(o, rig, chain):
    """Weights each vertex to the bones of its own chain only (so an arm never pulls the torso), blended near joints."""
    rb = rig.data.bones
    segs = [(n, rig.matrix_world @ rb[n].head_local, rig.matrix_world @ rb[n].tail_local) for n in chain]
    groups = {n: o.vertex_groups.new(name=n) for n in chain}
    for v in o.data.vertices:
        p = o.matrix_world @ v.co
        ds = [(n, seg_dist(p, a, b)) for n, a, b in segs]
        ws = [(n, 1.0 / (d ** 4 + 1e-7)) for n, d in ds]
        tot = sum(w for _, w in ws)
        for n, w in ws:
            w /= tot
            if w > 0.01: groups[n].add([v.index], w, 'REPLACE')
    # Called before smooth() and outline(), so the armature deforms first and the ink shell follows the pose.
    m = o.modifiers.new('rig', 'ARMATURE'); m.object = rig

def pin(o, rig, bone):
    """Rigid part: follows one bone exactly (head, fists, shoes, hair)."""
    mw = o.matrix_world.copy()
    o.parent = rig; o.parent_type = 'BONE'; o.parent_bone = bone
    bpy.context.view_layer.update()
    o.matrix_world = mw

# ---------------------------------------------------------------- the character
def build(rig, L, S, look, hipz, top, ANK):
    """Builds the toon character at rest pose around the rig's skeleton. Returns its objects."""
    objs = []
    line = 0.0062 * S
    skin_hex = look.get('skin', '#f1c9a5')
    hair = look.get('hair', {}); hair_hex = hair.get('color', '#2a2230')
    top_k = look.get('top', {}); top_hex = top_k.get('color', '#2f6f73'); top_kind = top_k.get('kind', 'tank')
    bot = look.get('bottoms', {}); bot_hex = bot.get('color', '#3a3a44'); bot_kind = bot.get('kind', 'trousers')
    hands = look.get('hands', {}); hand_kind = hands.get('kind', 'wraps'); hand_hex = hands.get('color', '#202024'); accent = hands.get('accent') or hand_hex
    shoes = look.get('shoes', {}); shoe_hex = shoes.get('color', '#1d1d22')
    belt = look.get('belt'); eyes_hex = look.get('eyes', '#3b5f8f')
    build_k = {'lean': 0.94, 'average': 1.0, 'heavy': 1.12}.get(look.get('build', 'lean'), 1.0)

    SK, TP, BT, BL = toon('skin', skin_hex), toon('top', top_hex), toon('bottoms', bot_hex), toon('belt', (belt or {}).get('color', top_hex))
    HR = toon('hair', hair_hex, steps=[(0.82, tuple(min(1, c * 1.35 + 0.08) for c in lin(hair_hex)))])

    # Torso: crotch to neck. Material 0 skin, 1 top, 2 bottoms.
    b = build_k
    top_mi = 0 if top_kind == 'none' else 1
    torso = [  # z, x_off, rx, ry, material
        (hipz - 0.12 * S, 0.0, 0.085 * b, 0.10 * b, 2),
        (hipz - 0.04 * S, -0.008, 0.105 * b, 0.150 * b, 2),
        (hipz + 0.04 * S, -0.006, 0.100 * b, 0.146 * b, 2),
        (hipz + 0.10 * S, 0.0, 0.094 * b, 0.132 * b, top_mi),
        (hipz + 0.20 * S, 0.006, 0.100 * b, 0.142 * b, top_mi),
        (hipz + 0.30 * S, 0.014, 0.114 * b, 0.162 * b, top_mi),
        (hipz + 0.38 * S, 0.012, 0.114 * b, 0.170 * b, top_mi),
        (top - 0.02 * S, 0.0, 0.100 * b, 0.160 * b, top_mi),
        (top + 0.02 * S, -0.006, 0.072 * b, 0.10 * b, top_mi if top_kind in ('tshirt', 'long-sleeve', 'hoodie') else 0),
        (top + 0.06 * S, 0.004, 0.050, 0.050, 0),
        (top + 0.14 * S, 0.010, 0.046, 0.046, 0),
    ]
    t = loft('cel_torso', torso, [SK, TP, BT], (0, 0), cap_top=False)
    skin(t, rig, ['hips', 'chest', 'neck']); smooth(t); outline(t, line); objs.append(t)

    if top_k.get('collar'):
        col = loft('cel_collar', [(top + 0.01 * S, 0.0, 0.066, 0.068, 0), (top + 0.09 * S, 0.008, 0.060, 0.062, 0)], [TP], (0, 0), cap_top=False, cap_bottom=False)
        skin(col, rig, ['chest', 'neck']); smooth(col); outline(col, line); objs.append(col)
    if belt:
        sash = loft('cel_belt', [(hipz + 0.03 * S, -0.004, 0.108 * b, 0.152 * b, 0), (hipz + 0.11 * S, 0.0, 0.100 * b, 0.140 * b, 0)], [BL], (0, 0), cap_top=False, cap_bottom=False)
        skin(sash, rig, ['hips', 'chest']); smooth(sash); outline(sash, line); objs.append(sash)

    for side, y in (('near', -1), ('far', 1)):
        sy = y * L['shoulderw']; hy = y * L['hipw']
        # Arm: shoulder to wrist. Sleeve colour by the top's kind.
        sleeve = {'tshirt': top + 0.0 - 0.17 * S, 'long-sleeve': -9, 'hoodie': -9}.get(top_kind, 99)
        def am(z): return 1 if z >= sleeve else 0
        sh0 = top - 0.03 * S
        # Deltoid cap, biceps, a narrow elbow, a full forearm tapering to the wrist.
        arm = [(sh0 + 0.015 * S, 0.0, 0.050 * b, 0.046 * b), (sh0 - 0.005 * S, 0.0, 0.072 * b, 0.066 * b), (sh0 - 0.06 * S, 0.006, 0.066 * b, 0.062 * b),
               (sh0 - 0.15 * S, 0.010, 0.058 * b, 0.054 * b), (sh0 - 0.27 * S, 0.0, 0.046 * b, 0.044 * b), (sh0 - 0.33 * S, 0.006, 0.054 * b, 0.050 * b),
               (sh0 - 0.43 * S, 0.004, 0.046 * b, 0.042 * b), (sh0 - L['upper'] - L['fore'] + 0.01 * S, 0.0, 0.036, 0.033)]
        a = loft(f'cel_arm_{side}', [(z, xo, rx, ry, am(z)) for z, xo, rx, ry in arm], [SK, TP], (0, sy))
        skin(a, rig, [f'upper_{side}', f'fore_{side}']); smooth(a); outline(a, line); objs.append(a)

        # Fist: wraps or gloves, rigid on the hand bone. The bone runs down from the wrist at rest.
        wz = top - 0.03 * S - L['upper'] - L['fore']
        HM = toon('hands', hand_hex)
        if hand_kind == 'gloves':
            g = ellipsoid(f'cel_fist_{side}', (0.012 * S, sy, wz - 0.075 * S), (0.072 * S, 0.062 * S, 0.088 * S), HM)
            cuff = loft(f'cel_cuff_{side}', [(wz + 0.03 * S, 0.0, 0.05, 0.048, 0), (wz - 0.03 * S, 0.004, 0.056, 0.054, 0)], [HM], (0, sy), cap_top=False, cap_bottom=False)
            for o in (g, cuff): pin(o, rig, f'hand_{side}'); smooth(o); outline(o, line); objs.append(o)
        else:
            WR = HM if hand_kind == 'wraps' else SK
            g = ellipsoid(f'cel_fist_{side}', (0.01 * S, sy, wz - 0.058 * S), (0.048 * S, 0.042 * S, 0.062 * S), WR)
            pin(g, rig, f'hand_{side}'); smooth(g); outline(g, line); objs.append(g)
            if hand_kind == 'wraps' and accent != hand_hex:  # tape across the knuckles
                k = ellipsoid(f'cel_tape_{side}', (0.034 * S, sy, wz - 0.084 * S), (0.03 * S, 0.044 * S, 0.026 * S), toon('accent', accent))
                pin(k, rig, f'hand_{side}'); smooth(k); outline(k, line * 0.7); objs.append(k)

        # Leg: hip to ankle. Shorts end mid-thigh; trousers run to a cuff at the ankle.
        hem = hipz - 0.20 * S if bot_kind == 'shorts' else -9
        def lm(z): return 1 if z >= hem else 0
        loose = 1.18 if bot_kind == 'trousers' else 1.0
        leg = [(hipz + 0.05 * S, 0.0, 0.092 * b * loose, 0.084 * b * loose), (hipz - 0.04 * S, 0.0, 0.088 * b * loose, 0.082 * b * loose),
               (hipz - 0.16 * S, 0.004, 0.078 * b * loose, 0.072 * b * loose), (hipz - 0.30 * S, 0.004, 0.064 * loose, 0.060 * loose),
               (hipz - 0.43 * S, 0.006, 0.050 * loose, 0.049 * loose), (hipz - 0.52 * S, -0.010, 0.058 * loose, 0.052 * loose),
               (hipz - 0.66 * S, -0.004, 0.049 * loose, 0.045 * loose), (hipz - 0.80 * S, 0.0, 0.040 * loose, 0.038 * loose),
               (ANK + 0.03 * S, 0.0, 0.034 * loose, 0.033 * loose)]
        lg = loft(f'cel_leg_{side}', [(z, xo, rx, ry, lm(z)) for z, xo, rx, ry in leg], [SK, BT], (0, hy))
        skin(lg, rig, [f'thigh_{side}', f'shin_{side}']); smooth(lg); outline(lg, line); objs.append(lg)

    # Head: chin to crown, rigid on the head bone. Material 0 skin.
    hz = top + L['neck']
    head = [(hz + 0.005, 0.040, 0.030, 0.030, 0), (hz + 0.03, 0.040, 0.052, 0.050, 0), (hz + 0.075, 0.022, 0.084, 0.072, 0),
            (hz + 0.12, 0.012, 0.102, 0.083, 0), (hz + 0.17, 0.004, 0.108, 0.086, 0), (hz + 0.21, -0.008, 0.100, 0.080, 0),
            (hz + 0.245, -0.014, 0.074, 0.062, 0), (hz + 0.262, -0.014, 0.030, 0.028, 0)]
    hd = loft('cel_head', head, [SK], (0, 0))
    pin(hd, rig, 'head'); smooth(hd); outline(hd, line); objs.append(hd)

    def head_y(z, x):
        """Surface depth (near side, -Y) of the head at height z and forward position x, for placing the face."""
        for a, c in zip(head, head[1:]):
            if a[0] <= z <= c[0]:
                t = (z - a[0]) / (c[0] - a[0]); xo = a[1] + (c[1] - a[1]) * t; rx = a[2] + (c[2] - a[2]) * t; ry = a[3] + (c[3] - a[3]) * t
                q = max(0.0, 1 - ((x - xo) / rx) ** 2)
                return -ry * math.sqrt(q)
        return -0.06

    # Face, drawn flat on the near side: anime profile eye, brow, mouth, a small nose and an ear.
    ez = hz + 0.125; ex = 0.072
    ey = head_y(ez, ex) - 0.004
    face = [
        decal('cel_eye_white', [(ex - 0.010, ez + 0.012), (ex + 0.012, ez + 0.010), (ex + 0.010, ez - 0.012), (ex - 0.006, ez - 0.010)], flat('eyewhite', '#f6f2ee'), ey),
        decal('cel_iris', ellipse_pts(ex + 0.004, ez - 0.001, 0.0062, 0.0105), flat('iris', eyes_hex), ey, 0.0006),
        decal('cel_pupil', ellipse_pts(ex + 0.0045, ez - 0.002, 0.003, 0.006), flat('pupil', '#151018'), ey, 0.0012),
        decal('cel_shine', ellipse_pts(ex + 0.002, ez + 0.004, 0.0022, 0.0022, 8), flat('shine', '#ffffff'), ey, 0.0018),
        decal('cel_lash', [(ex - 0.014, ez + 0.010), (ex + 0.002, ez + 0.017), (ex + 0.016, ez + 0.012), (ex + 0.014, ez + 0.007), (ex + 0.001, ez + 0.0115), (ex - 0.011, ez + 0.006)], flat('lash', '#151018'), ey, 0.0015),
        decal('cel_brow', [(ex - 0.016, ez + 0.026), (ex + 0.020, ez + 0.032), (ex + 0.020, ez + 0.026), (ex - 0.014, ez + 0.021)], flat('brow', '#1d1519'), head_y(ez + 0.027, ex) - 0.004, 0.001),
        decal('cel_mouth', [(0.068, hz + 0.052), (0.086, hz + 0.054), (0.086, hz + 0.050), (0.070, hz + 0.049)], flat('mouth', '#5a2a2a'), head_y(hz + 0.052, 0.078) - 0.003),
    ]
    nose = spike('cel_nose', (0.098, 0.0, ez - 0.010), (0.118, 0.0, ez - 0.030), 0.012, SK, seg=8, n=4)
    ear = ellipsoid('cel_ear', (-0.012, -0.082, hz + 0.115), (0.020, 0.010, 0.030), SK, 12, 8)
    for o in face: pin(o, rig, 'head'); objs.append(o)
    for o in (nose, ear): pin(o, rig, 'head'); smooth(o); outline(o, line * 0.8); objs.append(o)

    # Hair: a cap over the skull plus locks. Front locks fall over the forehead; the rest sweep back.
    style = hair.get('style', 'short')
    cap_st = [(z, xo - 0.004, rx * 1.075, ry * 1.08, 0) for z, xo, rx, ry, _ in head[3:]]
    cap = loft('cel_hair_cap', cap_st, [HR], (0, 0))
    cut = cap.data
    bm = bmesh.new(); bm.from_mesh(cut)
    # Hairline: high at the front, low at the nape; an undercut shaves the sides higher.
    under = 0.03 if hair.get('undercut') else 0.0
    gone = [v for v in bm.verts if v.co.z < hz + 0.150 + 0.55 * max(0.0, v.co.x) - 0.25 * max(0.0, -v.co.x) + under * (abs(v.co.y) / 0.09) - (0.0 if v.co.x > -0.06 else 0.03)]
    bmesh.ops.delete(bm, geom=gone, context='VERTS'); bm.to_mesh(cut); bm.free()
    pin(cap, rig, 'head'); smooth(cap); outline(cap, line); objs.append(cap)
    locks = []
    crown = Vector((-0.02, 0.0, hz + 0.21))
    if style in ('short', 'spiky', 'undercut', 'long', 'ponytail'):
        spikes = 9 if style == 'spiky' else 7
        for i in range(spikes):  # back and top locks, sweeping back
            a = -0.9 + 1.8 * i / (spikes - 1)
            root = crown + Vector((0.03 * math.cos(a * 2), 0.07 * math.sin(a), 0.03 * math.cos(a)))
            tip = root + Vector((-0.16 - 0.03 * (i % 2), 0.10 * math.sin(a), -0.03 - 0.05 * abs(math.sin(a))))
            locks.append(spike(f'cel_lock_{i}', root, tip, 0.05, HR, bend=(0, 0, 0.03)))
        for i, yy in enumerate((-0.05, -0.015, 0.025)):  # fringe over the forehead
            root = Vector((0.05, yy, hz + 0.225))
            tip = Vector((0.115 - 0.006 * i, yy * 1.2, hz + 0.135 + 0.012 * (i % 2)))
            locks.append(spike(f'cel_fringe_{i}', root, tip, 0.035, HR, bend=(0.025, 0, 0.01)))
    if style in ('long',):
        for i in range(4):
            root = Vector((-0.07, -0.05 + 0.035 * i, hz + 0.16))
            locks.append(spike(f'cel_long_{i}', root, root + Vector((-0.07, 0.0, -0.30)), 0.04, HR, bend=(-0.03, 0, 0)))
    if style == 'ponytail' or hair.get('braid'):
        # One tapered tube from the nape: a braid pinches every few centimetres (woven), a ponytail just tapers.
        braid = hair.get('braid')
        top_z, length, r0 = hz + 0.13, (0.34 if braid else 0.26), (0.020 if braid else 0.042)
        n = 17
        st = []
        for k in range(n):
            t = k / (n - 1)
            pinch = (0.72 + 0.28 * abs(math.cos(t * math.pi * 6))) if braid else 1.0
            r = r0 * (1 - 0.55 * t) * pinch
            st.append((top_z - length * t, -0.105 - 0.05 * t * t, r, r, 0))
        tail = loft('cel_braid', st, [HR], (0, 0), seg=12)
        locks.append(tail)
        tie = ellipsoid('cel_braid_tie', (-0.105 - 0.05, 0.0, top_z - length - 0.005), (r0 * 0.6, r0 * 0.6, r0 * 0.5), toon('tie', look.get('belt', {}).get('color', '#d8c9a8') if look.get('belt') else '#d8c9a8'), 10, 6)
        locks.append(tie)
    for o in locks: pin(o, rig, 'head'); smooth(o); outline(o, line * 0.8); objs.append(o)
    return objs

def shoes_toon(shoe_objs, look, S):
    shoes = look.get('shoes', {})
    m = toon('shoes', shoes.get('color', '#1d1d22'))
    for o in shoe_objs:
        # The guide shoe is a block; the drawn shoe is lower and slimmer (its own copy, so the guides keep theirs).
        o.data = o.data.copy()
        cy = sum(v.co.y for v in o.data.vertices) / len(o.data.vertices)
        for v in o.data.vertices: v.co.z *= 0.78; v.co.y = cy + (v.co.y - cy) * 0.82
        o.data.materials.clear(); o.data.materials.append(m)
        outline(o, 0.0062 * S)

# ---------------------------------------------------------------- the prop: a heavy bag on a chain
def build_bag(scn, S):
    tan, band = toon('bag', '#b88a5a'), toon('bagband', '#5a3a26')
    body = [(0.10, 0.0, 0.10, 0.10, 1), (0.13, 0.0, 0.165, 0.165, 1), (0.20, 0.0, 0.175, 0.175, 0), (0.92, 0.0, 0.178, 0.178, 1),
            (1.00, 0.0, 0.17, 0.17, 1), (1.04, 0.0, 0.11, 0.11, 1)]
    bag = loft('bag_body', body, [tan, band], (0, 0), seg=28)
    smooth(bag); outline(bag, 0.006)
    parts = [bag]
    steel = toon('chain', '#8d8f96')
    z = 1.04
    for i in range(14):  # chain links up past the frame
        r = (0.022, 0.006, 0.035) if i % 2 == 0 else (0.006, 0.022, 0.035)
        parts.append(ellipsoid(f'bag_link_{i}', (0, 0, z + 0.03 + 0.06 * i), r, steel, 10, 6))
    for p in parts[1:]: outline(p, 0.004)
    return parts

# ---------------------------------------------------------------- rendering
def setup_render(scn, side=-1):
    """EEVEE toon render. side: where the key light comes from, -1 left (the house light) or 1 right, so the drawing's
    lit side agrees with the painted background (see light.mjs)."""
    eng = 'BLENDER_EEVEE_NEXT' if 'BLENDER_EEVEE_NEXT' in [e.identifier for e in bpy.types.RenderSettings.bl_rna.properties['engine'].enum_items] else 'BLENDER_EEVEE'
    scn.render.engine = eng
    scn.eevee.taa_render_samples = 16
    scn.render.filter_size = 0.9
    scn.render.film_transparent = True
    scn.view_settings.view_transform = 'Standard'; scn.view_settings.look = 'None'
    if scn.world is None: scn.world = bpy.data.worlds.new('world')
    scn.world.use_nodes = True
    bg = scn.world.node_tree.nodes.get('Background')
    if bg: bg.inputs['Color'].default_value = (0, 0, 0, 1); bg.inputs['Strength'].default_value = 0.0
    # Key light from the background's side (the left by default), a little in front and above. Hard shadows.
    sun = bpy.data.lights.new('key', 'SUN'); sun.energy = 3.0; sun.angle = 0.0
    # Shading comes from the surface direction alone (like Guilty Gear Xrd): cast shadows speckle on a toon ramp.
    sun.use_shadow = False
    so = bpy.data.objects.new('key', sun); scn.collection.objects.link(so)
    # From the left the light travels right, down and away from the camera: lit from the upper left, faces toward the
    # target in shadow only where they turn away from it. From the right, the same mirrored.
    side = -1 if side < 0 else 1
    so.rotation_euler = Vector((-side * 0.75, 0.35, -0.55)).normalized().to_track_quat('-Z', 'Y').to_euler()
    return so

def render_cels(scn, cam, objs, hide, frames, out):
    os.makedirs(out, exist_ok=True)
    for o in hide: o.hide_render = True
    for f in frames:
        scn.frame_set(f)
        scn.render.filepath = os.path.join(out, f'{f:04d}.png')
        bpy.ops.render.render(write_still=True)

def render_bag(scn, out_file, S):
    """The bag alone, side on, on its own orthographic camera: 9:16, chain leaving the top edge, body in the lower half."""
    for o in scn.objects:
        if o.type in ('MESH', 'ARMATURE') and not o.name.startswith('bag_'): o.hide_render = True
    build_bag(scn, S)
    cd = bpy.data.cameras.new('bagcam'); cd.type = 'ORTHO'; cd.ortho_scale = 2.0
    cam = bpy.data.objects.new('bagcam', cd); scn.collection.objects.link(cam)
    cam.location = (0, -5, 1.05); cam.rotation_euler = (math.radians(90), 0, 0)
    old = (scn.camera, scn.render.resolution_x, scn.render.resolution_y)
    scn.camera = cam; scn.render.resolution_x, scn.render.resolution_y = 576, 1024
    scn.render.filepath = out_file
    bpy.ops.render.render(write_still=True)
    scn.camera, scn.render.resolution_x, scn.render.resolution_y = old
