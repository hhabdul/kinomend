"""The Kinomend scene kit: what a plan film's 3D shot is built with (Blender 4.2+, EEVEE, headless).

A scene script (written by Codex for one shot) gets `k` (this kit), `bpy`, `bmesh`, `math`, `random`, `Vector`,
`Euler`, `SHOT` (the shot's words), `CAST` (the film's figures), `FPS` and `FRAMES`. It builds the set, places the
cast, gives them actions, and calls k.camera(). The runner then bakes the animation and renders.

The look is one stylised 3D animation style for every shot: soft physical sky, rounded bevelled forms, gently varied
materials (never one flat value), AgX colour, depth of field on close shots and motion blur. Figures are built from
the film's figure specs, so a character looks the same in every shot.

Units are metres. Compass headings in degrees: 0 faces +Y, 90 faces +X. Box, cylinder and cone positions are the
centre of their bottom face (so z=0 stands on the ground); spheres are placed by their centre.
"""
import math
import random
import sys
import zlib

import bmesh
import bpy
from mathutils import Euler, Matrix, Vector, noise

S = {}  # this shot's state: job, materials, figures, camera, warnings


class KitError(ValueError):
    pass


def _begin(job):
    S.clear()
    S.update(job=job, mats={}, figures=[], camera=None, warn=[], world=None, templates={}, n=0, motions=[])
    for o in list(bpy.data.objects):
        bpy.data.objects.remove(o, do_unlink=True)
    for c in list(bpy.data.collections):
        bpy.data.collections.remove(c)
    scn = bpy.context.scene
    scn.unit_settings.system = 'METRIC'
    scn.unit_settings.scale_length = 1.0
    scn.render.fps = int(job['fps'])
    scn.frame_start, scn.frame_end = 0, int(job['frames']) - 1
    scn.frame_set(0)


def warn(text):
    S['warn'].append(str(text)[:200])


# --------------------------------------------------------------------------- colour


NAMED = {
    'white': '#efebe4', 'black': '#202024', 'grey': '#8c8c8a', 'gray': '#8c8c8a', 'red': '#c4422f', 'orange': '#e07b2e',
    'yellow': '#e8c04a', 'green': '#5c8a3e', 'teal': '#2f8a86', 'blue': '#3a6fb0', 'navy': '#24345c',
    'purple': '#6c4a9a', 'pink': '#e08aa0', 'brown': '#7a5236', 'tan': '#c8a578', 'beige': '#dccbb0',
    'cream': '#f0e6d0', 'gold': '#d4a640', 'silver': '#c4c8cc', 'olive': '#6b6b35', 'maroon': '#6e2330',
}


def _lin(v):
    return v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4


def colour(c, lo=0.025, hi=0.86):
    """'#rrggbb', a colour name, or an (r, g, b) sRGB tuple 0..1, to linear RGBA kept inside believable albedo."""
    if isinstance(c, (tuple, list)) and len(c) >= 3:
        rgb = [_lin(max(0.0, min(1.0, float(x)))) for x in c[:3]]
    else:
        s = str(c or '#888888').strip().lower()
        s = NAMED.get(s, s).lstrip('#')
        if len(s) == 3:
            s = ''.join(ch * 2 for ch in s)
        try:
            rgb = [_lin(int(s[i:i + 2], 16) / 255) for i in (0, 2, 4)]
        except ValueError:
            raise KitError('Colour %r is not a #rrggbb hex or a colour name.' % (c,))
    return (*[max(lo, min(hi, v)) for v in rgb], 1.0)


# --------------------------------------------------------------------------- materials


def _sock(sockets, key):
    for s in sockets:
        if s.identifier == key:
            return s
    for s in sockets:
        if s.name == key and s.enabled:
            return s
    return sockets[key]


def _noise(nt, scale, lo, hi, detail=4.0, contrast=(0.35, 0.65), w=None):
    tc = nt.nodes.new('ShaderNodeTexCoord')
    nz = nt.nodes.new('ShaderNodeTexNoise')
    nz.inputs['Scale'].default_value = scale
    nz.inputs['Detail'].default_value = detail
    nz.inputs['Roughness'].default_value = 0.55
    nt.links.new(tc.outputs['Object'], nz.inputs['Vector'])
    mr = nt.nodes.new('ShaderNodeMapRange')
    mr.clamp = True
    _sock(mr.inputs, 'From Min').default_value = contrast[0]
    _sock(mr.inputs, 'From Max').default_value = contrast[1]
    _sock(mr.inputs, 'To Min').default_value = lo
    _sock(mr.inputs, 'To Max').default_value = hi
    nt.links.new(nz.outputs['Fac'], _sock(mr.inputs, 'Value'))
    return _sock(mr.outputs, 'Result'), nz


def _mix(nt, fac, a, b):
    mx = nt.nodes.new('ShaderNodeMix')
    mx.data_type = 'RGBA'
    nt.links.new(fac, _sock(mx.inputs, 'Factor_Float'))
    for key, v in (('A_Color', a), ('B_Color', b)):
        if isinstance(v, bpy.types.NodeSocket):
            nt.links.new(v, _sock(mx.inputs, key))
        else:
            _sock(mx.inputs, key).default_value = v
    return _sock(mx.outputs, 'Result_Color')


def mat(c='#9a9a96', rough=0.55, metal=0.0, emit=0.0, glass=False, var=0.07, scale=1.0, bump=0.1, name=None):
    """A stylised physical material: colour varied at two scales, varied roughness and a fine bump, so no surface
    is one flat value. emit > 0 makes it glow (lamps, screens, windows at night); glass=True makes it clear."""
    key = (str(c), round(rough, 3), round(metal, 3), round(emit, 3), bool(glass), round(var, 3), round(scale, 3), round(bump, 3))
    if key in S['mats']:
        return S['mats'][key]
    S['n'] += 1
    m = bpy.data.materials.new(name or 'K%d' % S['n'])
    m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    out = nt.nodes.new('ShaderNodeOutputMaterial')
    b = nt.nodes.new('ShaderNodeBsdfPrincipled')
    nt.links.new(b.outputs['BSDF'], out.inputs['Surface'])
    base = colour(c)
    if var > 0 and not glass:
        k2 = 1.0 - var * 3
        big, _ = _noise(nt, 0.45 / scale, 0, 1)
        col = _mix(nt, big, base, (base[0] * k2 * 1.03, base[1] * k2, base[2] * k2 * 0.95, 1.0))
        fine, _ = _noise(nt, 30.0 / scale, 0, var)
        col = _mix(nt, fine, col, tuple(min(1.0, v * 1.15) for v in base[:3]) + (1.0,))
        nt.links.new(col, b.inputs['Base Color'])
    else:
        b.inputs['Base Color'].default_value = base
    rv = 0.0 if glass else min(0.12, rough * 0.25)
    if rv:
        r, _ = _noise(nt, 2.0 / scale, max(0.02, rough - rv), min(1.0, rough + rv), detail=5)
        nt.links.new(r, b.inputs['Roughness'])
    else:
        b.inputs['Roughness'].default_value = rough
    b.inputs['Metallic'].default_value = metal
    if bump > 0 and not glass:
        tc = nt.nodes.new('ShaderNodeTexCoord')
        nz = nt.nodes.new('ShaderNodeTexNoise')
        nz.inputs['Scale'].default_value = 60.0 / scale
        nz.inputs['Detail'].default_value = 3.0
        nt.links.new(tc.outputs['Object'], nz.inputs['Vector'])
        bp = nt.nodes.new('ShaderNodeBump')
        bp.inputs['Strength'].default_value = bump
        bp.inputs['Distance'].default_value = 0.004
        nt.links.new(nz.outputs['Fac'], bp.inputs['Height'])
        nt.links.new(bp.outputs['Normal'], b.inputs['Normal'])
    if emit > 0:
        b.inputs['Emission Color'].default_value = colour(c, 0.0, 1.0)
        b.inputs['Emission Strength'].default_value = emit
    if glass:
        b.inputs['Transmission Weight'].default_value = 1.0
        b.inputs['Roughness'].default_value = 0.04
        b.inputs['IOR'].default_value = 1.45
        try:
            m.surface_render_method = 'BLENDED'
        except (AttributeError, TypeError):
            pass
    S['mats'][key] = m
    return m


def _m(x, default='#9a9a96'):
    if x is None:
        return mat(default)
    if isinstance(x, bpy.types.Material):
        return x
    return mat(x)


def water_mat(c='#2c6f78'):
    """Moving water: dark, glossy, with ripples that drift over the shot."""
    key = ('water', str(c))
    if key in S['mats']:
        return S['mats'][key]
    m = bpy.data.materials.new('KWater')
    m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    out = nt.nodes.new('ShaderNodeOutputMaterial')
    b = nt.nodes.new('ShaderNodeBsdfPrincipled')
    nt.links.new(b.outputs['BSDF'], out.inputs['Surface'])
    b.inputs['Base Color'].default_value = colour(c)
    b.inputs['Roughness'].default_value = 0.06
    b.inputs['Coat Weight'].default_value = 0.5
    tc = nt.nodes.new('ShaderNodeTexCoord')
    nz = nt.nodes.new('ShaderNodeTexNoise')
    nz.noise_dimensions = '4D'
    nz.inputs['Scale'].default_value = 1.6
    nz.inputs['Detail'].default_value = 4
    nt.links.new(tc.outputs['Object'], nz.inputs['Vector'])
    w = nz.inputs['W']
    w.default_value = 0.0
    w.keyframe_insert('default_value', frame=0)
    w.default_value = S['job']['frames'] / S['job']['fps'] * 0.35
    w.keyframe_insert('default_value', frame=S['job']['frames'])
    _linear(m.node_tree.animation_data)
    bp = nt.nodes.new('ShaderNodeBump')
    bp.inputs['Strength'].default_value = 0.35
    bp.inputs['Distance'].default_value = 0.02
    nt.links.new(nz.outputs['Fac'], bp.inputs['Height'])
    nt.links.new(bp.outputs['Normal'], b.inputs['Normal'])
    S['mats'][key] = m
    return m


def _fcurves(action):
    """An action's curves: listed on the action before Blender 4.4, in its layers' channel bags after (5.0 drops the
    old list)."""
    if hasattr(action, 'layers') and len(action.layers):
        return [fc for layer in action.layers for strip in layer.strips for bag in strip.channelbags for fc in bag.fcurves]
    return list(getattr(action, 'fcurves', ()))


def _linear(ad):
    if ad and ad.action:
        for fc in _fcurves(ad.action):
            for kp in fc.keyframe_points:
                kp.interpolation = 'LINEAR'


# --------------------------------------------------------------------------- objects


def _coll():
    c = bpy.data.collections.get('Set')
    if c is None:
        c = bpy.data.collections.new('Set')
        bpy.context.scene.collection.children.link(c)
    return c


def _name(base):
    S['n'] += 1
    return '%s.%03d' % (base, S['n'])


def _obj(name, bm, material, coll=None, smooth=False):
    me = bpy.data.meshes.new(name)
    if smooth:
        for f in bm.faces:
            f.smooth = True
    bm.to_mesh(me)
    bm.free()
    o = bpy.data.objects.new(name, me)
    (coll or _coll()).objects.link(o)
    if material is not None:
        me.materials.append(material)
    return o


def _place(o, loc, rot):
    o.location = Vector(loc)
    if rot:
        o.rotation_euler = Euler([math.radians(a) for a in rot], 'XYZ')
    return o


def _bevel(o, width, segments=2):
    if width <= 0:
        return o
    md = o.modifiers.new('Bevel', 'BEVEL')
    md.width = width
    md.segments = segments
    md.limit_method = 'ANGLE'
    md.angle_limit = math.radians(35)
    return o


def _v3(v, name):
    try:
        t = [float(x) for x in v]
    except (TypeError, ValueError):
        raise KitError('%s must be (x, y, z) numbers, got %r.' % (name, v))
    if len(t) == 2:
        t.append(0.0)
    if len(t) != 3:
        raise KitError('%s must be (x, y, z), got %r.' % (name, v))
    return t


def box(size=(1, 1, 1), loc=(0, 0, 0), mat=None, rot=(0, 0, 0), bevel=0.03, name='Box'):
    """A box (w, d, h) standing on `loc` (centre of its bottom face). rot in degrees. Edges are bevelled."""
    sx, sy, sz = (_v3(size, 'size') if isinstance(size, (tuple, list)) else [float(size)] * 3)
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    for v in bm.verts:
        v.co = Vector((v.co.x * sx, v.co.y * sy, (v.co.z + 0.5) * sz))
    o = _obj(_name(name), bm, _m(mat))
    _bevel(o, min(bevel, min(sx, sy, sz) * 0.3))
    return _place(o, _v3(loc, 'loc'), rot)


def cyl(r=0.5, h=1.0, loc=(0, 0, 0), mat=None, rot=(0, 0, 0), r2=None, verts=32, bevel=0.0, name='Cylinder'):
    """A cylinder (or a cone with r2) standing on `loc`. rot in degrees."""
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, segments=max(3, int(verts)), radius1=float(r), radius2=float(r if r2 is None else r2), depth=float(h))
    for v in bm.verts:
        v.co.z += h / 2
    o = _obj(_name(name), bm, _m(mat), smooth=False)
    for p in o.data.polygons:
        p.use_smooth = len(p.vertices) == 4
    _bevel(o, bevel)
    return _place(o, _v3(loc, 'loc'), rot)


def cone(r=0.5, h=1.0, loc=(0, 0, 0), mat=None, rot=(0, 0, 0), verts=32, name='Cone'):
    return cyl(r, h, loc, mat, rot, r2=0.0, verts=verts, name=name)


def sphere(r=0.5, loc=(0, 0, 0), mat=None, scale=(1, 1, 1), rot=(0, 0, 0), segs=32, name='Sphere'):
    """A smooth sphere centred on `loc`; scale (sx, sy, sz) makes an ellipsoid."""
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=max(8, int(segs)), v_segments=max(6, int(segs) // 2), radius=float(r))
    o = _obj(_name(name), bm, _m(mat), smooth=True)
    o.scale = _v3(scale, 'scale') if isinstance(scale, (tuple, list)) else (scale,) * 3
    return _place(o, _v3(loc, 'loc'), rot)


def capsule(r=0.2, h=1.0, loc=(0, 0, 0), mat=None, rot=(0, 0, 0), name='Capsule'):
    """A rounded capsule, total height h, standing on `loc`."""
    h = max(float(h), 2 * r)
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=24, v_segments=16, radius=float(r))
    mid = h - 2 * r
    for v in bm.verts:
        v.co.z += r + (mid if v.co.z > 0 else 0)
    o = _obj(_name(name), bm, _m(mat), smooth=True)
    return _place(o, _v3(loc, 'loc'), rot)


def torus(R=0.5, r=0.1, loc=(0, 0, 0), mat=None, rot=(0, 0, 0), name='Torus'):
    bm = bmesh.new()
    seg, ring = 40, 14
    verts = []
    for i in range(seg):
        a = 2 * math.pi * i / seg
        row = []
        for j in range(ring):
            b = 2 * math.pi * j / ring
            row.append(bm.verts.new(((R + r * math.cos(b)) * math.cos(a), (R + r * math.cos(b)) * math.sin(a), r * math.sin(b))))
        verts.append(row)
    for i in range(seg):
        for j in range(ring):
            bm.faces.new((verts[i][j], verts[(i + 1) % seg][j], verts[(i + 1) % seg][(j + 1) % ring], verts[i][(j + 1) % ring]))
    o = _obj(_name(name), bm, _m(mat), smooth=True)
    return _place(o, _v3(loc, 'loc'), rot)


def plane(size=(10, 10), loc=(0, 0, 0), mat=None, rot=(0, 0, 0), name='Plane'):
    sx, sy = (size if isinstance(size, (tuple, list)) else (size, size))[:2]
    bm = bmesh.new()
    vs = [bm.verts.new((x * sx / 2, y * sy / 2, 0)) for x, y in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
    bm.faces.new(vs)
    o = _obj(_name(name), bm, _m(mat))
    return _place(o, _v3(loc, 'loc'), rot)


def group(name='Group', loc=(0, 0, 0), rot=(0, 0, 0)):
    """An empty to hold parts that move together: k.parent(part, g)."""
    e = bpy.data.objects.new(_name(name), None)
    e.empty_display_size = 0.3
    _coll().objects.link(e)
    return _place(e, _v3(loc, 'loc'), rot)


def _world(o):
    """An object's world matrix from its own transforms (Blender's copy is only fresh after an update)."""
    m = o.matrix_basis.copy()
    while o.parent is not None:
        m = o.parent.matrix_basis @ o.matrix_parent_inverse @ m
        o = o.parent
    return m


def parent(child, par):
    """Keeps the child where it is and makes it move with `par` (a group, any object, or a figure's hand)."""
    if isinstance(child, (list, tuple)):
        for c in child:
            parent(c, par)
        return par
    if isinstance(par, Figure):
        par = par.joints['hand_r']
        bpy.context.view_layer.update()
        w, pw = child.matrix_world.copy(), par.matrix_world.copy()
    else:
        w, pw = _world(child), _world(par)
    child.parent = par
    child.matrix_parent_inverse = pw.inverted() @ w @ child.matrix_basis.inverted()
    return child


def hide(o):
    o.hide_render = True
    o.hide_viewport = True
    return o


# --------------------------------------------------------------------------- world, light, ground


def _sun_dir(el, az):
    el, az = math.radians(el), math.radians(az)
    return Vector((math.sin(az) * math.cos(el), math.cos(az) * math.cos(el), math.sin(el)))


def _sky(nt, out, el, az, light, seen, tint=None):
    """A physical sky: `light` is how strongly it lights the scene (soft fill, the sun lamp is the key), `seen` how
    bright it looks to the camera. EEVEE's world light has no shadows, so a lamp casts them instead."""
    sk = nt.nodes.new('ShaderNodeTexSky')
    # Blender 5 renamed the physical sky (Nishita became multiple scattering) and its dust (now aerosols).
    kinds = [e.identifier for e in sk.bl_rna.properties['sky_type'].enum_items]
    sk.sky_type = 'NISHITA' if 'NISHITA' in kinds else 'MULTIPLE_SCATTERING'
    sk.sun_elevation = math.radians(el)
    sk.sun_rotation = math.radians(az)
    sk.sun_size = math.radians(1.6)
    sk.sun_disc = False
    sk.altitude = 120.0
    sk.air_density = 1.0
    if hasattr(sk, 'dust_density'):
        sk.dust_density = 0.8
    else:
        sk.aerosol_density = 0.8
    lit = nt.nodes.new('ShaderNodeBackground')
    lit.inputs['Strength'].default_value = light
    cam = nt.nodes.new('ShaderNodeBackground')
    cam.inputs['Strength'].default_value = seen
    sky = sk.outputs['Color']
    if sk.sky_type != 'NISHITA' and el < 14:
        # Blender 5's sky stays blue away from a low sun, where the old one glowed warm: warm it the same way.
        mx = nt.nodes.new('ShaderNodeMix')
        mx.data_type = 'RGBA'
        mx.blend_type = 'MULTIPLY'
        mx.inputs[0].default_value = min(0.75, (14 - el) / 14 * 0.8)
        a, b = [i for i in mx.inputs if i.type == 'RGBA'][:2]
        nt.links.new(sky, a)
        b.default_value = colour(tint, 0, 1) if tint else (1.0, 0.62, 0.36, 1.0)
        sky = [o for o in mx.outputs if o.type == 'RGBA'][0]
    for bg in (lit, cam):
        nt.links.new(sky, bg.inputs['Color'])
    lp = nt.nodes.new('ShaderNodeLightPath')
    mix = nt.nodes.new('ShaderNodeMixShader')
    nt.links.new(lp.outputs['Is Camera Ray'], mix.inputs['Fac'])
    nt.links.new(lit.outputs['Background'], mix.inputs[1])
    nt.links.new(cam.outputs['Background'], mix.inputs[2])
    nt.links.new(mix.outputs['Shader'], out.inputs['Surface'])


def _sun(el, az, energy, c, angle=1.0, name='Sun'):
    o = bpy.data.objects.get(name)
    if o is None:
        o = bpy.data.objects.new(name, bpy.data.lights.new(name, 'SUN'))
        bpy.context.scene.collection.objects.link(o)
    o.data.energy = energy
    o.data.angle = math.radians(angle)
    o.data.color = colour(c, 0, 1)[:3]
    d = _sun_dir(el, az)
    o.rotation_euler = (-d).to_track_quat('-Z', 'Y').to_euler()
    return o


# preset: (sun elevation, sky strength, sun lamp energy, lamp colour, exposure, look)
# preset: (sun elevation, sky light, sky as seen, sun lamp energy, lamp colour, exposure)
WORLDS = {
    'day': (40, 0.12, 0.09, 4.5, '#fff6ea', 0.0),
    'morning': (16, 0.14, 0.13, 3.8, '#ffe8cc', 0.0),
    'golden': (6, 0.2, 0.3, 3.2, '#ffc58a', 0.0),
    'dusk': (1.0, 0.5, 0.9, 1.0, '#ff9468', 0.3),
}


def world(preset='day', sun=230, haze=0.0):
    """The sky and its sun. preset: day, morning, golden, dusk, night, overcast, studio or interior. sun is the
    compass direction the sunlight comes from (and the moon at night). haze 0..1 adds air in the distance."""
    scn = bpy.context.scene
    w = scn.world or bpy.data.worlds.new('World')
    scn.world = w
    w.use_nodes = True
    nt = w.node_tree
    nt.nodes.clear()
    out = nt.nodes.new('ShaderNodeOutputWorld')
    for o in [o for o in bpy.data.objects if o.name in ('Sun', 'Fill', 'Rim')]:
        bpy.data.objects.remove(o, do_unlink=True)
    preset = str(preset).lower()
    S['world'] = preset
    exposure = 0.0
    if preset in WORLDS:
        el, light_, seen, energy, c, exposure = WORLDS[preset]
        t = S['job'].get('tune') or {}
        light_, seen, energy, exposure = t.get('light', light_), t.get('seen', seen), t.get('energy', energy), t.get('exposure', exposure)
        _sky(nt, out, el, sun, light_, seen, tint=c)
        _sun(el, sun, energy, c, angle=1.5)
    elif preset == 'night':
        bg = nt.nodes.new('ShaderNodeBackground')
        grad = _gradient(nt, '#1a2a52', '#060a18')
        nt.links.new(grad, bg.inputs['Color'])
        bg.inputs['Strength'].default_value = 1.0
        nt.links.new(bg.outputs['Background'], out.inputs['Surface'])
        _sun(35, sun, 0.7, '#a9bfff', angle=2.0)
        exposure = 1.1
    elif preset in ('overcast', 'studio', 'interior'):
        top, bottom, strength = {'overcast': ('#c9d2da', '#8e9498', 1.4), 'studio': ('#e8e6e2', '#7d7b78', 1.0), 'interior': ('#d9cbb6', '#6f6558', 0.6)}[preset]
        bg = nt.nodes.new('ShaderNodeBackground')
        nt.links.new(_gradient(nt, top, bottom), bg.inputs['Color'])
        bg.inputs['Strength'].default_value = strength
        nt.links.new(bg.outputs['Background'], out.inputs['Surface'])
        if preset == 'overcast':
            _sun(55, sun, 0.6, '#f2f4f7', angle=25)
            exposure = -0.3
        elif preset == 'studio':
            _sun(45, sun, 2.0, '#fff6ec', angle=8)
            _sun(20, sun + 140, 0.6, '#dfe9ff', angle=20, name='Fill')
            exposure = -0.6
        else:
            _sun(30, sun, 1.4, '#ffe2bd', angle=6)
            exposure = 0.3
    else:
        raise KitError('k.world preset must be one of day, morning, golden, dusk, night, overcast, studio, interior.')
    S['exposure'] = exposure
    S['haze'] = max(0.0, min(1.0, float(haze)))
    return w


def _gradient(nt, top, bottom):
    tc = nt.nodes.new('ShaderNodeTexCoord')
    sep = nt.nodes.new('ShaderNodeSeparateXYZ')
    nt.links.new(tc.outputs['Generated'], sep.inputs['Vector'])
    mr = nt.nodes.new('ShaderNodeMapRange')
    _sock(mr.inputs, 'From Min').default_value = -0.1
    _sock(mr.inputs, 'From Max').default_value = 0.6
    nt.links.new(sep.outputs['Z'], _sock(mr.inputs, 'Value'))
    return _mix(nt, _sock(mr.outputs, 'Result'), colour(bottom, 0, 1), colour(top, 0, 1))


def light(kind='point', loc=(0, 0, 3), c='#ffd9a8', power=300, size=0.3, aim=None):
    """A lamp: kind point, spot or area. power in watts. aim (x, y, z) points a spot or area light."""
    kind = str(kind).upper()
    if kind not in ('POINT', 'SPOT', 'AREA'):
        raise KitError('k.light kind must be point, spot or area.')
    d = bpy.data.lights.new(_name('Lamp'), kind)
    d.energy = float(power)
    d.color = colour(c, 0, 1)[:3]
    if kind == 'AREA':
        d.size = float(size)
    else:
        d.shadow_soft_size = float(size)
    o = bpy.data.objects.new(d.name, d)
    _coll().objects.link(o)
    o.location = _v3(loc, 'loc')
    if aim is not None:
        o.rotation_euler = (Vector(_v3(aim, 'aim')) - o.location).to_track_quat('-Z', 'Y').to_euler()
    return o


GROUNDS = {
    'grass': ('#5d8a3a', 0.8, 0.16), 'meadow': ('#6f9442', 0.8, 0.18), 'sand': ('#d6c296', 0.9, 0.08),
    'dirt': ('#7b5e43', 0.9, 0.12), 'stone': ('#8b867c', 0.75, 0.1), 'concrete': ('#9c9a95', 0.7, 0.06),
    'asphalt': ('#3e3f42', 0.8, 0.05), 'snow': ('#eef2f6', 0.55, 0.03), 'wood': ('#9a6a44', 0.55, 0.1),
    'tiles': ('#cfc8bc', 0.35, 0.05), 'carpet': ('#7a5a55', 0.95, 0.05), 'moon': ('#8e8a84', 0.9, 0.12),
}


def ground(kind='grass', c=None, size=1500):
    """The floor of the world, big enough that its edge meets the horizon. kind: grass, meadow, sand, dirt, stone,
    concrete, asphalt, snow, wood, tiles, carpet, moon or water."""
    kind = str(kind).lower()
    if kind == 'water':
        return plane(size, (0, 0, 0), water_mat(c or '#2c6f78'), name='Ground')
    if kind not in GROUNDS:
        raise KitError('k.ground kind must be one of %s or water.' % ', '.join(GROUNDS))
    base, rough, var = GROUNDS[kind]
    return plane(size, (0, 0, 0), mat(c or base, rough=rough, var=var, scale=3.0, bump=0.25), name='Ground')


def water(size=(40, 40), loc=(0, 0, 0.02), c='#2c6f78'):
    """A sheet of moving water (a pond, river or sea)."""
    return plane(size, loc, water_mat(c), name='Water')


def hill(loc=(0, 0, 0), radius=20, height=5, mat=None, seed=1):
    """A smooth, slightly lumpy hill."""
    rnd = random.Random(seed)
    bm = bmesh.new()
    bmesh.ops.create_grid(bm, x_segments=48, y_segments=48, size=radius * 1.2)
    off = Vector((rnd.random() * 50, rnd.random() * 50, 0))
    for v in bm.verts:
        d = v.co.length / radius
        f = math.exp(-3.2 * d * d)
        v.co.z = height * f * (1 + 0.18 * noise.noise(v.co * 0.12 + off))
    o = _obj(_name('Hill'), bm, _m(mat, GROUNDS['grass'][0]), smooth=True)
    return _place(o, _v3(loc, 'loc'), None)


def mountain(loc=(0, 300, 0), radius=120, height=90, c='#7d8a96', snow=True, seed=2):
    """A distant faceted mountain, with a snow cap when snow=True."""
    rnd = random.Random(seed)
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=False, segments=14, radius1=radius, radius2=0, depth=height)
    bmesh.ops.subdivide_edges(bm, edges=bm.edges[:], cuts=3, use_grid_fill=True)
    for v in bm.verts:
        v.co.z += height / 2
        k2 = 1 - v.co.z / height
        v.co += Vector((rnd.uniform(-1, 1), rnd.uniform(-1, 1), rnd.uniform(-0.5, 0.5))) * radius * 0.07 * k2
    o = _obj(_name('Mountain'), bm, mat(c, rough=0.9, var=0.12, scale=20))
    _place(o, _v3(loc, 'loc'), None)
    if snow:
        cap = cone(radius * 0.32, height * 0.32, (loc[0], loc[1], loc[2] + height * 0.69), mat('#f2f5f8', rough=0.6, var=0.03), verts=14)
        cap.name = _name('Snowcap')
    return o


# --------------------------------------------------------------------------- props


def _prop(name, loc, heading=0.0):
    """A prop's root: its parts are built around (0, 0, 0) and attached with _add, then the root is placed."""
    g = bpy.data.objects.new(_name(name), None)
    g.empty_display_size = 0.3
    _coll().objects.link(g)
    g.location = _v3(loc, 'loc')
    g.rotation_euler = (0, 0, -math.radians(float(heading)))
    return g


def _add(g, *objs):
    for o in objs:
        o.parent = g
        o.matrix_parent_inverse = Matrix.Identity(4)
    return objs[0] if len(objs) == 1 else objs


def tree(loc=(0, 0, 0), height=6.0, kind='round', c=None, seed=None):
    """A stylised tree: kind round (leafy), pine, or bare. Returns its root."""
    rnd = random.Random(seed if seed is not None else S['n'])
    g = _prop('Tree', loc, rnd.uniform(0, 360))
    trunk = mat('#6b4b33', rough=0.8, var=0.12)
    h = float(height)
    kind = str(kind).lower()
    if kind == 'pine':
        _add(g, cyl(h * 0.035, h * 0.35, (0, 0, 0), trunk, verts=10))
        leaf = mat(c or '#3d6a42', rough=0.75, var=0.12)
        for z, r in ((0.22, 0.34), (0.45, 0.27), (0.66, 0.19)):
            _add(g, cone(h * r, h * 0.38, (0, 0, h * z), leaf, rot=(0, 0, rnd.uniform(0, 60)), verts=9))
    else:
        _add(g, cyl(h * 0.045, h * 0.6, (0, 0, 0), trunk, r2=h * 0.03, verts=10))
        if kind != 'bare':
            leaf = mat(c or rnd.choice(['#5f8f3d', '#6b9a44', '#557f37']), rough=0.7, var=0.14)
            for i in range(5):
                a = rnd.uniform(0, 6.28)
                off = h * 0.13 if i else 0
                _add(g, _blob(h * rnd.uniform(0.18, 0.25), (math.cos(a) * off, math.sin(a) * off, h * rnd.uniform(0.62, 0.76) + (0 if i else h * 0.06)), leaf, rnd))
        else:
            for i in range(4):
                a = i * 1.57 + rnd.uniform(-0.3, 0.3)
                _add(g, cyl(h * 0.015, h * 0.3, (0, 0, h * 0.45), trunk, rot=(34 * math.cos(a), 34 * math.sin(a), 0), r2=0.002, verts=6))
    return g


def _blob(r, loc, m, rnd):
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=3, radius=r)
    off = Vector((rnd.random() * 9, rnd.random() * 9, rnd.random() * 9))
    for v in bm.verts:
        v.co *= 1 + 0.12 * noise.noise(v.co * (2.2 / r) + off)
    o = _obj(_name('Leaves'), bm, m, smooth=True)
    o.location = loc
    return o


def bush(loc=(0, 0, 0), size=1.0, c=None, seed=None):
    rnd = random.Random(seed if seed is not None else S['n'])
    g = _prop('Bush', loc)
    m = mat(c or rnd.choice(['#5a8a3a', '#4f7d35', '#6a9444']), rough=0.75, var=0.15)
    for i in range(4):
        a = rnd.uniform(0, 6.28)
        _add(g, _blob(size * rnd.uniform(0.35, 0.5), (math.cos(a) * size * 0.3, math.sin(a) * size * 0.3, size * 0.3), m, rnd))
    return g


def rock(loc=(0, 0, 0), size=1.0, c='#8a857b', seed=None):
    """A faceted rock (flat faces, not a lumpy ball)."""
    rnd = random.Random(seed if seed is not None else S['n'])
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=1, radius=size * 0.5)
    for v in bm.verts:
        v.co = Vector((v.co.x * rnd.uniform(0.8, 1.3), v.co.y * rnd.uniform(0.8, 1.2), v.co.z * rnd.uniform(0.5, 0.8) + size * 0.2))
    o = _obj(_name('Rock'), bm, mat(c, rough=0.85, var=0.12, scale=2))
    _bevel(o, size * 0.03, 1)
    return _place(o, _v3(loc, 'loc'), (0, 0, rnd.uniform(0, 360)))


def flowers(loc=(0, 0, 0), area=3.0, count=40, colours=('#e8c04a', '#e07a8f', '#f2efe9', '#8f6ad0'), seed=None):
    rnd = random.Random(seed if seed is not None else S['n'])
    g = _prop('Flowers', loc)
    stem = mat('#4f7d35', rough=0.7)
    heads = [mat(c, rough=0.6, var=0.05) for c in colours]
    for i in range(int(count)):
        x, y = rnd.uniform(-area, area) / 2, rnd.uniform(-area, area) / 2
        h = rnd.uniform(0.15, 0.35)
        _add(g, cyl(0.008, h, (x, y, 0), stem, verts=5), sphere(rnd.uniform(0.025, 0.04), (x, y, h), rnd.choice(heads), scale=(1, 1, 0.6), segs=10))
    return g


def grass(area=(-10, -10, 10, 10), count=1500, c='#5d8a3a', seed=5, clear=()):
    """Tufts of grass blades over an area (use it near the camera so the ground has texture). Instanced, so cheap."""
    rnd = random.Random(seed)
    tpl = bpy.data.collections.new(_name('TplGrass'))
    bpy.context.scene.collection.children.link(tpl)
    bm = bmesh.new()
    for i in range(9):
        a = rnd.uniform(0, 6.28)
        h = rnd.uniform(0.12, 0.26)
        x, y = rnd.uniform(-0.05, 0.05), rnd.uniform(-0.05, 0.05)
        lean = Vector((math.cos(a), math.sin(a), 0)) * h * 0.35
        p = [bm.verts.new((x - 0.008 * math.sin(a), y + 0.008 * math.cos(a), 0)), bm.verts.new((x + 0.008 * math.sin(a), y - 0.008 * math.cos(a), 0)),
             bm.verts.new((x + lean.x, y + lean.y, h))]
        bm.faces.new(p)
    o = _obj(_name('Tuft'), bm, mat(c, rough=0.7, var=0.18, scale=0.5, bump=0), coll=tpl)
    o.data.polygons.foreach_set('use_smooth', [False] * len(o.data.polygons))
    bpy.context.view_layer.layer_collection.children[tpl.name].exclude = True
    x0, y0, x1, y1 = [float(v) for v in area]
    for i in range(int(min(count, 20000))):
        x, y = rnd.uniform(x0, x1), rnd.uniform(y0, y1)
        if any((x - cx) ** 2 + (y - cy) ** 2 < r * r for cx, cy, r in clear):
            continue
        e = bpy.data.objects.new('G', None)
        e.instance_type = 'COLLECTION'
        e.instance_collection = tpl
        e.location = (x, y, 0)
        e.rotation_euler = (0, 0, rnd.uniform(0, 6.28))
        s_ = rnd.uniform(0.7, 1.4)
        e.scale = (s_, s_, s_)
        _coll().objects.link(e)
    return count


def building(loc=(0, 0, 0), size=(10, 10, 15), c='#d8cbb6', roof='flat', windows=True, lit=None, heading=0, seed=None):
    """A building (w, d, h): body, window grid on every side, door on the front (the side its heading faces),
    roof flat or gable. lit 0..1 is the share of windows glowing (default: most at night, none by day)."""
    rnd = random.Random(seed if seed is not None else S['n'])
    w, d, h = _v3(size, 'size')
    g = _prop('Building', loc, heading)
    _add(g, box((w, d, h), (0, 0, 0), mat(c, rough=0.8, var=0.08, scale=3), bevel=0.06))
    if lit is None:
        lit = 0.7 if S.get('world') in ('night', 'dusk') else 0.0
    if windows:
        glass = mat('#2a3440', rough=0.12, metal=0.2, var=0.0, bump=0)
        glow = mat('#ffd9a0', emit=6.0, var=0.0, bump=0)
        frame_m = mat('#ece6dc', rough=0.6, var=0.03)
        floors = max(1, int(h / 3.2))
        dark, lit_bm, frames_bm = bmesh.new(), bmesh.new(), bmesh.new()
        for side, (axis, length, depth, sgn) in enumerate((('x', w, d, 1), ('y', d, w, 1), ('x', w, d, -1), ('y', d, w, -1))):
            cols = max(1, int(length / 2.6))
            for f in range(floors):
                for cidx in range(cols):
                    if side == 0 and f == 0 and cidx == cols // 2:
                        continue  # the door goes here
                    u = (cidx + 0.5) / cols * length - length / 2
                    z = f * 3.2 + 1.2
                    if z + 1.7 > h:
                        continue
                    pane = lit_bm if rnd.random() < lit else dark
                    _quad_box(frames_bm, axis, u, sgn * (depth / 2 + 0.015), z - 0.1, 1.3, 1.75, 0.03)
                    _quad_box(pane, axis, u, sgn * (depth / 2 + 0.03), z, 1.1, 1.55, 0.03)
        for b_, m_ in ((dark, glass), (lit_bm, glow), (frames_bm, frame_m)):
            if len(b_.verts):
                _add(g, _obj(_name('Windows'), b_, m_))
            else:
                b_.free()
    _add(g, box((1.4, 0.12, 2.3), (0, d / 2, 0), mat('#5b4636', rough=0.6), bevel=0.02))
    if roof == 'gable':
        bm = bmesh.new()
        a, b2, top = w / 2 + 0.4, d / 2 + 0.4, min(w, d) * 0.35
        v = [bm.verts.new(p) for p in ((-a, -b2, 0), (a, -b2, 0), (a, b2, 0), (-a, b2, 0), (-a, 0, top), (a, 0, top))]
        for f in ((0, 1, 5, 4), (3, 2, 5, 4), (0, 3, 4), (1, 2, 5), (0, 1, 2, 3)):
            bm.faces.new([v[i] for i in f])
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
        r = _obj(_name('Roof'), bm, mat('#8e4a3a', rough=0.7, var=0.1))
        r.location = (0, 0, h)
        _add(g, r)
    else:
        _add(g, box((w + 0.3, d + 0.3, 0.5), (0, 0, h), mat(c, rough=0.8, var=0.06), bevel=0.04))
    return g


def _quad_box(bm, axis, u, off, z, w, h, depth):
    x0, x1 = u - w / 2, u + w / 2
    pts = []
    for a in (x0, x1):
        for b in (z, z + h):
            for c in (off - depth / 2, off + depth / 2):
                pts.append((a, c, b) if axis == 'x' else (c, a, b))
    vs = [bm.verts.new(p) for p in pts]
    for f in ((0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)):
        bm.faces.new([vs[i] for i in f])


def house(loc=(0, 0, 0), c='#e9dcc6', roof_c='#9a4f3c', heading=0, seed=None):
    """A small two-storey house with a gable roof, a door and a chimney."""
    g = building(loc, (8, 7, 5.6), c, roof='gable', heading=heading, seed=seed)
    for o in g.children:
        if o.name.startswith('Roof'):
            o.data.materials[0] = mat(roof_c, rough=0.7, var=0.1)
    _add(g, box((0.7, 0.7, 2.2), (2.2, -1.0, 5.6), mat('#8a5a48', rough=0.8)))
    return g


def car(loc=(0, 0, 0), c='#c4422f', heading=0, kind='sedan'):
    """A stylised car (kind sedan, van or truck) facing `heading`. Its wheels roll when it moves with k.path()."""
    g = _prop('Car', loc, heading)
    body = mat(c, rough=0.25, metal=0.4, var=0.03, bump=0.02)
    glass = mat('#1d2630', rough=0.05, metal=0.3, var=0.0, bump=0)
    dark = mat('#1b1b1d', rough=0.7, var=0.04)
    L, W = (4.3, 1.85) if kind == 'sedan' else (5.0, 2.0)
    _add(g, box((W, L, 0.75), (0, 0, 0.32), body, bevel=0.22))
    if kind == 'truck':
        _add(g, box((W * 0.96, L * 0.36, 0.85), (0, L * 0.22, 1.0), body, bevel=0.15),
             box((W * 0.9, L * 0.3, 0.6), (0, L * 0.24, 1.1), glass, bevel=0.1),
             box((W * 0.98, L * 0.55, 0.35), (0, -L * 0.2, 1.05), dark, bevel=0.06))
    else:
        cab_l, y = (L * 0.48, -L * 0.04) if kind == 'sedan' else (L * 0.85, 0)
        _add(g, box((W * 0.86, cab_l, 0.62), (0, y, 1.02), body, bevel=0.2), box((W * 0.88, cab_l * 0.92, 0.48), (0, y, 1.08), glass, bevel=0.16))
    night = S.get('world') in ('night', 'dusk')
    for sx in (-1, 1):
        _add(g, sphere(0.11, (sx * W * 0.33, L / 2 - 0.02, 0.72), mat('#fff3d6', emit=4.0 if night else 0.6, var=0, bump=0), scale=(1.2, 0.5, 0.7)),
             sphere(0.1, (sx * W * 0.36, -L / 2 + 0.02, 0.78), mat('#c4202a', emit=2.0, var=0, bump=0), scale=(1.2, 0.5, 0.6)))
    if night:
        for sx in (-1, 1):
            sp = light('spot', (sx * W * 0.33, L / 2, 0.72), '#fff0d0', power=900, size=0.1)
            sp.rotation_euler = (math.radians(-80), 0, 0)
            sp.data.spot_size = math.radians(55)
            _add(g, sp)
            sp.rotation_euler = (math.radians(80), 0, math.radians(180))
    tyre = mat('#202022', rough=0.85, var=0.03)
    hub = mat('#c4c8cc', rough=0.3, metal=0.9, var=0.02)
    names = []
    for sx in (-1, 1):
        for sy in (-1, 1):
            wg = bpy.data.objects.new(_name('Wheel'), None)
            _coll().objects.link(wg)
            wg.location = (sx * (W / 2 - 0.13), sy * L * 0.32, 0.36)
            _add(g, wg)
            _add(wg, cyl(0.36, 0.26, (-0.13, 0, 0), tyre, rot=(0, 90, 0), bevel=0.05), cyl(0.2, 0.28, (-0.14, 0, 0), hub, rot=(0, 90, 0), verts=12))
            names.append(wg.name)
    g['wheels'] = names
    return g


def lamp_post(loc=(0, 0, 0), height=4.2, on=None):
    """A street lamp; it shines when on (default: at dusk and night)."""
    g = _prop('LampPost', loc)
    metal = mat('#2e3136', rough=0.45, metal=0.7, var=0.03)
    on = S.get('world') in ('night', 'dusk') if on is None else on
    _add(g, cyl(0.07, height, (0, 0, 0), metal, verts=12), cyl(0.18, 0.12, (0, 0, height), metal, r2=0.06, verts=16),
         sphere(0.16, (0, 0, height - 0.06), mat('#fff0cf', emit=8.0 if on else 0.3, var=0, bump=0), scale=(1, 1, 0.7)))
    if on:
        _add(g, light('point', (0, 0, height - 0.3), '#ffd39a', power=900, size=0.2))
    return g


def bench(loc=(0, 0, 0), heading=0, c='#8a6142'):
    g = _prop('Bench', loc, heading)
    wood = mat(c, rough=0.65, var=0.12)
    iron = mat('#2e3136', rough=0.5, metal=0.6)
    _add(g, box((1.6, 0.45, 0.06), (0, 0, 0.42), wood), box((1.6, 0.06, 0.4), (0, -0.22, 0.5), wood, rot=(-12, 0, 0)),
         box((0.06, 0.45, 0.42), (-0.7, 0, 0), iron), box((0.06, 0.45, 0.42), (0.7, 0, 0), iron))
    return g


def table(loc=(0, 0, 0), size=(1.4, 0.8), c='#9a6b45', height=0.75, round_top=False):
    g = _prop('Table', loc)
    wood = mat(c, rough=0.5, var=0.1)
    if round_top:
        _add(g, cyl(size[0] / 2, 0.05, (0, 0, height - 0.05), wood, bevel=0.01), cyl(0.05, height - 0.05, (0, 0, 0), wood, verts=12))
    else:
        _add(g, box((size[0], size[1], 0.05), (0, 0, height - 0.05), wood, bevel=0.01))
        for sx in (-1, 1):
            for sy in (-1, 1):
                _add(g, box((0.06, 0.06, height - 0.05), (sx * (size[0] / 2 - 0.08), sy * (size[1] / 2 - 0.08), 0), wood))
    return g


def chair(loc=(0, 0, 0), heading=0, c='#7a5236'):
    g = _prop('Chair', loc, heading)
    wood = mat(c, rough=0.55, var=0.1)
    _add(g, box((0.45, 0.45, 0.05), (0, 0, 0.43), wood), box((0.45, 0.05, 0.5), (0, -0.2, 0.48), wood))
    for sx in (-1, 1):
        for sy in (-1, 1):
            _add(g, box((0.04, 0.04, 0.43), (sx * 0.19, sy * 0.19, 0), wood))
    return g


def fence(start=(0, 0), end=(10, 0), height=1.0, c='#e8e2d6'):
    m = mat(c, rough=0.6, var=0.06)
    a, b = Vector(_v3(start, 'start')), Vector(_v3(end, 'end'))
    length = (b - a).length
    heading = math.degrees(math.atan2(b.x - a.x, b.y - a.y))
    g = _prop('Fence', (a + b) / 2, heading)
    n = max(1, int(length / 1.5))
    for i in range(n + 1):
        _add(g, box((0.1, 0.1, height), (0, -length / 2 + length * i / n, 0), m))
    for z in (height * 0.35, height * 0.75):
        _add(g, box((0.05, length, 0.09), (0, 0, z), m))
    return g


def road(start=(0, -50), end=(0, 50), width=7.0, lines=True):
    """A straight asphalt road with kerbs and dashed centre lines (no words or signs)."""
    a, b = Vector(_v3(start, 'start')), Vector(_v3(end, 'end'))
    length = (b - a).length
    heading = math.degrees(math.atan2(b.x - a.x, b.y - a.y))
    g = _prop('Road', (a + b) / 2, heading)
    _add(g, box((width, length, 0.04), (0, 0, 0), mat('#3c3d40', rough=0.85, var=0.06, scale=4), bevel=0))
    for sx in (-1, 1):
        _add(g, box((0.3, length, 0.14), (sx * (width / 2 + 0.15), 0, 0), mat('#a9a69f', rough=0.8), bevel=0.03))
    if lines:
        paint = mat('#ece6d6', rough=0.6, var=0.03)
        n = int(length / 6)
        for i in range(n):
            _add(g, box((0.15, 3.0, 0.01), (0, -length / 2 + (i + 0.5) * length / n, 0.041), paint, bevel=0))
    return g


def cloud(loc=(0, 80, 40), size=10.0, seed=None):
    rnd = random.Random(seed if seed is not None else S['n'])
    g = _prop('Cloud', loc)
    # A soft glow of its own: a cloud is lit through, so it never goes dark when the sun is behind it or something
    # in the scene shades it, and it casts no shadow on the land below.
    m = mat('#f4f4f2', rough=0.9, var=0.03, bump=0, emit=0.6)
    for i in range(6):
        puff = sphere(size * rnd.uniform(0.22, 0.38), (rnd.uniform(-0.5, 0.5) * size, rnd.uniform(-0.15, 0.15) * size, rnd.uniform(-0.05, 0.15) * size), m, scale=(1.3, 1, 0.7))
        puff.visible_shadow = False
        _add(g, puff)
    return g


SCATTER = {'tree': tree, 'pine': lambda loc, seed: tree(loc, random.Random(seed).uniform(5, 9), 'pine', seed=seed),
           'bush': bush, 'rock': rock, 'flowers': flowers}


def scatter(kind='tree', count=20, area=(-40, -40, 40, 40), seed=1, clear=(), size=1.0):
    """Places `count` trees, pines, bushes, rocks or flowers at random in area (x0, y0, x1, y1), keeping clear of
    circles (x, y, radius) listed in `clear` (paths, the action, the camera). Copies are instanced, so it is cheap."""
    if kind not in SCATTER:
        raise KitError('k.scatter kind must be one of %s.' % ', '.join(SCATTER))
    rnd = random.Random(seed)
    templates = []
    for i in range(3):
        c = bpy.data.collections.new(_name('Tpl'))
        bpy.context.scene.collection.children.link(c)
        before = set(bpy.data.objects)
        fn = SCATTER[kind]
        if kind == 'tree':
            fn((0, 0, 0), rnd.uniform(5, 8) * size, seed=seed * 7 + i)
        elif kind in ('rock', 'bush'):
            fn((0, 0, 0), size, seed=seed * 7 + i)
        else:
            fn((0, 0, 0), seed=seed * 7 + i)
        for o in set(bpy.data.objects) - before:
            for uc in list(o.users_collection):
                uc.objects.unlink(o)
            c.objects.link(o)
        bpy.context.view_layer.layer_collection.children[c.name].exclude = True
        templates.append(c)
    x0, y0, x1, y1 = [float(v) for v in area]
    placed = 0
    for _ in range(int(count) * 6):
        if placed >= int(count):
            break
        x, y = rnd.uniform(x0, x1), rnd.uniform(y0, y1)
        if any((x - cx) ** 2 + (y - cy) ** 2 < r * r for cx, cy, r in clear):
            continue
        e = bpy.data.objects.new(_name('Copy'), None)
        e.instance_type = 'COLLECTION'
        e.instance_collection = rnd.choice(templates)
        e.location = (x, y, 0)
        e.rotation_euler = (0, 0, rnd.uniform(0, 6.28))
        s = rnd.uniform(0.8, 1.25)
        e.scale = (s, s, s)
        _coll().objects.link(e)
        placed += 1
    return placed


# --------------------------------------------------------------------------- motion


def _ease(t, how='smooth'):
    t = max(0.0, min(1.0, t))
    if how == 'linear':
        return t
    if how == 'in':
        return t * t
    if how == 'out':
        return 1 - (1 - t) * (1 - t)
    return t * t * (3 - 2 * t)


def frame(seconds):
    """Seconds from the start of the shot to a frame number."""
    return int(round(float(seconds) * S['job']['fps']))


def move(o, keys, ease='smooth'):
    """Animates an object through keys: a list of (frame, loc) or (frame, loc, rot_degrees) or
    (frame, loc, rot_degrees, scale). Frames in between are eased."""
    if isinstance(o, Figure):
        raise KitError('Move a figure with fig.walk(), fig.run() or fig.go().')
    # Checked here, where the scene can be told which call is wrong, not later while the motion is baked.
    def _key(kk):
        if not isinstance(kk, (tuple, list)) or not 2 <= len(kk) <= 4:
            raise KitError('k.move keys are (frame, loc), (frame, loc, rot) or (frame, loc, rot, scale); got %r.' % (kk,))
        try:
            frame = float(kk[0])
        except (TypeError, ValueError):
            raise KitError('k.move: a key starts with its frame number; got %r.' % (kk[0],))
        return (frame,) + tuple(tuple(_v3(part, name)) for part, name in zip(kk[1:], ('loc', 'rot', 'scale')))
    keys = sorted([_key(kk) for kk in keys], key=lambda kk: kk[0])
    if not keys:
        return o
    S['motions'].append(('keys', o, keys, ease))
    return o


def spin(o, axis='z', turns=1.0, start=0, end=None):
    """Turns an object `turns` times around its own axis between two frames, at an even speed."""
    S['motions'].append(('spin', o, str(axis).lower(), float(turns), int(start), S['job']['frames'] - 1 if end is None else int(end)))
    return o


def bob(o, height=0.1, period=2.0, axis='z'):
    """Floats an object up and down (or sways it along x or y) by `height` every `period` seconds."""
    S['motions'].append(('bob', o, float(height), float(period), str(axis).lower()))
    return o


def path(o, points, start=0, end=None, ease='smooth', face=True, wheels=True):
    """Moves an object (a car, a boat, a ball) along points [(x, y) or (x, y, z), ...] between two frames.
    It turns to face its way when face=True, and a car's wheels roll."""
    pts = [Vector(_v3(p, 'point')) for p in points]
    if len(pts) < 2:
        raise KitError('k.path needs at least two points.')
    S['motions'].append(('path', o, pts, int(start), S['job']['frames'] - 1 if end is None else int(end), ease, bool(face), bool(wheels)))
    return o


def _along(pts, t):
    lens = [(pts[i + 1] - pts[i]).length for i in range(len(pts) - 1)]
    total = sum(lens) or 1e-6
    d = t * total
    for i, L in enumerate(lens):
        if d <= L or i == len(lens) - 1:
            u = 0 if L == 0 else min(1.0, d / L)
            p = pts[i].lerp(pts[i + 1], u)
            v = pts[i + 1] - pts[i]
            return p, math.degrees(math.atan2(v.x, v.y)), total
        d -= L
    return pts[-1], 0.0, total


def _bake_motions():
    frames = S['job']['frames']
    for m in S['motions']:
        kind, o = m[0], m[1]
        if kind == 'keys':
            _, _, keys, ease = m
            for f in range(frames):
                i = 0
                while i + 1 < len(keys) and keys[i + 1][0] <= f:
                    i += 1
                a = keys[i]
                b = keys[min(i + 1, len(keys) - 1)]
                t = 0 if b[0] == a[0] else _ease((f - a[0]) / (b[0] - a[0]), ease)
                o.location = Vector(_v3(a[1], 'loc')).lerp(Vector(_v3(b[1], 'loc')), t)
                o.keyframe_insert('location', frame=f)
                if len(a) > 2 and len(b) > 2:
                    ra, rb = _v3(a[2], 'rot'), _v3(b[2], 'rot')
                    o.rotation_euler = [math.radians(x + (y - x) * t) for x, y in zip(ra, rb)]
                    o.keyframe_insert('rotation_euler', frame=f)
                if len(a) > 3 and len(b) > 3:
                    sa, sb = _v3(a[3], 'scale'), _v3(b[3], 'scale')
                    o.scale = [x + (y - x) * t for x, y in zip(sa, sb)]
                    o.keyframe_insert('scale', frame=f)
        elif kind == 'spin':
            _, _, axis, turns, start, end = m
            idx = 'xyz'.index(axis) if axis in 'xyz' else 2
            base = o.rotation_euler[idx]
            for f in range(frames):
                t = max(0.0, min(1.0, (f - start) / max(1, end - start)))
                o.rotation_euler[idx] = base + t * turns * 2 * math.pi
                o.keyframe_insert('rotation_euler', index=idx, frame=f)
        elif kind == 'bob':
            _, _, h, period, axis = m
            idx = 'xyz'.index(axis) if axis in 'xyz' else 2
            base = o.location[idx]
            fps = S['job']['fps']
            for f in range(frames):
                o.location[idx] = base + h * math.sin(2 * math.pi * f / fps / max(0.1, period))
                o.keyframe_insert('location', index=idx, frame=f)
        elif kind == 'path':
            _, _, pts, start, end, ease, face, wheels = m
            wheel_objs = [bpy.data.objects.get(n) for n in (o.get('wheels') or [])] if wheels else []
            prev, roll = None, 0.0
            for f in range(frames):
                t = _ease((f - start) / max(1, end - start), ease)
                p, heading, _total = _along(pts, t)
                o.location = p
                o.keyframe_insert('location', frame=f)
                if face:
                    o.rotation_euler = (0, 0, -math.radians(heading))
                    o.keyframe_insert('rotation_euler', frame=f)
                if prev is not None:
                    roll += (p - prev).length / 0.36
                prev = p.copy()
                for w_ in wheel_objs:
                    if w_:
                        w_.rotation_euler = (roll, 0, 0)
                        w_.keyframe_insert('rotation_euler', frame=f)
        if o.animation_data:
            _linear(o.animation_data)


def weather(kind='snow', count=400, area=(-15, -15, 15, 15), top=12.0):
    """Falling snow, rain, leaves or petals, or floating dust, over area (x0, y0, x1, y1). Loops through the shot."""
    kind = str(kind).lower()
    spec = {'snow': ('#f6f8fb', 0.025, 1.2, 'sphere'), 'rain': ('#b8c6d4', 0.008, 9.0, 'streak'), 'dust': ('#ffe9c4', 0.01, 0.15, 'sphere'),
            'leaves': ('#c8782e', 0.05, 1.0, 'leaf'), 'petals': ('#f2a6b8', 0.03, 0.8, 'leaf')}
    if kind not in spec:
        raise KitError('k.weather kind must be snow, rain, dust, leaves or petals.')
    c, r, speed, shape = spec[kind]
    rnd = random.Random(7)
    m = mat(c, rough=0.6, var=0.0, bump=0, emit=0.3 if kind == 'dust' else 0)
    bm = bmesh.new()
    if shape == 'sphere':
        bmesh.ops.create_icosphere(bm, subdivisions=1, radius=r)
    elif shape == 'streak':
        bmesh.ops.create_cone(bm, cap_ends=True, segments=4, radius1=r, radius2=r, depth=0.35)
    else:
        bmesh.ops.create_grid(bm, x_segments=1, y_segments=1, size=r)
    me = bpy.data.meshes.new('Flake')
    bm.to_mesh(me)
    bm.free()
    me.materials.append(m)
    x0, y0, x1, y1 = [float(v) for v in area]
    frames, fps = S['job']['frames'], S['job']['fps']
    for i in range(int(min(count, 2000))):
        o = bpy.data.objects.new(_name('Flake'), me)
        _coll().objects.link(o)
        x, y = rnd.uniform(x0, x1), rnd.uniform(y0, y1)
        fall = top / speed * fps  # frames to fall the whole height
        phase = rnd.uniform(0, fall)
        drift = rnd.uniform(-0.6, 0.6) if kind != 'rain' else 0.15
        for f in range(0, frames + 1, 2 if kind == 'rain' else 3):
            u = ((f + phase) % fall) / fall
            z = top * (1 - u) if kind != 'dust' else 0.4 + top * 0.25 * (0.5 + 0.5 * math.sin(2 * math.pi * (f + phase) / (fall * 4)))
            o.location = (x + drift * math.sin(f / fps * 1.3 + i), y + drift * 0.5 * math.cos(f / fps + i), z)
            o.keyframe_insert('location', frame=f)
            if shape == 'leaf':
                o.rotation_euler = (f * 0.11 + i, f * 0.07, f * 0.05)
                o.keyframe_insert('rotation_euler', frame=f)
        if o.animation_data:
            _linear(o.animation_data)
    return count


# --------------------------------------------------------------------------- figures

# Proportions as a share of height (a stylised hero, about 5.5 heads tall). The figure faces +Y in its own space.
P = dict(head_r=0.088, head_z=0.905, neck=0.82, shoulder_z=0.79, shoulder_x=0.125, hip_z=0.50, hip_x=0.072,
         thigh=0.225, shin=0.215, upper=0.15, fore=0.135, torso_rx=0.115, torso_ry=0.075)

ACTIONS = ('idle', 'walk', 'run', 'wave', 'point', 'talk', 'sit', 'cheer', 'jump', 'dance', 'look_around', 'nod',
           'reach', 'kneel', 'think', 'clap')


class Figure:
    """One cast member built from the film's figure spec. Give it actions; the kit bakes them frame by frame.

    fig.walk(to=(x, y), start=0, end=60)        fig.run(to=..., start, end)      fig.go(path=[...], start, end, gait)
    fig.idle(start, end)  fig.wave(start, end)  fig.point(at=(x, y, z), start, end)  fig.talk(start, end)
    fig.sit(start, end, seat=0.45)  fig.cheer(...)  fig.jump(start, end)  fig.dance(...)  fig.look_around(...)
    fig.nod(...)  fig.reach(at=..., ...)  fig.kneel(...)  fig.think(...)  fig.clap(...)
    fig.turn(heading, start, end)  fig.look(at=(x, y, z), start, end)  fig.hold(obj)
    """

    def __init__(self, cid, spec, loc, heading):
        self.id = cid
        self.spec = spec
        self.kind = spec.get('kind', 'person')
        self.h = max(0.3, min(4.0, float(spec.get('height', 1.7))))
        self.start = Vector(_v3(loc, 'loc'))
        self.heading = float(heading)
        self.acts = []      # (start, end, name, params)
        self.moves = []     # (start, end, points, gait)
        self.turns = []     # (start, end, heading)
        self.looks = []     # (start, end, target)
        self.joints = {}
        if self.kind == 'creature':
            _build_creature(self)
        else:
            _build_person(self)
        self.root.location = self.start
        self.root.rotation_euler = (0, 0, -math.radians(self.heading))

    # The point to aim a camera at: the chest for a person, the body for a creature.
    def aim(self, part='chest'):
        z = {'head': P['head_z'], 'chest': 0.7, 'hips': 0.5, 'feet': 0.05}.get(part, 0.7) * self.h
        if self.kind == 'creature':
            z = self.h * (0.75 if part == 'head' else 0.55)
        return z

    def _span(self, start, end):
        fr = S['job']['frames']
        s = 0 if start is None else int(start)
        e = fr - 1 if end is None else int(end)
        if e < s:
            raise KitError('An action ends (frame %d) before it starts (frame %d).' % (e, s))
        return s, e

    def _act(self, name, start, end, **params):
        s, e = self._span(start, end)
        self.acts.append((s, e, name, params))
        return self

    def idle(self, start=None, end=None):
        return self._act('idle', start, end)

    def walk(self, to=None, start=None, end=None, path=None):
        return self.go(path or [to], start, end, 'walk')

    def run(self, to=None, start=None, end=None, path=None):
        return self.go(path or [to], start, end, 'run')

    def go(self, path, start=None, end=None, gait='walk'):
        """Moves along points [(x, y), ...] from wherever it is, walking or running, facing the way it goes."""
        if not path or path[0] is None:
            raise KitError('fig.walk/run needs to=(x, y) or path=[(x, y), ...].')
        s, e = self._span(start, end)
        self.moves.append((s, e, [Vector(_v3(p, 'point')) for p in path], gait))
        self.acts.append((s, e, gait, {}))
        return self

    def turn(self, heading, start=None, end=None):
        s, e = self._span(start, end)
        self.turns.append((s, e, float(heading)))
        return self

    def look(self, at, start=None, end=None):
        s, e = self._span(start, end)
        self.looks.append((s, e, Vector(_v3(at, 'at'))))
        return self

    def wave(self, start=None, end=None):
        return self._act('wave', start, end)

    def point(self, at=(0, 5, 1.5), start=None, end=None):
        return self._act('point', start, end, at=Vector(_v3(at, 'at')))

    def reach(self, at=(0, 0.5, 1.0), start=None, end=None):
        return self._act('reach', start, end, at=Vector(_v3(at, 'at')))

    def talk(self, start=None, end=None):
        return self._act('talk', start, end)

    def sit(self, start=None, end=None, seat=0.45):
        return self._act('sit', start, end, seat=float(seat))

    def kneel(self, start=None, end=None):
        return self._act('kneel', start, end)

    def cheer(self, start=None, end=None):
        return self._act('cheer', start, end)

    def jump(self, start=None, end=None):
        return self._act('jump', start, end)

    def dance(self, start=None, end=None):
        return self._act('dance', start, end)

    def look_around(self, start=None, end=None):
        return self._act('look_around', start, end)

    def nod(self, start=None, end=None):
        return self._act('nod', start, end)

    def think(self, start=None, end=None):
        return self._act('think', start, end)

    def clap(self, start=None, end=None):
        return self._act('clap', start, end)

    def hold(self, obj, hand='right'):
        """Puts an object in a hand (place it at the hand first, or it is moved there)."""
        j = self.joints['hand_r' if hand == 'right' else 'hand_l']
        bpy.context.view_layer.update()
        obj.location = j.matrix_world.translation
        obj.parent = j
        obj.matrix_parent_inverse = j.matrix_world.inverted()
        return obj


def figure(cid, loc=(0, 0, 0), heading=0):
    """Places a cast member (an id from CAST) at loc, facing heading (compass degrees: 0 faces +Y)."""
    cast = S['job'].get('cast') or {}
    spec = cast.get(cid)
    if spec is None:
        raise KitError('No cast member %r. The cast is: %s.' % (cid, ', '.join(cast) or 'empty'))
    if spec.get('kind') == 'object':
        raise KitError('%s is an object, not a figure: build it with primitives from its look.' % cid)
    f = Figure(cid, spec, loc, heading)
    S['figures'].append(f)
    return f


def extra(loc=(0, 0, 0), heading=0, seed=1, **spec):
    """A passer-by or crowd member (not in the cast): a person with random plain clothes unless spec says."""
    rnd = random.Random(seed)
    base = {'kind': 'person', 'height': rnd.uniform(1.58, 1.85), 'build': rnd.choice(['slim', 'average', 'broad']),
            'skin': rnd.choice(['#f1c9a5', '#d9a47c', '#b07a52', '#7c4f33', '#5a3a26']),
            'hair': {'style': rnd.choice(['short', 'long', 'bun', 'buzz', 'curly', 'ponytail']), 'colour': rnd.choice(['#2b1d14', '#5a3a22', '#141414', '#a8743c'])},
            'top': {'style': rnd.choice(['tshirt', 'shirt', 'jacket', 'hoodie']), 'colour': rnd.choice(['#3a6fb0', '#c4422f', '#e8e2d6', '#4a4f57', '#6b8a4a', '#d6a640'])},
            'bottom': {'style': rnd.choice(['trousers', 'trousers', 'skirt', 'shorts']), 'colour': rnd.choice(['#2e3a55', '#3d3d40', '#8a7a62', '#1f1f22'])},
            'shoes': rnd.choice(['#2a2a2c', '#e8e4dc', '#6b4b33'])}
    base.update(spec)
    S['job'].setdefault('cast', {})['_extra%d' % seed] = base
    f = Figure('extra', base, loc, heading)
    S['figures'].append(f)
    return f


def _joint(fig, name, par, loc):
    e = bpy.data.objects.new('%s_%s' % (fig.id, name), None)
    e.empty_display_size = 0.05
    fig.coll.objects.link(e)
    if par is not None:
        e.parent = par
    e.location = loc
    fig.joints[name] = e
    return e


def _part(fig, j, o):
    o.parent = j
    o.matrix_parent_inverse = Matrix.Identity(4)
    for c in list(o.users_collection):
        c.objects.unlink(o)
    fig.coll.objects.link(o)
    return o


def _build_person(fig):
    sp, H = fig.spec, fig.h
    robot = fig.kind == 'robot'
    fig.coll = bpy.data.collections.new('Fig_%s' % fig.id)
    bpy.context.scene.collection.children.link(fig.coll)
    w = {'slim': 0.88, 'average': 1.0, 'broad': 1.16, 'child': 0.95}.get(sp.get('build', 'average'), 1.0)
    skin = mat(sp.get('skin', '#d9a47c'), rough=0.5, var=0.04, bump=0.02) if not robot else mat(sp.get('colour', '#c9ced6'), rough=0.3, metal=0.8, var=0.03)
    top = sp.get('top') or {}
    bot = sp.get('bottom') or {}
    tstyle, bstyle = top.get('style', 'tshirt'), bot.get('style', 'trousers')
    topm = mat(top.get('colour', '#3a6fb0'), rough=0.8, var=0.06, scale=0.4) if not robot else mat(sp.get('accent', '#2f3a48'), rough=0.4, metal=0.5)
    botm = mat(bot.get('colour', '#2e3a55'), rough=0.85, var=0.06, scale=0.4) if not robot else topm
    shoem = mat(sp.get('shoes', '#2a2a2c'), rough=0.6, var=0.04) if not robot else topm
    hair = sp.get('hair') or {}
    hairm = mat(hair.get('colour', '#2b1d14'), rough=0.6, var=0.08, scale=0.2)
    def s(v):  # a share of the figure's height, in metres
        return v * H

    root = _joint(fig, 'root', None, (0, 0, 0))
    fig.root = root
    hips = _joint(fig, 'hips', root, (0, 0, s(P['hip_z'])))
    spine = _joint(fig, 'spine', hips, (0, 0, s(0.04)))
    chest = _joint(fig, 'chest', spine, (0, 0, s(0.2)))
    neck = _joint(fig, 'neck', chest, (0, 0, s(P['neck'] - 0.74)))
    head = _joint(fig, 'head', neck, (0, 0, s(0.03)))
    sx, hx = s(P['shoulder_x']) * w, s(P['hip_x']) * w
    for side, sg in (('l', -1), ('r', 1)):
        sh = _joint(fig, 'shoulder_' + side, chest, (sg * sx, 0, s(P['shoulder_z'] - 0.74)))
        el = _joint(fig, 'elbow_' + side, sh, (0, 0, -s(P['upper'])))
        hd = _joint(fig, 'hand_' + side, el, (0, 0, -s(P['fore'])))
        hp = _joint(fig, 'hip_' + side, hips, (sg * hx, 0, 0))
        kn = _joint(fig, 'knee_' + side, hp, (0, 0, -s(P['thigh'])))
        an = _joint(fig, 'ankle_' + side, kn, (0, 0, -s(P['shin'])))
        arm_m = topm if tstyle in ('shirt', 'jacket', 'coat', 'hoodie', 'robe', 'sweater', 'suit') or robot else skin
        sleeve = topm if tstyle in ('tshirt', 'dress', 'shirt', 'jacket', 'coat', 'hoodie', 'robe', 'sweater', 'suit') else skin
        if robot:
            _part(fig, sh, box((s(0.06), s(0.06), s(P['upper'])), (0, 0, -s(P['upper'])), topm, bevel=s(0.012)))
            _part(fig, el, box((s(0.052), s(0.052), s(P['fore'])), (0, 0, -s(P['fore'])), skin, bevel=s(0.012)))
            _part(fig, sh, sphere(s(0.04), (0, 0, 0), skin))
        else:
            _part(fig, sh, capsule(s(0.036) * w, s(P['upper']) + s(0.03), (0, 0, -s(P['upper']) - s(0.015)), sleeve))
            _part(fig, el, capsule(s(0.03) * w, s(P['fore']) + s(0.02), (0, 0, -s(P['fore']) - s(0.01)), arm_m))
        _part(fig, hd, sphere(s(0.032), (0, s(0.004), -s(0.02)), skin, scale=(0.85, 0.7, 1.15)))
        legm_top = botm if bstyle in ('trousers', 'shorts', 'jeans') else skin
        legm_low = botm if bstyle in ('trousers', 'jeans') else skin
        if tstyle in ('dress', 'robe', 'coat'):
            legm_top = legm_top if bstyle in ('trousers', 'jeans') else skin
        if robot:
            _part(fig, hp, box((s(0.075), s(0.075), s(P['thigh'])), (0, 0, -s(P['thigh'])), topm, bevel=s(0.012)))
            _part(fig, kn, box((s(0.065), s(0.065), s(P['shin'])), (0, 0, -s(P['shin'])), skin, bevel=s(0.012)))
        else:
            _part(fig, hp, capsule(s(0.048) * w, s(P['thigh']) + s(0.04), (0, 0, -s(P['thigh']) - s(0.02)), legm_top))
            _part(fig, kn, capsule(s(0.039) * w, s(P['shin']) + s(0.03), (0, 0, -s(P['shin']) - s(0.015)), legm_low))
        _part(fig, an, box((s(0.058), s(0.13), s(0.05)), (0, s(0.03), -s(0.05)), shoem, bevel=s(0.018)))
    # Body.
    if robot:
        _part(fig, chest, box((s(0.26) * w, s(0.17), s(0.24)), (0, 0, -s(0.17)), topm, bevel=s(0.03)))
        _part(fig, hips, box((s(0.2) * w, s(0.14), s(0.1)), (0, 0, -s(0.03)), topm, bevel=s(0.02)))
    else:
        _part(fig, chest, sphere(s(P['torso_rx']), (0, 0, -s(0.06)), topm, scale=(w, P['torso_ry'] / P['torso_rx'] * (0.9 + 0.1 * w), 1.25)))
        _part(fig, spine, sphere(s(0.1), (0, 0, s(0.02)), topm, scale=(w * 0.95, 0.72, 1.0)))
        _part(fig, hips, sphere(s(0.098), (0, 0, s(0.01)), botm if bstyle in ('trousers', 'shorts', 'jeans', 'skirt') else topm, scale=(w, 0.72, 0.75)))
        if bstyle == 'skirt' or tstyle in ('dress', 'robe', 'coat'):
            length = {'robe': 0.46, 'coat': 0.3}.get(tstyle, 0.24)
            m_ = botm if bstyle == 'skirt' and tstyle not in ('dress', 'robe', 'coat') else topm
            _part(fig, hips, cyl(s(0.13) * w, s(length), (0, 0, -s(length) + s(0.04)), m_, r2=s(0.095) * w, verts=24))
    _part(fig, neck, cyl(s(0.03), s(0.05), (0, 0, -s(0.02)), skin, verts=16))
    # Head and face.
    hr = s(P['head_r'])
    hz = s(P['head_z'] - P['neck'] - 0.03)
    if robot:
        _part(fig, head, box((hr * 1.8, hr * 1.7, hr * 1.7), (0, 0, hz - hr * 0.85), skin, bevel=hr * 0.3))
        eye = mat(sp.get('eyes', '#5fd3ff'), emit=5.0, var=0, bump=0)
        for sg in (-1, 1):
            _part(fig, head, sphere(hr * 0.18, (sg * hr * 0.38, hr * 0.86, hz + hr * 0.05), eye, scale=(1, 0.4, 1)))
        _part(fig, head, cyl(hr * 0.05, hr * 0.5, (0, 0, hz + hr * 0.85), topm, verts=8))
        _part(fig, head, sphere(hr * 0.12, (0, 0, hz + hr * 1.38), eye))
    else:
        _part(fig, head, sphere(hr, (0, 0, hz), skin, scale=(0.95, 0.98, 1.06)))
        white = mat('#f4f1ea', rough=0.3, var=0, bump=0)
        iris = mat(sp.get('eyes', '#2b1d14'), rough=0.15, var=0, bump=0)
        eyes = []
        for sg in (-1, 1):
            e1 = _part(fig, head, sphere(hr * 0.17, (sg * hr * 0.36, hr * 0.84, hz + hr * 0.08), white, scale=(1, 0.55, 1.15)))
            e2 = _part(fig, head, sphere(hr * 0.1, (sg * hr * 0.36, hr * 0.92, hz + hr * 0.07), iris, scale=(1, 0.5, 1.2)))
            _part(fig, head, sphere(hr * 0.03, (sg * hr * 0.33, hr * 0.97, hz + hr * 0.12), mat('#ffffff', emit=1.5, var=0, bump=0)))
            _part(fig, head, box((hr * 0.3, hr * 0.06, hr * 0.06), (sg * hr * 0.36, hr * 0.86, hz + hr * 0.32), hairm, rot=(0, sg * -8, 0), bevel=hr * 0.02))
            eyes += [e1, e2]
        fig.eyes = eyes
        _part(fig, head, sphere(hr * 0.11, (0, hr * 0.98, hz - hr * 0.12), skin, scale=(0.8, 0.8, 1.0)))
        _part(fig, head, box((hr * 0.34, hr * 0.04, hr * 0.045), (0, hr * 0.9, hz - hr * 0.42), mat('#8a4a44', rough=0.4, var=0, bump=0), bevel=hr * 0.02))
        for sg in (-1, 1):
            _part(fig, head, sphere(hr * 0.16, (sg * hr * 0.95, 0, hz), skin, scale=(0.45, 0.8, 1.0)))
        _hair(fig, head, hair.get('style', 'short'), hairm, hr, hz)
    for acc in sp.get('accessories') or []:
        _accessory(fig, str(acc).lower(), hr, hz, head, chest, neck, topm, hairm, s)


def _hair(fig, head, style, m, hr, hz):
    style = str(style).lower()
    if style in ('bald', 'none'):
        return
    if style == 'buzz':
        _part(fig, head, sphere(hr * 1.01, (0, -hr * 0.06, hz + hr * 0.06), m, scale=(0.96, 0.97, 1.0)))
        return
    if style == 'headscarf':
        _part(fig, head, sphere(hr * 1.12, (0, -hr * 0.2, hz + hr * 0.04), m, scale=(1.0, 1.0, 1.08)))
        _part(fig, head, cyl(hr * 0.9, hr * 1.6, (0, -hr * 0.4, hz - hr * 1.9), m, r2=hr * 0.85, verts=24))
        return
    _part(fig, head, sphere(hr * 1.06, (0, -hr * 0.12, hz + hr * 0.12), m, scale=(0.98, 1.0, 1.0)))
    _part(fig, head, sphere(hr * 0.42, (hr * 0.3, hr * 0.5, hz + hr * 0.7), m, scale=(1.5, 0.8, 0.5), rot=(0, 18, 0)))
    if style == 'long':
        _part(fig, head, box((hr * 1.9, hr * 0.8, hr * 2.0), (0, -hr * 0.55, hz - hr * 1.6), m, bevel=hr * 0.35))
    elif style == 'bun':
        _part(fig, head, sphere(hr * 0.42, (0, -hr * 0.75, hz + hr * 0.75), m))
    elif style == 'ponytail':
        _part(fig, head, cone(hr * 0.3, hr * 1.5, (0, -hr * 1.0, hz + hr * 0.4), m, rot=(180 - 20, 0, 0), verts=12))
    elif style == 'curly':
        rnd = random.Random(3)
        for i in range(14):
            a, b = rnd.uniform(0, 6.28), rnd.uniform(0.1, 1.2)
            _part(fig, head, sphere(hr * 0.32, (math.cos(a) * math.sin(b) * hr, -abs(math.sin(a)) * math.sin(b) * hr - hr * 0.1, hz + math.cos(b) * hr * 0.95 + hr * 0.08), m))
    elif style == 'spiky':
        for i in range(7):
            a = -0.9 + i * 0.3
            _part(fig, head, cone(hr * 0.22, hr * 0.6, (math.sin(a) * hr * 0.6, -hr * 0.1, hz + hr * 0.85), m, rot=(-20, math.degrees(a) * 0.8, 0), verts=8))


def _accessory(fig, a, hr, hz, head, chest, neck, topm, hairm, s):
    dark = mat('#1d1d20', rough=0.3, var=0)
    if a == 'glasses':
        for sg in (-1, 1):
            _part(fig, head, torus(hr * 0.2, hr * 0.03, (sg * hr * 0.36, hr * 0.98, hz + hr * 0.08), dark, rot=(90, 0, 0)))
        _part(fig, head, box((hr * 0.25, hr * 0.03, hr * 0.03), (0, hr * 0.99, hz + hr * 0.07), dark, bevel=0))
    elif a in ('hat', 'cap', 'beanie'):
        c = mat(fig.spec.get('hat_colour', '#2e3a55'), rough=0.7, var=0.05)
        if a == 'cap':
            _part(fig, head, sphere(hr * 1.08, (0, -hr * 0.05, hz + hr * 0.2), c, scale=(1, 1.02, 0.75)))
            _part(fig, head, box((hr * 1.1, hr * 0.9, hr * 0.06), (0, hr * 0.85, hz + hr * 0.38), c, bevel=hr * 0.03))
        elif a == 'beanie':
            _part(fig, head, sphere(hr * 1.1, (0, -hr * 0.08, hz + hr * 0.25), c, scale=(1, 1, 0.9)))
        else:
            _part(fig, head, cyl(hr * 1.7, hr * 0.06, (0, 0, hz + hr * 0.55), c, verts=32))
            _part(fig, head, cyl(hr * 0.95, hr * 0.8, (0, 0, hz + hr * 0.55), c, r2=hr * 0.85, verts=32))
    elif a == 'scarf':
        _part(fig, neck, torus(s(0.05), s(0.022), (0, 0, s(0.0)), mat(fig.spec.get('scarf_colour', '#c4422f'), rough=0.9, var=0.08)))
    elif a == 'backpack':
        _part(fig, chest, box((s(0.2), s(0.09), s(0.24)), (0, -s(0.11), -s(0.22)), mat(fig.spec.get('bag_colour', '#6b4b33'), rough=0.8, var=0.08), bevel=s(0.02)))
    elif a == 'beard':
        _part(fig, head, sphere(hr * 0.62, (0, hr * 0.55, hz - hr * 0.55), hairm, scale=(1.05, 0.8, 0.85)))
    elif a in ('cape', 'apron', 'tie', 'lab coat', 'labcoat'):
        c = mat(fig.spec.get('accent', '#8a2232' if a == 'cape' else '#efeae0'), rough=0.85, var=0.06)
        if a == 'cape':
            _part(fig, chest, box((s(0.3), s(0.02), s(0.5)), (0, -s(0.1), -s(0.5)), c, rot=(-6, 0, 0), bevel=s(0.01)))
        elif a == 'tie':
            _part(fig, chest, box((s(0.03), s(0.01), s(0.16)), (0, s(0.08), -s(0.17)), mat('#8a2232', rough=0.5), bevel=0))
        else:
            _part(fig, chest, box((s(0.22), s(0.02), s(0.42)), (0, s(0.085), -s(0.5)), c, bevel=s(0.01)))


def _build_creature(fig):
    """A four-legged animal: species sets ears, snout, tail and proportions; colours from the spec."""
    sp, H = fig.spec, fig.h
    fig.coll = bpy.data.collections.new('Fig_%s' % fig.id)
    bpy.context.scene.collection.children.link(fig.coll)
    species = str(sp.get('species', 'dog')).lower()
    body = mat(sp.get('colour', '#a8743c'), rough=0.85, var=0.1, scale=0.3)
    belly = mat(sp.get('colour2', sp.get('colour', '#e8dcc6')), rough=0.85, var=0.06, scale=0.3)
    dark = mat('#1d1a18', rough=0.25, var=0)
    L = H * {'horse': 1.35, 'cat': 1.5, 'fox': 1.6, 'bear': 1.3, 'sheep': 1.2, 'rabbit': 1.1, 'deer': 1.3}.get(species, 1.45)
    leg = H * 0.5
    root = _joint(fig, 'root', None, (0, 0, 0))
    fig.root = root
    hips = _joint(fig, 'hips', root, (0, 0, leg))
    spine = _joint(fig, 'spine', hips, (0, 0, 0))
    chest = _joint(fig, 'chest', spine, (0, L * 0.3, 0))
    neck = _joint(fig, 'neck', chest, (0, L * 0.12, H * 0.12))
    head = _joint(fig, 'head', neck, (0, L * 0.08, H * 0.18))
    _part(fig, spine, sphere(H * 0.19, (0, L * 0.06, 0), body, scale=(0.85, L / H * 1.45, 0.9)))
    _part(fig, spine, sphere(H * 0.14, (0, L * 0.06, -H * 0.06), belly, scale=(0.8, L / H * 1.3, 0.7)))
    _part(fig, neck, capsule(H * 0.1, H * 0.42, (0, -L * 0.06, -H * 0.16), body, rot=(-35, 0, 0)))
    hr = H * 0.15
    _part(fig, head, sphere(hr, (0, 0, 0), body, scale=(0.95, 1.05, 0.95)))
    snout = {'cat': 0.35, 'rabbit': 0.35, 'bear': 0.6, 'sheep': 0.6}.get(species, 0.8 if species != 'horse' else 1.4)
    _part(fig, head, sphere(hr * 0.55, (0, hr * (0.7 + snout * 0.3), -hr * 0.25), belly, scale=(0.85, 0.6 + snout, 0.75)))
    _part(fig, head, sphere(hr * 0.15, (0, hr * (1.05 + snout * 0.6), -hr * 0.15), dark))
    for sg in (-1, 1):
        _part(fig, head, sphere(hr * 0.16, (sg * hr * 0.45, hr * 0.75, hr * 0.2), dark, scale=(1, 0.6, 1.1)))
        _part(fig, head, sphere(hr * 0.04, (sg * hr * 0.42, hr * 0.86, hr * 0.26), mat('#ffffff', emit=1.5, var=0, bump=0)))
        if species in ('rabbit',):
            _part(fig, head, capsule(hr * 0.16, hr * 1.6, (sg * hr * 0.3, -hr * 0.1, hr * 0.5), body, rot=(-10, sg * 8, 0)))
        elif species in ('bear', 'sheep', 'mouse'):
            _part(fig, head, sphere(hr * 0.28, (sg * hr * 0.65, -hr * 0.1, hr * 0.7), body))
        elif species in ('dog',) and sp.get('ears', 'floppy') == 'floppy':
            _part(fig, head, sphere(hr * 0.3, (sg * hr * 0.85, -hr * 0.05, hr * 0.05), body, scale=(0.4, 0.8, 1.4)))
        else:
            _part(fig, head, cone(hr * 0.3, hr * 0.7, (sg * hr * 0.55, -hr * 0.05, hr * 0.55), body, rot=(0, sg * 15, 0), verts=10))
    for side, sg in (('l', -1), ('r', 1)):
        for end, y in (('f', 0.0), ('b', -L * 0.22)):
            name = 'hip_%s%s' % (end, side)
            hp = _joint(fig, name, hips if end == 'b' else chest, (sg * H * 0.1, y if end == 'b' else 0.0, -H * 0.04))
            kn = _joint(fig, 'knee_%s%s' % (end, side), hp, (0, 0, -leg * 0.5))
            _part(fig, hp, capsule(H * 0.085, leg * 0.6, (0, 0, -leg * 0.55), body))
            _part(fig, kn, capsule(H * 0.06, leg * 0.48, (0, 0, -leg * 0.46), body))
            _part(fig, kn, sphere(H * 0.065, (0, H * 0.03, -leg * 0.47), belly, scale=(1, 1.3, 0.6)))
    tail = _joint(fig, 'tail', spine, (0, -L * 0.42, H * 0.05))
    tl = {'cat': 1.2, 'fox': 1.0, 'horse': 1.0, 'rabbit': 0.15, 'bear': 0.15, 'sheep': 0.2}.get(species, 0.7) * H
    _part(fig, tail, capsule(H * (0.09 if species == 'fox' else 0.045), tl, (0, 0, 0), body, rot=(-130, 0, 0)))
    if species == 'fox':
        _part(fig, tail, sphere(H * 0.07, (0, -tl * 0.75, -tl * 0.62), belly))
    if species == 'horse':
        _part(fig, neck, box((H * 0.04, H * 0.3, H * 0.12), (0, -H * 0.05, H * 0.1), mat(sp.get('colour2', '#2b1d14'), rough=0.8), rot=(-35, 0, 0)))


# --------------------------------------------------------------------------- figure animation

def _smooth(a, b, t):
    return a + (b - a) * _ease(t)


def _pose(fig, name, t, p):
    """Joint rotations in degrees (x, y, z) and a hip lift, for one action at t frames since it began."""
    fps = S['job']['fps']
    sec = t / fps
    r = {}
    lift = 0.0
    breath = math.sin(2 * math.pi * sec / 3.6)
    if fig.kind == 'creature':
        return _creature_pose(fig, name, sec, p)
    r['chest'] = (1.2 * breath, 0, 0)
    r['shoulder_l'], r['shoulder_r'] = (2, 7, 0), (2, -7, 0)
    r['elbow_l'], r['elbow_r'] = (10, 0, 0), (10, 0, 0)
    r['head'] = (0, 0, 3 * math.sin(2 * math.pi * sec / 7.0))
    if name in ('walk', 'run'):
        run = name == 'run'
        period = (0.62 if run else 1.05) * (fig.h / 1.7) ** 0.5
        ph = 2 * math.pi * sec / period
        sw = 34 if run else 24
        r['hip_l'] = (sw * math.sin(ph), 0, 0)
        r['hip_r'] = (-sw * math.sin(ph), 0, 0)
        r['knee_l'] = (-(8 + (70 if run else 38) * max(0.0, math.sin(ph + 1.9))), 0, 0)
        r['knee_r'] = (-(8 + (70 if run else 38) * max(0.0, math.sin(ph + 1.9 + math.pi))), 0, 0)
        r['ankle_l'] = (10 * math.sin(ph + 0.6), 0, 0)
        r['ankle_r'] = (10 * math.sin(ph + 0.6 + math.pi), 0, 0)
        arm = 30 if run else 18
        r['shoulder_l'] = (-arm * math.sin(ph), 6, 0)
        r['shoulder_r'] = (arm * math.sin(ph), -6, 0)
        el = 85 if run else 18
        r['elbow_l'] = (el + 8 * math.sin(ph), 0, 0)
        r['elbow_r'] = (el - 8 * math.sin(ph), 0, 0)
        r['spine'] = ((12 if run else 3), 0, 6 * math.sin(ph))
        r['chest'] = (0, 0, -5 * math.sin(ph))
        lift = fig.h * (0.03 if run else 0.012) * abs(math.cos(ph)) - (0.02 * fig.h if run else 0)
        r['head'] = (-3 if run else 0, 0, 0)
    elif name == 'wave':
        r['shoulder_r'] = (10, -150, 0)
        r['elbow_r'] = (0, -25 + 28 * math.sin(2 * math.pi * sec * 1.6), 0)
        r['head'] = (-4, 0, 6)
    elif name in ('point', 'reach'):
        rel = fig.root.matrix_world.inverted() @ p['at']
        sh = Vector((fig.h * P['shoulder_x'], 0, fig.h * P['shoulder_z']))
        d = (rel - sh)
        yaw = math.degrees(math.atan2(-d.x, d.y))
        elev = math.degrees(math.atan2(d.z, max(0.01, Vector((d.x, d.y)).length)))
        r['shoulder_r'] = (90 + elev, 0, max(-70, min(70, yaw)))
        r['elbow_r'] = (8 if name == 'point' else 20, 0, 0)
        r['head'] = (-elev * 0.4, 0, max(-60, min(60, yaw)) * 0.7)
        r['spine'] = (6 if name == 'reach' else 0, 0, max(-20, min(20, yaw * 0.25)))
    elif name == 'talk':
        g1 = math.sin(2 * math.pi * sec * 0.9)
        r['shoulder_r'] = (30 + 10 * g1, -12, 0)
        r['elbow_r'] = (70 + 15 * math.sin(2 * math.pi * sec * 1.7), 0, 0)
        r['shoulder_l'] = (18 + 8 * math.sin(2 * math.pi * sec * 0.6 + 1), 10, 0)
        r['elbow_l'] = (55, 0, 0)
        r['head'] = (4 * math.sin(2 * math.pi * sec * 1.3), 0, 6 * math.sin(2 * math.pi * sec * 0.5))
    elif name == 'sit':
        seat = p.get('seat', 0.45)
        r['hip_l'] = r['hip_r'] = (88, 0, 0)
        r['knee_l'] = r['knee_r'] = (-88, 0, 0)
        r['hip_l'], r['hip_r'] = (88, 0, 4), (88, 0, -4)
        r['shoulder_l'], r['shoulder_r'] = (35, 8, 0), (35, -8, 0)
        r['elbow_l'], r['elbow_r'] = (40, 0, 0), (40, 0, 0)
        lift = seat - fig.h * P['hip_z'] + fig.h * 0.04
    elif name == 'kneel':
        r['hip_l'], r['knee_l'], r['ankle_l'] = (90, 0, 0), (-90, 0, 0), (0, 0, 0)
        r['hip_r'], r['knee_r'], r['ankle_r'] = (0, 0, 0), (-95, 0, 0), (60, 0, 0)
        lift = -fig.h * P['shin'] * 1.0
        r['spine'] = (10, 0, 0)
    elif name == 'cheer':
        b_ = abs(math.sin(2 * math.pi * sec * 1.4))
        r['shoulder_l'], r['shoulder_r'] = (10, 155, 0), (10, -155, 0)
        r['elbow_l'], r['elbow_r'] = (0, 20 * b_, 0), (0, -20 * b_, 0)
        lift = fig.h * 0.05 * b_
        r['head'] = (-12, 0, 0)
    elif name == 'jump':
        dur = max(1, (p.get('_len') or fps))
        u = t / dur
        if u < 0.25:
            k2 = math.sin(u / 0.25 * math.pi / 2)
            r['hip_l'] = r['hip_r'] = (40 * k2, 0, 0)
            r['knee_l'] = r['knee_r'] = (-70 * k2, 0, 0)
            r['shoulder_l'], r['shoulder_r'] = (-30 * k2, 8, 0), (-30 * k2, -8, 0)
            lift = -fig.h * 0.1 * k2
        elif u < 0.8:
            v = (u - 0.25) / 0.55
            lift = fig.h * 0.32 * math.sin(v * math.pi)
            r['shoulder_l'], r['shoulder_r'] = (10, 140, 0), (10, -140, 0)
            r['hip_l'] = r['hip_r'] = (25, 0, 0)
            r['knee_l'] = r['knee_r'] = (-40, 0, 0)
        else:
            k2 = math.sin((1 - (u - 0.8) / 0.2) * math.pi / 2)
            r['hip_l'] = r['hip_r'] = (35 * k2, 0, 0)
            r['knee_l'] = r['knee_r'] = (-60 * k2, 0, 0)
            lift = -fig.h * 0.08 * k2
    elif name == 'dance':
        ph = 2 * math.pi * sec * 1.1
        r['spine'] = (0, 8 * math.sin(ph), 10 * math.sin(ph / 2))
        r['shoulder_l'] = (40 + 40 * math.sin(ph), 30, 0)
        r['shoulder_r'] = (40 - 40 * math.sin(ph), -30, 0)
        r['elbow_l'] = r['elbow_r'] = (70, 0, 0)
        r['hip_l'] = (15 * max(0, math.sin(ph)), 0, 0)
        r['hip_r'] = (15 * max(0, -math.sin(ph)), 0, 0)
        r['knee_l'] = (-30 * max(0, math.sin(ph)), 0, 0)
        r['knee_r'] = (-30 * max(0, -math.sin(ph)), 0, 0)
        lift = fig.h * 0.015 * abs(math.sin(ph))
        r['head'] = (6 * math.sin(ph * 2), 0, 10 * math.sin(ph / 2))
    elif name == 'look_around':
        r['head'] = (-5, 0, 55 * math.sin(2 * math.pi * sec / 4.0))
        r['spine'] = (0, 0, 12 * math.sin(2 * math.pi * sec / 4.0 - 0.4))
    elif name == 'nod':
        r['head'] = (10 + 10 * math.sin(2 * math.pi * sec * 1.5), 0, 0)
    elif name == 'think':
        r['shoulder_r'], r['elbow_r'] = (55, -15, 25), (135, 0, 0)
        r['shoulder_l'], r['elbow_l'] = (25, 20, -30), (95, 0, 0)
        r['head'] = (8, 10, 8)
    elif name == 'clap':
        c = abs(math.sin(2 * math.pi * sec * 2.2))
        r['shoulder_l'], r['shoulder_r'] = (55, 0, -25 + 12 * c), (55, 0, 25 - 12 * c)
        r['elbow_l'], r['elbow_r'] = (55, 0, 0), (55, 0, 0)
    return r, lift


def _creature_pose(fig, name, sec, p):
    r = {}
    lift = 0.0
    wag = 25 * math.sin(2 * math.pi * sec * (3.0 if name in ('idle', 'cheer', 'jump') else 1.5))
    r['tail'] = (5 * math.sin(2 * math.pi * sec * 0.7), 0, wag)
    r['spine'] = (1.5 * math.sin(2 * math.pi * sec / 2.5), 0, 0)
    r['head'] = (0, 0, 8 * math.sin(2 * math.pi * sec / 5.0))
    if name in ('walk', 'run'):
        period = (0.45 if name == 'run' else 0.8) * (fig.h / 0.6) ** 0.4
        ph = 2 * math.pi * sec / period
        sw = 35 if name == 'run' else 22
        off = {'fl': 0, 'br': 0, 'fr': math.pi, 'bl': math.pi} if name == 'walk' else {'fl': 0, 'fr': 0.4, 'bl': math.pi, 'br': math.pi + 0.4}
        for k_, o_ in off.items():
            r['hip_' + k_] = (sw * math.sin(ph + o_), 0, 0)
            r['knee_' + k_] = ((-1 if k_[0] == 'f' else 1) * 30 * max(0.0, math.sin(ph + o_ + 1.6)), 0, 0)
        lift = fig.h * 0.03 * abs(math.cos(ph))
        r['head'] = (4 * math.sin(ph * 2), 0, 0)
        r['spine'] = ((6 * math.sin(ph) if name == 'run' else 0), 0, 0)
    elif name == 'sit':
        r['spine'] = (-28, 0, 0)
        r['hip_bl'] = r['hip_br'] = (70, 0, 0)
        r['knee_bl'] = r['knee_br'] = (-100, 0, 0)
        r['hip_fl'] = r['hip_fr'] = (-28, 0, 0)
        lift = -fig.h * 0.18
    elif name == 'jump':
        u = (sec * S['job']['fps']) / max(1, p.get('_len') or S['job']['fps'])
        lift = fig.h * 0.6 * max(0.0, math.sin(u * math.pi))
        for k_ in ('fl', 'fr'):
            r['hip_' + k_] = (-40 * math.sin(u * math.pi), 0, 0)
        for k_ in ('bl', 'br'):
            r['hip_' + k_] = (40 * math.sin(u * math.pi), 0, 0)
    elif name in ('look_around', 'talk', 'nod'):
        r['head'] = (8 * math.sin(2 * math.pi * sec * 1.2), 0, 40 * math.sin(2 * math.pi * sec / 3.5))
    return r, lift


def _root_at(fig, f):
    """Where the figure stands and which way it faces at frame f, from its walks, runs and turns."""
    pos, heading = fig.start.copy(), fig.heading
    for s, e, pts, gait in sorted(fig.moves, key=lambda m: m[0]):
        if f < s:
            break
        full = [pos.copy()] + [Vector((p.x, p.y, pos.z)) for p in pts]
        u = max(0.0, min(1.0, (f - s) / max(1, e - s)))
        # Steady pace in the middle, a short ease into and out of the stride (a trapezoid speed profile).
        r = min(0.2, 10 / max(1, e - s))
        if u < r:
            v = u * u / (2 * r)
        elif u < 1 - r:
            v = r / 2 + (u - r)
        else:
            v = (1 - r) - (1 - u) ** 2 / (2 * r)
        v = max(0.0, min(1.0, v / (1 - r)))
        p, h, _ = _along(full, v)
        pos = p
        if (full[-1] - full[0]).length > 0.05:
            heading = h
        if f <= e:
            break
    for s, e, h in sorted(fig.turns, key=lambda m: m[0]):
        if f >= s:
            u = _ease((f - s) / max(1, e - s))
            d = (h - heading + 180) % 360 - 180
            heading = heading + d * u
    return pos, heading


def _bake_figures():
    frames = S['job']['frames']
    blend = 7
    for fig in S['figures']:
        acts = sorted(fig.acts, key=lambda a: a[0])
        joints = fig.joints
        rest = {n: tuple(j.rotation_euler) for n, j in joints.items()}
        hips0 = joints['hips'].location.z
        blink_rnd = random.Random(zlib.crc32(str(fig.id).encode()) & 0xffff)  # the same blinks in every render
        blinks = set()
        f_ = blink_rnd.randint(20, 60)
        while f_ < frames:
            blinks.update((f_, f_ + 1, f_ + 2))
            f_ += blink_rnd.randint(70, 130)
        for f in range(frames):
            cur = [a for a in acts if a[0] <= f <= a[1]]
            act = cur[-1] if cur else ('-', '-', 'idle', {})
            if act[2] == 'jump':
                act[3]['_len'] = act[1] - act[0] + 1
            pose, lift = _pose(fig, act[2], f - (act[0] if cur else 0), act[3])
            # Ease from the action before for a few frames, so actions never snap.
            if cur and f - act[0] < blend:
                prev = [a for a in acts if a[0] <= act[0] - 1 <= a[1]]
                pa = prev[-1] if prev else ('-', '-', 'idle', {})
                pp, pl = _pose(fig, pa[2], f - (pa[0] if prev else 0), pa[3])
                u = _ease((f - act[0] + 1) / blend)
                keys = set(pose) | set(pp)
                pose = {k2: tuple(_smooth(a, b, u) for a, b in zip(pp.get(k2, (0, 0, 0)), pose.get(k2, (0, 0, 0)))) for k2 in keys}
                lift = _smooth(pl, lift, u)
            pos, heading = _root_at(fig, f)
            fig.root.location = pos
            fig.root.rotation_euler = (0, 0, -math.radians(heading))
            fig.root.keyframe_insert('location', frame=f)
            fig.root.keyframe_insert('rotation_euler', frame=f)
            bpy.context.view_layer.update()
            for s, e, target in fig.looks:
                if s <= f <= e:
                    rel = fig.root.matrix_world.inverted() @ target
                    hz = fig.h * P['head_z']
                    yaw = math.degrees(math.atan2(-rel.x, rel.y))
                    pitch = math.degrees(math.atan2(rel.z - hz, max(0.05, Vector((rel.x, rel.y)).length)))
                    u = min(_ease((f - s) / blend), _ease((e - f) / blend + 0.001))
                    base = pose.get('head', (0, 0, 0))
                    pose['head'] = (_smooth(base[0], -pitch * 0.8, u), base[1], _smooth(base[2], max(-75, min(75, yaw)), u))
                    sp_ = pose.get('spine', (0, 0, 0))
                    pose['spine'] = (sp_[0], sp_[1], _smooth(sp_[2], max(-25, min(25, yaw * 0.3)), u))
            for n, j in joints.items():
                if n == 'root':
                    continue
                rot = pose.get(n, (0, 0, 0))
                b = rest[n]
                j.rotation_euler = (b[0] + math.radians(rot[0]), b[1] + math.radians(rot[1]), b[2] + math.radians(rot[2]))
                j.keyframe_insert('rotation_euler', frame=f)
            joints['hips'].location.z = hips0 + lift
            joints['hips'].keyframe_insert('location', index=2, frame=f)
            for e_ in getattr(fig, 'eyes', []):
                if 'sz' not in e_:
                    e_['sz'] = e_.scale.z
                e_.scale.z = e_['sz'] * (0.12 if f in blinks else 1.0)
                e_.keyframe_insert('scale', index=2, frame=f)
        for o in fig.coll.objects:
            if o.animation_data:
                _linear(o.animation_data)


# --------------------------------------------------------------------------- camera

LENS = {'aerial': 24, 'wide': 28, 'medium': 40, 'close': 70, 'detail': 100}
FILL = {'aerial': None, 'wide': None, 'medium': 1.3, 'close': 0.55, 'detail': 0.25}  # frame height in metres


MOVES = ('push_in', 'pull_out', 'pan_left', 'pan_right', 'tilt_up', 'tilt_down', 'drift', 'static',
         'orbit', 'orbit_left', 'dolly_left', 'dolly_right', 'crane_up', 'crane_down', 'handheld')


def _fit(obj):
    """Where a prop's middle is, how tall it is and how wide (horizontal diagonal), from its meshes and everything
    parented to it, so a camera frames the whole thing instead of its base. Returns (middle - origin, height, diag)."""
    bpy.context.view_layer.update()
    pts, stack = [], [obj]
    while stack:
        o = stack.pop()
        if o.type == 'MESH' and not o.hide_render:
            pts += [o.matrix_world @ Vector(c) for c in o.bound_box]
        stack += list(o.children)
    origin = obj.matrix_world.translation.copy()
    if not pts:
        return Vector((0, 0, 0.85)), 1.7, 1.0
    lo = Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
    hi = Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
    mid = (lo + hi) / 2
    return mid - origin, max(0.05, hi.z - lo.z), max(0.05, math.hypot(hi.x - lo.x, hi.y - lo.y))


def camera(target=None, size=None, move=None, angle=None, height=None, distance=None, lens=None, follow=None,
           start=0, end=None, amount=1.0, fstop=None, focus_to=None):
    """The shot's camera. target: a figure, an object or (x, y, z). size and move default to the shot's own
    (aerial, wide, medium, close, detail; push_in, pull_out, pan_left, pan_right, tilt_up, tilt_down, drift, static).
    angle: compass direction from the target to the camera (default: in front of the first figure, a little to its
    side). follow keeps a moving target framed (on by default for a figure that walks or runs). distance and height override the automatic framing.
    Extra moves: orbit / orbit_left (a 90 degree sweep around the target at one distance), dolly_left / dolly_right (the
    camera slides sideways while keeping the target), crane_up / crane_down (it rises or sinks), handheld (a live
    camera). amount scales a move (orbit: 1.0 = 90 degrees). fstop sets depth of field (1.4 shallow .. 16 deep);
    focus_to (an object or point) pulls focus from the target to it over the shot (a rack focus)."""
    shot = S['job'].get('shot') or {}
    size = str(size or shot.get('size') or 'medium').lower()
    move = str(move or shot.get('move') or 'drift').lower()
    if size not in LENS:
        raise KitError('k.camera size must be one of %s.' % ', '.join(LENS))
    if move not in MOVES:
        raise KitError('k.camera move must be one of %s.' % ', '.join(MOVES))
    if move != 'static' and not float(amount) > 0:
        raise KitError('k.camera amount must be above 0 for a moving camera.')
    frames = S['job']['frames']
    end = frames - 1 if end is None else int(end)
    figs = S['figures']
    if target is None:
        target = figs[0] if figs else (0, 0, 1.0)
    part = 'head' if size in ('close', 'detail') else 'chest'
    if follow is None:
        follow = isinstance(target, Figure) and bool(target.moves)

    fit_off, fit_h, fit_diag = Vector((0, 0, 0)), None, None
    if isinstance(target, bpy.types.Object):
        fit_off, fit_h, fit_diag = _fit(target)

    def aim_at(f):
        if isinstance(target, Figure):
            pos, _h = _root_at(target, f if follow else start)
            return Vector((pos.x, pos.y, pos.z + target.aim(part)))
        if isinstance(target, bpy.types.Object):
            return (target.matrix_world.translation.copy() if not follow else _obj_pos(target, f)) + fit_off
        return Vector(_v3(target, 'target'))

    if angle is None:
        if isinstance(target, Figure):
            angle = _root_at(target, start)[1] + 28
        else:
            angle = 200
    lens = float(lens or LENS[size])
    aspect = S['job']['width'] / S['job']['height']
    half_v = math.atan(18.0 / lens / max(1.0, aspect)) if aspect >= 1 else math.atan(18.0 / lens)
    subject_h = target.h if isinstance(target, Figure) else 1.7
    if distance is None and fit_h is not None and size != 'aerial':
        # A prop: frame the whole of it (its height or width, whichever needs more), never an assumed 1.7 m person.
        # The frame is aspect times as wide as it is tall, so a tall portrait frame is limited by the prop's width.
        ext = max(fit_h, fit_diag / aspect)
        frame_h = ext * {'wide': 3.0, 'medium': 1.5, 'close': 1.15, 'detail': 0.6}[size]
        distance = max(frame_h / (2 * math.tan(half_v)), 0.5 * fit_diag * 1.25 + 0.3)
    if distance is None:
        fill = FILL[size]
        if size == 'wide':
            distance = max(6.0, subject_h * 4.2 / (2 * math.tan(half_v)))
        elif size == 'aerial':
            distance = 38.0
        elif isinstance(target, Figure) and target.kind == 'creature':
            distance = {'medium': 2.6, 'close': 1.4, 'detail': 0.7}[size] * subject_h / (2 * math.tan(half_v))
        else:
            distance = fill * (subject_h / 1.7) / (2 * math.tan(half_v))
    distance = float(distance)
    base_aim = aim_at(start)
    if height is None:
        height = base_aim.z + (distance * 0.75 if size == 'aerial' else (0.25 if size == 'wide' else 0.04))
    cam_d = bpy.data.cameras.new('Camera')
    cam = bpy.data.objects.new('Camera', cam_d)
    bpy.context.scene.collection.objects.link(cam)
    bpy.context.scene.camera = cam
    cam_d.lens = lens
    cam_d.sensor_width = 36.0
    cam_d.clip_start = 0.05
    cam_d.clip_end = 6000
    if size in ('close', 'detail', 'medium'):
        cam_d.dof.use_dof = True
        cam_d.dof.aperture_fstop = {'close': 2.2, 'detail': 2.8, 'medium': 4.0}[size]
    if fstop is not None:
        if not 0.7 <= float(fstop) <= 32:
            raise KitError('k.camera fstop must be between 0.7 and 32.')
        cam_d.dof.use_dof = True
        cam_d.dof.aperture_fstop = float(fstop)
    S['camera'] = dict(obj=cam, aim_at=aim_at, angle=float(angle), distance=distance, height=float(height),
                       move=move, start=int(start), end=end, size=size, amount=float(amount), follow=bool(follow),
                       target=target, focus_to=focus_to)
    return cam


def _obj_pos(o, f):
    scn = bpy.context.scene
    keep = scn.frame_current
    scn.frame_set(f)
    p = o.matrix_world.translation.copy()
    scn.frame_set(keep)
    return p


def _bake_camera():
    c = S['camera']
    cam = c['obj']
    frames = S['job']['frames']
    fps = S['job']['fps']
    mv, amt = c['move'], c['amount']
    seed = Vector((3.1, 7.7, 1.3))
    base_aim = c['aim_at'](c['start'])
    for f in range(frames):
        u = _ease((f - c['start']) / max(1, c['end'] - c['start']))
        aim = c['aim_at'](f) if c['follow'] else base_aim.copy()
        dist, ang, hgt = c['distance'], c['angle'], c['height']
        aim_off = Vector((0, 0, 0))
        if mv == 'push_in':
            dist *= 1.0 - 0.24 * amt * u
        elif mv == 'pull_out':
            dist *= 1.0 - 0.24 * amt * (1 - u)
        elif mv in ('pan_left', 'pan_right'):
            sgn = 1 if mv == 'pan_right' else -1
            ang += sgn * (-14 + 28 * u) * amt
        elif mv in ('tilt_up', 'tilt_down'):
            span = dist * 0.18 * amt
            k2 = (-1 + 2 * u) if mv == 'tilt_up' else (1 - 2 * u)
            aim_off.z = k2 * span
            hgt += k2 * span * 0.5
        elif mv == 'drift':
            ang += (-5 + 10 * u) * amt
            dist *= 1.0 - 0.05 * u
        elif mv in ('orbit', 'orbit_left'):
            ang += (-1 if mv == 'orbit_left' else 1) * 90.0 * amt * u
        elif mv in ('crane_up', 'crane_down'):
            # Starts at the framing height and rises (or ends there and sinks): never dips below where it was framed.
            hgt += dist * 0.55 * amt * (u if mv == 'crane_up' else (1 - u))
        a = math.radians(ang)
        pos = Vector((aim.x + math.sin(a) * dist, aim.y + math.cos(a) * dist, hgt + (aim.z - base_aim.z if c['follow'] else 0)))
        if mv in ('dolly_left', 'dolly_right'):
            # Slide along the line across the view: the target stays framed, the background moves behind it.
            side = Vector((math.cos(a), -math.sin(a), 0.0))
            pos += side * ((1 if mv == 'dolly_right' else -1) * (u - 0.5) * dist * 0.9 * amt)
        if c['size'] == 'aerial':
            pos.z = aim.z + dist * 0.75
        look = aim + aim_off
        cam.location = pos
        q = (look - pos).to_track_quat('-Z', 'Y')
        e = q.to_euler()
        # A held camera breathes a little; a locked-off one barely moves.
        shake = 0.0 if mv == 'static' else 0.12 * (1.6 if mv == 'drift' else 1.0)
        if mv == 'static':
            shake = 0.04
        if mv == 'handheld':
            shake = 0.7
        t = f / fps
        e.x += math.radians(shake * noise.noise(seed + Vector((t * 0.6, 0, 0))))
        e.z += math.radians(shake * noise.noise(seed + Vector((0, t * 0.5, 2))))
        cam.rotation_euler = e
        cam.keyframe_insert('location', frame=f)
        cam.keyframe_insert('rotation_euler', frame=f)
        focus_pt = look
        if c.get('focus_to') is not None:
            ft = c['focus_to']
            far = ft.matrix_world.translation.copy() if isinstance(ft, bpy.types.Object) else Vector(_v3(ft, 'focus_to'))
            focus_pt = look.lerp(far, _ease(u, 'smooth'))
        cam.data.dof.focus_distance = max(0.05, (focus_pt - pos).length)
        cam.data.dof.keyframe_insert('focus_distance', frame=f)
    _linear(cam.animation_data)
    _linear(cam.data.animation_data)


# --------------------------------------------------------------------------- finishing

def _finish():
    """Bakes every action, makes sure there is a world and a camera, and returns a few facts for the checks."""
    if S.get('world') is None:
        world('day')
    _bake_motions()
    _bake_figures()
    if S['camera'] is None:
        warn('The scene had no k.camera() call, so a default camera was used.')
        camera()
    _bake_camera()
    meshes = [o for o in bpy.context.scene.objects if o.type == 'MESH' and not o.hide_render]
    return {'objects': len(meshes), 'figures': len(S['figures']), 'warnings': S['warn']}


def _haze(amount):
    """Air in the distance, as a fog volume around the set. A *world* volume turns every frame black in headless EEVEE
    (measured on Blender 4.2 and 5.3 with Metal), a volume object does not."""
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    me = bpy.data.meshes.new('Haze')
    bm.to_mesh(me)
    bm.free()
    o = bpy.data.objects.new('Haze', me)
    bpy.context.scene.collection.objects.link(o)
    o.scale = (1600.0, 1600.0, 500.0)
    o.location = (0, 0, 240.0)
    o.visible_shadow = False
    m = bpy.data.materials.new('Haze')
    m.use_nodes = True
    nt = m.node_tree
    for n in list(nt.nodes):
        nt.nodes.remove(n)
    out = nt.nodes.new('ShaderNodeOutputMaterial')
    vol = nt.nodes.new('ShaderNodeVolumePrincipled')
    vol.inputs['Density'].default_value = 0.0025 * float(amount)
    vol.inputs['Color'].default_value = (0.75, 0.82, 0.92, 1)
    nt.links.new(vol.outputs['Volume'], out.inputs['Volume'])
    me.materials.append(m)


def _render_settings(mode):
    scn = bpy.context.scene
    job = S['job']
    # The shot's length and rate are the studio's, whatever the script set: the video must match the narration.
    scn.render.fps, scn.render.fps_base = int(job['fps']), 1.0
    scn.frame_start, scn.frame_end = 0, int(job['frames']) - 1
    scn.render.engine = 'BLENDER_EEVEE_NEXT' if 'BLENDER_EEVEE_NEXT' in [e.identifier for e in bpy.types.RenderSettings.bl_rna.properties['engine'].enum_items] else 'BLENDER_EEVEE'
    scale = float(job.get('preview_scale', 0.34)) if mode == 'preview' else 1.0
    scn.render.resolution_x = int(job['width'] * scale) // 2 * 2
    scn.render.resolution_y = int(job['height'] * scale) // 2 * 2
    scn.render.resolution_percentage = 100
    if job.get('engine') == 'cycles':
        _render_cycles(mode, scale)  # photoreal path (product.py): Cycles, denoised, on the GPU when there is one
        return
    ee = scn.eevee
    ee.taa_render_samples = 12 if mode == 'preview' else int(job.get('samples', 40))
    for attr, val in (('use_gtao', True), ('gtao_distance', 0.6), ('use_shadows', True), ('shadow_ray_count', 2),
                      ('shadow_step_count', 8), ('use_raytracing', False), ('use_volumetric_shadows', False)):
        try:
            setattr(ee, attr, val)
        except (AttributeError, TypeError):
            pass
    scn.render.use_motion_blur = mode != 'preview'
    scn.render.motion_blur_shutter = 0.45
    scn.view_settings.view_transform = 'AgX'
    for look in ('AgX - Medium High Contrast', 'Medium High Contrast'):
        try:
            scn.view_settings.look = look
            break
        except TypeError:
            continue
    scn.view_settings.exposure = S.get('exposure', 0.0)
    scn.render.film_transparent = False
    scn.render.image_settings.file_format = 'PNG'
    scn.render.image_settings.color_mode = 'RGB'
    scn.render.image_settings.color_depth = '8'
    haze = S.get('haze', 0.0)
    if haze > 0 and scn.world:
        _haze(haze)
        try:
            ee.volumetric_end = 400
            ee.volumetric_tile_size = '8'
        except (AttributeError, TypeError):
            pass


def _env():
    """The names a scene script sees."""
    public = {n: v for n, v in globals().items() if not n.startswith('_') and callable(v) and n not in ('KitError', 'Figure')}
    ns = type('Kit', (), {})()
    for n, v in public.items():
        setattr(ns, n, v)
    ns.ACTIONS = ACTIONS
    return ns


# The photoreal product pieces live in product.py and are installed over these names when the kit loads (see
# _load_product); these definitions exist so the kit lists every name the guide teaches, and fail loudly if the
# product pack could not be loaded.
def _no_product(*_a, **_k):
    raise KitError('The product pieces (product.py) are not loaded.')

def can(*args, **kwargs):
    return _no_product()


def droplets(*args, **kwargs):
    return _no_product()


def floor_drops(*args, **kwargs):
    return _no_product()


def ice(*args, **kwargs):
    return _no_product()


def lime(*args, **kwargs):
    return _no_product()


def spray(*args, **kwargs):
    return _no_product()


def softbox(*args, **kwargs):
    return _no_product()


def product_world(*args, **kwargs):
    return _no_product()


def studio_floor(*args, **kwargs):
    return _no_product()


def glow_card(*args, **kwargs):
    return _no_product()


def bolt(*args, **kwargs):
    return _no_product()


def flash(*args, **kwargs):
    return _no_product()


def studio(*args, **kwargs):
    return _no_product()


def _load_product():
    """The photoreal product pieces (can, condensation, ice, lime, softboxes, glossy floor, Cycles path)."""
    import product
    product.install(sys.modules[__name__])


_load_product()
