"""Photoreal product pieces for the Kinomend scene kit (Blender 4.2+, Cycles).

Installed into kit.py with `product.install(kit)`, so a scene script uses them as `k.can(...)`, `k.droplets(...)`, ...
They build real geometry to real dimensions (a 473 mL aluminium can is 66.2 mm across and 157.5 mm tall, with a
domed base, a necked shoulder, a curled flange and a recessed lid with a stay-tab), physically based materials (bare
aluminium with brushed micro-scratches, printed lacquer over foil ink with condensation fog), condensation as real
refractive droplets, glass-clear ice, a lime wheel with translucent flesh, rectangular softboxes and a glossy studio
floor. Nothing here is reachable from a scene's own code except through the names `k.*` exposes.

Textures come from assets/manifest.json (a name resolves to a file inside assets/, nothing else), so a scene can use
a label by name but can never name a path.
"""
import json
import math
import os
import random

import bmesh
import bpy
from mathutils import Euler, Vector

HERE = os.path.dirname(os.path.abspath(__file__))
ASSETS = os.path.join(HERE, 'assets')

# 473 mL "tall" can, metres: (radius, z) from the middle of the base, up the outside, over the rim, down the lid.
CAN_H = 0.1575
CAN_R = 0.0331
PRINT_Z0, PRINT_Z1 = 0.0125, 0.1405
PROFILE = [
    (0.0000, 0.0102), (0.0090, 0.0096), (0.0160, 0.0082), (0.0205, 0.0052), (0.0228, 0.0016), (0.0240, 0.0002),
    (0.0252, 0.0008), (0.0270, 0.0030), (0.0295, 0.0066), (0.0316, 0.0098), (0.0327, 0.0125), (0.0331, 0.0160),
    (0.0331, 0.0600), (0.0331, 0.1075), (0.0331, 0.1140),
    (0.0328, 0.1190), (0.0318, 0.1250), (0.0304, 0.1310), (0.0288, 0.1365), (0.0274, 0.1410), (0.0266, 0.1440),
    (0.0263, 0.1465), (0.0266, 0.1495), (0.0272, 0.1520), (0.0276, 0.1545), (0.0277, 0.1562), (0.0273, 0.1573),
    (0.0266, 0.1576), (0.0258, 0.1571), (0.0254, 0.1560), (0.0249, 0.1540), (0.0242, 0.1518), (0.0235, 0.1500),
    (0.0229, 0.1488), (0.0222, 0.1483), (0.0200, 0.1484), (0.0120, 0.1488), (0.0000, 0.1493),
]


def _catmull(pts, per=5):
    out = []
    n = len(pts)
    for i in range(n - 1):
        p0, p1, p2, p3 = pts[max(0, i - 1)], pts[i], pts[i + 1], pts[min(n - 1, i + 2)]
        seg = math.hypot(p2[0] - p1[0], p2[1] - p1[1])
        steps = max(1, int(per if seg < 0.01 else per * 3))
        for s in range(steps):
            t = s / steps
            t2, t3 = t * t, t * t * t
            out.append(tuple(0.5 * ((2 * p1[j]) + (-p0[j] + p2[j]) * t + (2 * p0[j] - 5 * p1[j] + 4 * p2[j] - p3[j]) * t2 + (-p0[j] + 3 * p1[j] - 3 * p2[j] + p3[j]) * t3) for j in (0, 1)))
    out.append(pts[-1])
    return out


def install(kit):
    S, KitError, colour, sock = kit.S, kit.KitError, kit.colour, kit._sock

    # ----------------------------------------------------------------------------------------------- assets
    def _asset(kind, name):
        try:
            with open(os.path.join(ASSETS, 'manifest.json'), encoding='utf-8') as fh:
                manifest = json.load(fh)
        except OSError as e:
            raise KitError('The asset manifest is missing (%s).' % e.strerror)
        entry = (manifest.get(kind) or {}).get(str(name))
        if not entry:
            raise KitError('No %s named %r. Available: %s.' % (kind, name, ', '.join(sorted(manifest.get(kind) or {})) or 'none'))
        out = {}
        for key in ('file', 'foil'):
            if key in entry:
                p = os.path.realpath(os.path.join(ASSETS, entry[key]))
                if not p.startswith(os.path.realpath(ASSETS) + os.sep) or not os.path.isfile(p):
                    raise KitError('Asset %r is not available.' % name)
                out[key] = p
        return out

    def _image(path, srgb=True):
        img = bpy.data.images.load(path, check_existing=True)
        img.colorspace_settings.name = 'sRGB' if srgb else 'Non-Color'
        return img

    def _set(b, **kv):
        for key, v in kv.items():
            try:
                sock(b.inputs, key.replace('_', ' ')).default_value = v
            except (KeyError, TypeError):
                pass

    def _new_mat(name):
        m = bpy.data.materials.new(name)
        m.use_nodes = True
        m.node_tree.nodes.clear()
        out = m.node_tree.nodes.new('ShaderNodeOutputMaterial')
        b = m.node_tree.nodes.new('ShaderNodeBsdfPrincipled')
        m.node_tree.links.new(b.outputs['BSDF'], out.inputs['Surface'])
        return m, m.node_tree, b

    def _noise(nt, scale, detail=4.0, coord='Object', stretch=None):
        tc = nt.nodes.new('ShaderNodeTexCoord')
        nz = nt.nodes.new('ShaderNodeTexNoise')
        nz.inputs['Scale'].default_value = scale
        nz.inputs['Detail'].default_value = detail
        src = tc.outputs[coord]
        if stretch:
            mp = nt.nodes.new('ShaderNodeMapping')
            mp.inputs['Scale'].default_value = stretch
            nt.links.new(src, mp.inputs['Vector'])
            src = mp.outputs['Vector']
        nt.links.new(src, nz.inputs['Vector'])
        return nz.outputs['Fac']

    def _range(nt, fac, lo, hi, a=0.0, b=1.0):
        mr = nt.nodes.new('ShaderNodeMapRange')
        sock(mr.inputs, 'From Min').default_value = a
        sock(mr.inputs, 'From Max').default_value = b
        sock(mr.inputs, 'To Min').default_value = lo
        sock(mr.inputs, 'To Max').default_value = hi
        nt.links.new(fac, sock(mr.inputs, 'Value'))
        return sock(mr.outputs, 'Result')

    # ----------------------------------------------------------------------------------------------- materials
    def aluminium(brushed=0.35, tone='#d4d8dc'):
        """Bare can metal: metallic 1, roughness 0.17-0.3 varying with a fine scratch noise, concentric brushing."""
        key = ('alu', round(brushed, 2), tone)
        if key in S['mats']:
            return S['mats'][key]
        m, nt, b = _new_mat('Aluminium')
        _set(b, Base_Color=colour(tone, 0.2, 0.95), Metallic=1.0, Anisotropic=brushed, Specular_IOR_Level=0.5)
        r = _range(nt, _noise(nt, 90.0, 5.0, stretch=(1.0, 1.0, 14.0)), 0.16, 0.34, 0.3, 0.7)
        nt.links.new(r, sock(b.inputs, 'Roughness'))
        bp = nt.nodes.new('ShaderNodeBump')
        bp.inputs['Strength'].default_value = 0.12
        bp.inputs['Distance'].default_value = 0.0003
        nt.links.new(_noise(nt, 180.0, 3.0, stretch=(1.0, 1.0, 30.0)), bp.inputs['Height'])
        nt.links.new(bp.outputs['Normal'], sock(b.inputs, 'Normal'))
        S['mats'][key] = m
        return m

    def printed(label, fog=0.5):
        """Printed lacquer over foil ink: the label's colour, metallic where its foil mask says so, a clear coat, and
        condensation fog (rougher, paler patches) that a cold can carries."""
        asset = _asset('labels', label)
        key = ('print', label, round(fog, 2))
        if key in S['mats']:
            return S['mats'][key]
        m, nt, b = _new_mat('Print-' + label)
        tc = nt.nodes.new('ShaderNodeTexCoord')
        col = nt.nodes.new('ShaderNodeTexImage')
        col.image = _image(asset['file'])
        col.extension = 'REPEAT'
        col.interpolation = 'Cubic'
        nt.links.new(tc.outputs['UV'], col.inputs['Vector'])
        foil = nt.nodes.new('ShaderNodeTexImage')
        foil.image = _image(asset['foil'], srgb=False)
        foil.extension = 'REPEAT'
        nt.links.new(tc.outputs['UV'], foil.inputs['Vector'])
        # fog: low-frequency patches plus fine grain, strongest near the bottom where the can sweats more
        patches = _range(nt, _noise(nt, 7.0, 3.0, coord='Generated'), 0.0, 1.0, 0.38, 0.72)
        mask = nt.nodes.new('ShaderNodeMath')
        mask.operation = 'MULTIPLY'
        mask.inputs[1].default_value = float(fog)
        nt.links.new(patches, mask.inputs[0])
        # base colour: label lifted toward a pale blue-white where fogged
        mixc = nt.nodes.new('ShaderNodeMix')
        mixc.data_type = 'RGBA'
        nt.links.new(mask.outputs[0], sock(mixc.inputs, 'Factor_Float'))
        nt.links.new(col.outputs['Color'], sock(mixc.inputs, 'A_Color'))
        sock(mixc.inputs, 'B_Color').default_value = (0.30, 0.34, 0.36, 1.0)
        nt.links.new(sock(mixc.outputs, 'Result_Color'), sock(b.inputs, 'Base Color'))
        # metallic: foil ink is metal, lacquer ink mostly dielectric with a metallic undertone
        met = nt.nodes.new('ShaderNodeMath')
        met.operation = 'MULTIPLY_ADD'
        met.inputs[1].default_value = 0.7
        met.inputs[2].default_value = 0.05
        nt.links.new(foil.outputs['Color'], met.inputs[0])
        nt.links.new(met.outputs[0], sock(b.inputs, 'Metallic'))
        # roughness: glossy print, rougher under fog, with fine variation
        rough = nt.nodes.new('ShaderNodeMath')
        rough.operation = 'ADD'
        rough.inputs[1].default_value = 0.26
        nt.links.new(_range(nt, _noise(nt, 140.0, 4.0), 0.0, 0.08), rough.inputs[0])
        r2 = nt.nodes.new('ShaderNodeMath')
        r2.operation = 'MULTIPLY_ADD'
        r2.inputs[1].default_value = 0.4
        nt.links.new(mask.outputs[0], r2.inputs[0])
        nt.links.new(rough.outputs[0], r2.inputs[2])
        nt.links.new(r2.outputs[0], sock(b.inputs, 'Roughness'))
        _set(b, Coat_Weight=0.3, Coat_Roughness=0.06, Specular_IOR_Level=0.4)
        bp = nt.nodes.new('ShaderNodeBump')
        bp.inputs['Strength'].default_value = 0.05
        bp.inputs['Distance'].default_value = 0.0002
        nt.links.new(_noise(nt, 320.0, 2.0), bp.inputs['Height'])
        nt.links.new(bp.outputs['Normal'], sock(b.inputs, 'Normal'))
        S['mats'][key] = m
        return m

    def water_drop_mat():
        key = ('drop',)
        if key in S['mats']:
            return S['mats'][key]
        m, nt, b = _new_mat('WaterDrop')
        _set(b, Base_Color=(1, 1, 1, 1), Roughness=0.0, IOR=1.333, Transmission_Weight=1.0, Specular_IOR_Level=0.8,
              Emission_Color=(0.85, 1.0, 0.9, 1.0), Emission_Strength=0.18)
        S['mats'][key] = m
        return m

    def liquid_mat(c='#9be82a', density=0.6):
        """A drink: clear liquid tinted by its colour, with real refraction."""
        key = ('liquid', str(c))
        if key in S['mats']:
            return S['mats'][key]
        m, nt, b = _new_mat('Liquid')
        _set(b, Base_Color=colour(c, 0.02, 1.0), Roughness=0.0, IOR=1.34, Transmission_Weight=0.85, Specular_IOR_Level=0.8,
              Emission_Color=colour(c, 0.02, 1.0), Emission_Strength=0.35)
        S['mats'][key] = m
        return m

    def ice_mat():
        key = ('ice',)
        if key in S['mats']:
            return S['mats'][key]
        m, nt, b = _new_mat('Ice')
        _set(b, Base_Color=(0.92, 0.97, 1.0, 1), IOR=1.31, Transmission_Weight=1.0, Specular_IOR_Level=0.5)
        nt.links.new(_range(nt, _noise(nt, 6.0, 5.0), 0.03, 0.22, 0.35, 0.65), sock(b.inputs, 'Roughness'))
        bp = nt.nodes.new('ShaderNodeBump')
        bp.inputs['Strength'].default_value = 0.35
        bp.inputs['Distance'].default_value = 0.0015
        nt.links.new(_noise(nt, 14.0, 6.0), bp.inputs['Height'])
        nt.links.new(bp.outputs['Normal'], sock(b.inputs, 'Normal'))
        S['mats'][key] = m
        return m

    # ----------------------------------------------------------------------------------------------- the can
    def _profile_pts():
        return _catmull(PROFILE)

    def _wall(z):
        """The can's outer radius and the slope dr/dz at height z (printed zone only)."""
        pts = [p for p in _profile_pts() if PRINT_Z0 - 0.004 <= p[1] <= PRINT_Z1 + 0.004 and p[0] > 0.02]
        pts.sort(key=lambda p: p[1])
        for (r0, z0), (r1, z1) in zip(pts, pts[1:]):
            if z0 <= z <= z1 and z1 > z0:
                t = (z - z0) / (z1 - z0)
                return r0 + (r1 - r0) * t, (r1 - r0) / (z1 - z0)
        return CAN_R, 0.0

    def can(loc=(0, 0, 0), label='nova_volt', heading=0, tilt=0, scale=1.0, fog=0.15, name='Can'):
        """A photoreal 473 mL aluminium can standing on `loc`, its label facing the compass `heading` (0 faces +Y).
        label is a name from the asset manifest. fog 0..1 is how much condensation haze the print carries."""
        prof = _profile_pts()
        bm = bmesh.new()
        vs = [bm.verts.new((r, 0.0, z)) for r, z in prof]
        for a, b in zip(vs, vs[1:]):
            bm.edges.new((a, b))
        res = bmesh.ops.spin(bm, geom=list(bm.verts) + list(bm.edges), cent=(0, 0, 0), axis=(0, 0, 1), angle=2 * math.pi, steps=192, use_merge=True)
        bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-6)
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        uv = bm.loops.layers.uv.new('UVMap')
        for f in bm.faces:
            cz = sum(v.co.z for v in f.verts) / len(f.verts)
            cr = max(math.hypot(v.co.x, v.co.y) for v in f.verts)
            f.material_index = 1 if (PRINT_Z0 <= cz <= PRINT_Z1 and cr > 0.0268) else 0
            us = []
            for lp in f.loops:
                x, y, z = lp.vert.co
                theta = math.atan2(x, y)  # 0 at +Y: the label's centre faces +Y
                us.append(0.5 - theta / (2 * math.pi))
            if max(us) - min(us) > 0.5:
                us = [u + 1.0 if u < 0.5 else u for u in us]  # a face across the seam: keep its u values together
            for lp, u in zip(f.loops, us):
                lp[uv].uv = (u, (lp.vert.co.z - PRINT_Z0) / (PRINT_Z1 - PRINT_Z0))
            f.smooth = True
        me = bpy.data.meshes.new(kit._name(name))
        bm.to_mesh(me)
        bm.free()
        me.materials.append(aluminium())
        me.materials.append(printed(label, fog))
        o = bpy.data.objects.new(me.name, me)
        kit._coll().objects.link(o)
        # pull tab, rivet and score line on the lid
        tab = _tab()
        tab.parent = o
        o.location = kit._v3(loc, 'loc')
        o.rotation_euler = Euler((math.radians(tilt), 0, -math.radians(heading)), 'XYZ')
        o.scale = (scale, scale, scale)
        o['can'] = True
        return o

    def _tab():
        al = aluminium(0.1, '#c9cdd1')
        bm = bmesh.new()
        L, Wd, hole_l, hole_w = 0.0300, 0.0175, 0.0108, 0.0072

        def stadium(cx, cy, length, width, n=22):
            r = width / 2
            pts = []
            for i in range(n + 1):
                a = math.pi / 2 + math.pi * i / n
                pts.append((cx - (length / 2 - r) + math.cos(a) * r, cy + math.sin(a) * r))
            for i in range(n + 1):
                a = -math.pi / 2 + math.pi * i / n
                pts.append((cx + (length / 2 - r) + math.cos(a) * r, cy + math.sin(a) * r))
            return pts

        z0 = CAN_H - 0.0089
        outer = [bm.verts.new((x, y, z0)) for x, y in stadium(0.0, 0.0, L, Wd)]
        inner = [bm.verts.new((x, y, z0)) for x, y in stadium(-0.0085, 0.0, hole_l, hole_w, 14)]
        eo = [bm.edges.new((outer[i], outer[(i + 1) % len(outer)])) for i in range(len(outer))]
        ei = [bm.edges.new((inner[i], inner[(i + 1) % len(inner)])) for i in range(len(inner))]
        bmesh.ops.triangle_fill(bm, use_beauty=True, edges=eo + ei)
        faces = list(bm.faces)
        ext = bmesh.ops.extrude_face_region(bm, geom=faces)
        verts = [v for v in ext['geom'] if isinstance(v, bmesh.types.BMVert)]
        bmesh.ops.translate(bm, vec=(0, 0, 0.0007), verts=verts)
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        for f in bm.faces:
            f.smooth = True
        me = bpy.data.meshes.new('Tab')
        bm.to_mesh(me)
        bm.free()
        me.materials.append(al)
        o = bpy.data.objects.new('Tab', me)
        kit._coll().objects.link(o)
        md = o.modifiers.new('Bevel', 'BEVEL')
        md.width = 0.00025
        md.segments = 2
        o.location = (0.0105, 0, 0.0016)
        o.rotation_euler = (math.radians(-1.5), 0, 0)
        # rivet
        bm2 = bmesh.new()
        bmesh.ops.create_cone(bm2, cap_ends=True, segments=24, radius1=0.0032, radius2=0.0026, depth=0.0012)
        for f in bm2.faces:
            f.smooth = True
        me2 = bpy.data.meshes.new('Rivet')
        bm2.to_mesh(me2)
        bm2.free()
        me2.materials.append(al)
        r = bpy.data.objects.new('Rivet', me2)
        kit._coll().objects.link(r)
        r.location = (0.0, 0.0, CAN_H - 0.0089 + 0.0011)
        r.parent = o
        r.matrix_parent_inverse = o.matrix_world.inverted()
        return o

    # ----------------------------------------------------------------------------------------------- droplets
    _TEMPLATES = {}

    def _template(ur, vr):
        """Unit UV-sphere points and faces, built once per size: (verts, faces)."""
        key = (ur, vr)
        if key not in _TEMPLATES:
            verts = [(0.0, 0.0, 1.0)]
            for j in range(1, vr):
                phi = math.pi * j / vr
                for i in range(ur):
                    th = 2 * math.pi * i / ur
                    verts.append((math.sin(phi) * math.cos(th), math.sin(phi) * math.sin(th), math.cos(phi)))
            verts.append((0.0, 0.0, -1.0))
            faces = []
            for i in range(ur):
                faces.append((0, 1 + i, 1 + (i + 1) % ur))
            for j in range(vr - 2):
                r0, r1 = 1 + j * ur, 1 + (j + 1) * ur
                for i in range(ur):
                    n = (i + 1) % ur
                    faces.append((r0 + i, r1 + i, r1 + n, r0 + n))
            last = len(verts) - 1
            r0 = 1 + (vr - 2) * ur
            for i in range(ur):
                faces.append((last, r0 + (i + 1) % ur, r0 + i))
            _TEMPLATES[key] = (verts, faces)
        return _TEMPLATES[key]

    class _Blobs:
        """Many small ellipsoids into one mesh, written straight into vertex and face lists (linear in the count)."""

        def __init__(self):
            self.verts, self.faces = [], []

        def add(self, centre, et, ez, nrm, a, b, c, ur=12, vr=7):
            tv, tf = _template(ur, vr)
            base = len(self.verts)
            cx, cy, cz = centre
            for x, y, z in tv:
                ax, by, cz_ = a * x, b * y, c * z
                self.verts.append((cx + et[0] * ax + ez[0] * by + nrm[0] * cz_, cy + et[1] * ax + ez[1] * by + nrm[1] * cz_,
                                   cz + et[2] * ax + ez[2] * by + nrm[2] * cz_))
            self.faces.extend(tuple(base + i for i in f) for f in tf)

        def build(self, name, material):
            me = bpy.data.meshes.new(name)
            me.from_pydata(self.verts, [], self.faces)
            me.polygons.foreach_set('use_smooth', [True] * len(me.polygons))
            me.update()
            me.materials.append(material)
            o = bpy.data.objects.new(name, me)
            kit._coll().objects.link(o)
            return o

    def _ellipsoid(bm, centre, et, ez, nrm, a, b, c, ur=12, vr=7):
        """One ellipsoid into a bmesh (for the few cases that need a bmesh: spray drops)."""
        r = bmesh.ops.create_uvsphere(bm, u_segments=ur, v_segments=vr, radius=1.0)
        for v in r['verts']:
            x, y, z = v.co
            v.co = centre + et * (a * x) + ez * (b * y) + nrm * (c * z)
        for f in {f for v in r['verts'] for f in v.link_faces}:
            f.smooth = True

    def _surface(rnd, zlo, zhi, table):
        """A random point on the can's printed wall: (position, tangent, down-the-wall, normal) as plain tuples."""
        z = rnd.uniform(zlo, zhi)
        r, slope = _wall_fast(z, table)
        phi = rnd.uniform(0, 2 * math.pi)
        cp, sp = math.cos(phi), math.sin(phi)
        n = math.sqrt(1 + slope * slope)
        ez = (slope * cp / n, slope * sp / n, 1 / n)          # up the wall
        nrm = (cp / n, sp / n, -slope / n)                      # out of the wall
        return (r * cp, r * sp, z), (-sp, cp, 0.0), ez, nrm

    def _wall_table():
        pts = [p for p in _profile_pts() if PRINT_Z0 - 0.004 <= p[1] <= PRINT_Z1 + 0.004 and p[0] > 0.02]
        pts.sort(key=lambda p: p[1])
        return pts

    def _wall_fast(z, pts):
        for (r0, z0), (r1, z1) in zip(pts, pts[1:]):
            if z0 <= z <= z1 and z1 > z0:
                t = (z - z0) / (z1 - z0)
                return r0 + (r1 - r0) * t, (r1 - r0) / (z1 - z0)
        return CAN_R, 0.0

    def droplets(target=None, count=1800, seed=11, micro=5200, runs=36, zmin=0.02, zmax=0.135, name='Condensation'):
        """Condensation on a can: `count` droplets of every size (mostly small, a few fat teardrops), `micro` fine
        beads and `runs` streaks where drops have rolled down. Real refractive water, about half a drop tall."""
        rnd = random.Random(seed)
        table = _wall_table()
        bl = _Blobs()
        for _ in range(int(count)):
            size = 0.00018 + 0.0011 * rnd.random() ** 3.2
            c, et, ez, nrm = _surface(rnd, zmin, zmax, table)
            elong = 1.0 + (size / 0.0010) * rnd.uniform(0.2, 0.9)
            c = tuple(c[i] + nrm[i] * size * 0.12 for i in range(3))
            bl.add(c, et, tuple(-v for v in ez), nrm, size, size * elong, size * 0.5)
        for _ in range(int(micro)):
            size = rnd.uniform(0.00008, 0.00020)
            c, et, ez, nrm = _surface(rnd, zmin * 0.6, min(zmax + 0.004, PRINT_Z1 - 0.003), table)
            c = tuple(c[i] + nrm[i] * size * 0.1 for i in range(3))
            bl.add(c, et, ez, nrm, size, size, size * 0.5, 8, 5)
        for _ in range(int(runs)):
            c, et, ez, nrm = _surface(rnd, zmin + 0.03, min(zmax, 0.106), table)
            ln = rnd.uniform(0.006, 0.030)
            w = rnd.uniform(0.00032, 0.0006)
            mid = tuple(c[i] - ez[i] * ln / 2 + nrm[i] * w * 0.1 for i in range(3))
            bl.add(mid, et, ez, nrm, w, ln / 2, w * 0.45, 10, 8)
            end = tuple(c[i] - ez[i] * ln + nrm[i] * w * 0.15 for i in range(3))
            bl.add(end, et, ez, nrm, w * 1.7, w * 1.9, w * 0.9, 12, 8)
        o = bl.build(kit._name(name), water_drop_mat())
        if target is not None:
            kit.parent(o, target)
            o.matrix_parent_inverse = target.matrix_world.inverted()
            o.location = (0, 0, 0)
        return o

    def floor_drops(centre=(0, 0), radius=0.25, count=300, seed=5, name='Puddle'):
        """Beads of water standing on the floor around a product."""
        rnd = random.Random(seed)
        bl = _Blobs()
        for _ in range(int(count)):
            a = rnd.uniform(0, 2 * math.pi)
            d = radius * math.sqrt(rnd.random())
            size = 0.0003 + 0.0035 * rnd.random() ** 3
            bl.add((centre[0] + math.cos(a) * d, centre[1] + math.sin(a) * d, 0.0), (1, 0, 0), (0, 1, 0), (0, 0, 1), size, size * rnd.uniform(0.8, 1.3), size * 0.4)
        return bl.build(kit._name(name), water_drop_mat())

    # ----------------------------------------------------------------------------------------------- ice, lime, spray
    def ice(loc=(0, 0, 0), size=0.025, rot=(0, 0, 0), seed=1, name='Ice'):
        """A cube of ice: rounded, irregular, frosted glass. Sits on `loc` (middle of its bottom)."""
        rnd = random.Random(seed)
        bm = bmesh.new()
        bmesh.ops.create_cube(bm, size=1.0)
        bmesh.ops.subdivide_edges(bm, edges=bm.edges[:], cuts=5, use_grid_fill=True)
        s = float(size)
        sx, sy, sz = s * rnd.uniform(0.9, 1.1), s * rnd.uniform(0.9, 1.1), s * rnd.uniform(0.85, 1.05)
        for v in bm.verts:
            co = v.co.copy()
            n = co.normalized() * 0.62
            co = co.lerp(n, 0.32)
            co += Vector((rnd.uniform(-1, 1), rnd.uniform(-1, 1), rnd.uniform(-1, 1))) * 0.012
            v.co = Vector((co.x * sx, co.y * sy, (co.z + 0.5) * sz))
        for f in bm.faces:
            f.smooth = True
        me = bpy.data.meshes.new(kit._name(name))
        bm.to_mesh(me)
        bm.free()
        me.materials.append(ice_mat())
        o = bpy.data.objects.new(me.name, me)
        kit._coll().objects.link(o)
        return kit._place(o, kit._v3(loc, 'loc'), rot)

    def lime(loc=(0, 0, 0), r=0.024, rot=(0, 0, 0), seed=3, name='Lime'):
        """A lime wheel: dimpled green rind, pale pith, ten juicy translucent segments."""
        rnd = random.Random(seed)
        grp = kit.group(kit._name(name), loc, rot)

        def disc(radius, h, z, mat, segs=64):
            bm = bmesh.new()
            bmesh.ops.create_cone(bm, cap_ends=True, segments=segs, radius1=radius, radius2=radius, depth=h)
            for v in bm.verts:
                v.co.z += z + h / 2
            for f in bm.faces:
                f.smooth = True
            me = bpy.data.meshes.new('LimeDisc')
            bm.to_mesh(me)
            bm.free()
            me.materials.append(mat)
            o = bpy.data.objects.new(me.name, me)
            kit._coll().objects.link(o)
            md = o.modifiers.new('Bevel', 'BEVEL')
            md.width = h * 0.35
            md.segments = 3
            kit.parent(o, grp)
            return o

        m, nt, b = _new_mat('LimeRind')
        _set(b, Base_Color=colour('#3f7a1c', 0.02, 0.9), Roughness=0.42, Subsurface_Weight=0.1, Coat_Weight=0.15)
        bp = nt.nodes.new('ShaderNodeBump')
        bp.inputs['Strength'].default_value = 0.5
        bp.inputs['Distance'].default_value = 0.0006
        vor = nt.nodes.new('ShaderNodeTexVoronoi')
        vor.inputs['Scale'].default_value = 900.0
        tc = nt.nodes.new('ShaderNodeTexCoord')
        nt.links.new(tc.outputs['Object'], vor.inputs['Vector'])
        nt.links.new(vor.outputs['Distance'], bp.inputs['Height'])
        nt.links.new(bp.outputs['Normal'], sock(b.inputs, 'Normal'))
        disc(r, 0.0036, 0.0, m)
        m2, nt2, b2 = _new_mat('LimePith')
        _set(b2, Base_Color=colour('#dfe8b8', 0.05, 0.9), Roughness=0.55, Subsurface_Weight=0.3)
        disc(r * 0.935, 0.0038, -0.00005, m2)
        m3, nt3, b3 = _new_mat('LimeFlesh')
        _set(b3, Base_Color=colour('#9fd12a', 0.05, 0.9), Roughness=0.16, Subsurface_Weight=0.8, Subsurface_Radius=(0.9, 1.0, 0.25),
             Subsurface_Scale=0.004, Coat_Weight=0.5, Coat_Roughness=0.05, Specular_IOR_Level=0.6)
        bp3 = nt3.nodes.new('ShaderNodeBump')
        bp3.inputs['Strength'].default_value = 0.6
        bp3.inputs['Distance'].default_value = 0.0004
        v3 = nt3.nodes.new('ShaderNodeTexVoronoi')
        v3.inputs['Scale'].default_value = 600.0
        tc3 = nt3.nodes.new('ShaderNodeTexCoord')
        nt3.links.new(tc3.outputs['Object'], v3.inputs['Vector'])
        nt3.links.new(v3.outputs['Distance'], bp3.inputs['Height'])
        nt3.links.new(bp3.outputs['Normal'], sock(b3.inputs, 'Normal'))
        segs = 10
        for i in range(segs):
            a0 = 2 * math.pi * i / segs + 0.05
            a1 = 2 * math.pi * (i + 1) / segs - 0.05
            bm = bmesh.new()
            pts = [(math.cos(a0) * r * 0.1, math.sin(a0) * r * 0.1)]
            n = 8
            for j in range(n + 1):
                a = a0 + (a1 - a0) * j / n
                pts.append((math.cos(a) * r * 0.80, math.sin(a) * r * 0.80))
            pts.append((math.cos(a1) * r * 0.1, math.sin(a1) * r * 0.1))
            vs = [bm.verts.new((x, y, 0.0004)) for x, y in pts]
            f = bm.faces.new(vs)
            ext = bmesh.ops.extrude_face_region(bm, geom=[f])
            top = [v for v in ext['geom'] if isinstance(v, bmesh.types.BMVert)]
            bmesh.ops.translate(bm, vec=(0, 0, 0.0034 + rnd.uniform(-0.0002, 0.0002)), verts=top)
            bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
            for fc in bm.faces:
                fc.smooth = True
            me = bpy.data.meshes.new('LimeSeg')
            bm.to_mesh(me)
            bm.free()
            me.materials.append(m3)
            o = bpy.data.objects.new(me.name, me)
            kit._coll().objects.link(o)
            md = o.modifiers.new('Bevel', 'BEVEL')
            md.width = 0.0009
            md.segments = 3
            kit.parent(o, grp)
        return grp

    def spray(centre=(0, 0, 0.08), count=120, speed=1.6, spread=1.0, start=0, end=None, seed=2, size=0.0016, c='#9be82a', name='Spray'):
        """Liquid thrown from a point: each drop is a real refractive blob on a ballistic path (gravity 9.81 m/s^2)
        that hits the floor and stops. Larger drops are stretched along their path."""
        rnd = random.Random(seed)
        frames = S['job']['frames']
        fps = S['job']['fps']
        end = frames - 1 if end is None else int(end)
        mat_l = liquid_mat(c)
        drops = []
        shared = {}
        for i in range(int(count)):
            sz = size * (0.4 + 2.2 * rnd.random() ** 2.4)
            key = round(sz * 20000)
            me = shared.get(key)
            if me is None:
                bm = bmesh.new()
                _ellipsoid(bm, Vector((0, 0, 0)), Vector((1, 0, 0)), Vector((0, 1, 0)), Vector((0, 0, 1)), sz, sz * 1.5, sz, 12, 8)
                me = bpy.data.meshes.new('SprayDrop')
                bm.to_mesh(me)
                bm.free()
                me.materials.append(mat_l)
                shared[key] = me
            o = bpy.data.objects.new(kit._name(name), me)
            kit._coll().objects.link(o)
            az = rnd.uniform(0, 2 * math.pi)
            el = math.radians(rnd.uniform(25, 80))
            sp = speed * rnd.uniform(0.35, 1.0) * spread
            v0 = Vector((math.cos(az) * math.cos(el), math.sin(az) * math.cos(el), math.sin(el))) * sp
            p0 = Vector(kit._v3(centre, 'centre'))
            t_end = (end - start) / fps
            o.rotation_mode = 'QUATERNION'
            last = None
            for f in range(start, end + 1):
                t = (f - start) / fps
                p = p0 + v0 * t + Vector((0, 0, -0.5 * 9.81 * t * t))
                landed = p.z <= 0.0
                if landed:
                    p = last if last is not None else p
                else:
                    last = p
                v = v0 + Vector((0, 0, -9.81 * t))
                o.location = p
                if v.length > 1e-6:
                    o.rotation_quaternion = v.normalized().to_track_quat('Y', 'Z')
                o.keyframe_insert('location', frame=f)
                o.keyframe_insert('rotation_quaternion', frame=f)
            kit._linear(o.animation_data)
            drops.append(o)
        return drops

    # ----------------------------------------------------------------------------------------------- lights, floor, world
    def softbox(loc=(1, -1, 1), size=(0.3, 1.0), aim=(0, 0, 0.08), power=120, c='#ffffff', name='Softbox'):
        """A rectangular studio light of `size` (w, h) metres aimed at `aim`. Hidden from the camera but not from
        reflections, so it draws clean long highlights down glossy shapes."""
        d = bpy.data.lights.new(kit._name(name), 'AREA')
        d.shape = 'RECTANGLE'
        d.size, d.size_y = float(size[0]), float(size[1])
        d.energy = float(power)
        d.color = colour(c, 0, 1)[:3]
        o = bpy.data.objects.new(d.name, d)
        kit._coll().objects.link(o)
        o.location = kit._v3(loc, 'loc')
        o.rotation_euler = (Vector(kit._v3(aim, 'aim')) - o.location).to_track_quat('-Z', 'Y').to_euler()
        try:
            o.visible_camera = False
        except AttributeError:
            pass
        return o

    def product_world(c='#050607', strength=1.0):
        """A near-black studio: only the lights and the glow card shape what the product reflects."""
        scn = bpy.context.scene
        w = scn.world or bpy.data.worlds.new('World')
        scn.world = w
        w.use_nodes = True
        nt = w.node_tree
        nt.nodes.clear()
        out = nt.nodes.new('ShaderNodeOutputWorld')
        bg = nt.nodes.new('ShaderNodeBackground')
        bg.inputs['Color'].default_value = colour(c, 0, 1)
        bg.inputs['Strength'].default_value = float(strength)
        nt.links.new(bg.outputs['Background'], out.inputs['Surface'])
        for o in [o for o in bpy.data.objects if o.name in ('Sun', 'Fill', 'Rim')]:
            bpy.data.objects.remove(o, do_unlink=True)
        S['world'] = 'product'
        S['exposure'] = 0.0
        S['haze'] = 0.0
        return w

    def studio_floor(c='#0a0b0c', rough=0.1, size=40.0):
        """A glossy dark studio floor with fine scratches and varying wetness."""
        m, nt, b = _new_mat('StudioFloor')
        _set(b, Base_Color=colour(c, 0.01, 0.5), Metallic=0.0, Specular_IOR_Level=0.55, Coat_Weight=0.3, Coat_Roughness=0.03)
        nt.links.new(_range(nt, _noise(nt, 1.4, 4.0), max(0.02, rough - 0.06), rough + 0.1, 0.3, 0.7), sock(b.inputs, 'Roughness'))
        bp = nt.nodes.new('ShaderNodeBump')
        bp.inputs['Strength'].default_value = 0.08
        bp.inputs['Distance'].default_value = 0.0004
        nt.links.new(_noise(nt, 260.0, 4.0, stretch=(1.0, 6.0, 1.0)), bp.inputs['Height'])
        nt.links.new(bp.outputs['Normal'], sock(b.inputs, 'Normal'))
        return kit.plane((size, size), (0, 0, 0), m, name='Ground')

    def glow_card(loc=(0, 3, 0.6), size=(3.0, 2.0), c='#b6ff2e', strength=6.0, rot=(90, 0, 0), name='Glow'):
        """An emissive card with a soft radial falloff: the brand-colour glow behind a product, and what its sides reflect."""
        m = bpy.data.materials.new(kit._name(name))
        m.use_nodes = True
        nt = m.node_tree
        nt.nodes.clear()
        out = nt.nodes.new('ShaderNodeOutputMaterial')
        em = nt.nodes.new('ShaderNodeEmission')
        tc = nt.nodes.new('ShaderNodeTexCoord')
        mp = nt.nodes.new('ShaderNodeMapping')
        mp.inputs['Scale'].default_value = (2.0, 2.0, 2.0)       # card UV 0..1 -> -1..1 around the middle
        mp.inputs['Location'].default_value = (-1.0, -1.0, 0.0)
        gr = nt.nodes.new('ShaderNodeTexGradient')
        gr.gradient_type = 'SPHERICAL'                              # 1 in the middle, falling to 0 at the card's edge
        nt.links.new(tc.outputs['UV'], mp.inputs['Vector'])
        nt.links.new(mp.outputs['Vector'], gr.inputs['Vector'])
        pw = nt.nodes.new('ShaderNodeMath')
        pw.operation = 'POWER'
        pw.inputs[1].default_value = 2.2
        nt.links.new(gr.outputs['Fac'], pw.inputs[0])
        mx = nt.nodes.new('ShaderNodeMath')
        mx.operation = 'MULTIPLY'
        mx.inputs[1].default_value = float(strength)
        nt.links.new(pw.outputs[0], mx.inputs[0])
        em.inputs['Color'].default_value = colour(c, 0, 1)
        nt.links.new(mx.outputs[0], em.inputs['Strength'])
        nt.links.new(em.outputs['Emission'], out.inputs['Surface'])
        o = kit.plane(size, loc, m, rot=rot, name=name)
        try:
            o.visible_shadow = False
        except AttributeError:
            pass
        return o

    def bolt(a=(0, 0, 0), b=(0, 0, 1), seed=1, segments=16, jag=0.06, thickness=0.0016, c='#d8ff6a', strength=40.0, name='Bolt'):
        """A jagged lightning arc between two points: a glowing tube. Pair with k.flash(bolt, [frames]) to make it flicker."""
        rnd = random.Random(seed)
        pa, pb = Vector(kit._v3(a, 'a')), Vector(kit._v3(b, 'b'))
        cu = bpy.data.curves.new(kit._name(name), 'CURVE')
        cu.dimensions = '3D'
        cu.bevel_depth = float(thickness)
        cu.bevel_resolution = 2
        sp = cu.splines.new('POLY')
        sp.points.add(int(segments))
        for i in range(int(segments) + 1):
            t = i / segments
            p = pa.lerp(pb, t)
            if 0 < i < segments:
                p += Vector((rnd.uniform(-1, 1), rnd.uniform(-1, 1), rnd.uniform(-1, 1))) * jag * (pb - pa).length
            sp.points[i].co = (p.x, p.y, p.z, 1.0)
        m = bpy.data.materials.new(kit._name(name))
        m.use_nodes = True
        nt = m.node_tree
        nt.nodes.clear()
        out = nt.nodes.new('ShaderNodeOutputMaterial')
        em = nt.nodes.new('ShaderNodeEmission')
        em.inputs['Color'].default_value = colour(c, 0, 1)
        em.inputs['Strength'].default_value = float(strength)
        nt.links.new(em.outputs['Emission'], out.inputs['Surface'])
        cu.materials.append(m)
        o = bpy.data.objects.new(cu.name, cu)
        kit._coll().objects.link(o)
        return o

    def flash(o, frames):
        """Shows `o` only on the listed frames (a flicker)."""
        keep = set(int(f) for f in frames)
        last = S['job']['frames']
        for f in range(0, last):
            o.hide_render = f not in keep
            o.keyframe_insert('hide_render', frame=f)
        return o

    def studio(loc=(0, 0, 0), accent='#b6ff2e', key=1.0, height=0.1575):
        """A hero product rig around `loc`: two tall strip softboxes for long clean highlights, a big top light, a
        low fill, and two accent-colour rim lights behind with a glow card. Returns the lights."""
        x, y, z = kit._v3(loc, 'loc')
        mid = (x, y, z + height * 0.5)
        L = [
            softbox((x - 0.55, y - 0.52, z + 0.30), (0.06, 0.8), mid, 55 * key, '#fff4e6', 'KeyStrip'),
            softbox((x + 0.60, y - 0.40, z + 0.28), (0.05, 0.8), mid, 30 * key, '#dfeaff', 'FillStrip'),
            softbox((x + 0.02, y - 0.10, z + 0.85), (0.5, 0.5), mid, 9 * key, '#ffffff', 'TopBox'),
            softbox((x - 0.30, y + 0.45, z + 0.22), (0.08, 0.70), mid, 26 * key, accent, 'RimL'),
            softbox((x + 0.32, y + 0.45, z + 0.22), (0.08, 0.70), mid, 26 * key, accent, 'RimR'),
        ]
        glow_card((x, y + 0.95, z + 0.20), (0.55, 0.85), accent, 3.0)
        return L


    # ----------------------------------------------------------------------------------------------- scanned assets
    def hdri(name='studio_warm', strength=1.0, rotation=0.0, background=None):
        """Lights the scene (and is reflected by everything shiny) with a scanned HDRI from the asset list. background
        (a colour) replaces what the camera sees directly while the lighting stays: a clean backdrop with real light."""
        a = _asset('hdris', name)
        scn = bpy.context.scene
        w = scn.world or bpy.data.worlds.new('World')
        scn.world = w
        w.use_nodes = True
        nt = w.node_tree
        nt.nodes.clear()
        out = nt.nodes.new('ShaderNodeOutputWorld')
        tc = nt.nodes.new('ShaderNodeTexCoord')
        mp = nt.nodes.new('ShaderNodeMapping')
        mp.inputs['Rotation'].default_value[2] = math.radians(float(rotation))
        env = nt.nodes.new('ShaderNodeTexEnvironment')
        env.image = _image(a['file'], srgb=False)
        env.image.colorspace_settings.name = 'Linear Rec.709' if 'Linear Rec.709' in [e.identifier for e in env.image.colorspace_settings.bl_rna.properties['name'].enum_items] else 'Non-Color'
        bg = nt.nodes.new('ShaderNodeBackground')
        bg.inputs['Strength'].default_value = float(strength)
        nt.links.new(tc.outputs['Generated'], mp.inputs['Vector'])
        nt.links.new(mp.outputs['Vector'], env.inputs['Vector'])
        nt.links.new(env.outputs['Color'], bg.inputs['Color'])
        if background is None:
            nt.links.new(bg.outputs['Background'], out.inputs['Surface'])
        else:
            lp = nt.nodes.new('ShaderNodeLightPath')
            plain = nt.nodes.new('ShaderNodeBackground')
            plain.inputs['Color'].default_value = colour(background, 0, 1)
            mix = nt.nodes.new('ShaderNodeMixShader')
            nt.links.new(lp.outputs['Is Camera Ray'], mix.inputs['Fac'])
            nt.links.new(bg.outputs['Background'], mix.inputs[1])
            nt.links.new(plain.outputs['Background'], mix.inputs[2])
            nt.links.new(mix.outputs['Shader'], out.inputs['Surface'])
        for o in [o for o in bpy.data.objects if o.name in ('Sun', 'Fill', 'Rim')]:
            bpy.data.objects.remove(o, do_unlink=True)
        S['world'] = 'hdri'
        S['exposure'] = 0.0
        S['haze'] = 0.0
        return w

    def pbr(name='concrete', scale=1.0, tint=None, bump=0.6):
        """A scanned PBR surface (colour, normal, roughness, height) from the asset list. scale is the metres one
        tile covers; it is projected from the object's own axes with a soft blend, so it never stretches on a wall."""
        with open(os.path.join(ASSETS, 'manifest.json'), encoding='utf-8') as fh:
            entry = (json.load(fh).get('textures') or {}).get(str(name))
        if not entry:
            raise KitError('No texture named %r.' % name)
        key = ('pbr', name, round(scale, 3), str(tint))
        if key in S['mats']:
            return S['mats'][key]
        m, nt, b = _new_mat('PBR-' + name)
        tc = nt.nodes.new('ShaderNodeTexCoord')
        mp = nt.nodes.new('ShaderNodeMapping')
        mp.inputs['Scale'].default_value = (1.0 / float(scale),) * 3
        nt.links.new(tc.outputs['Object'], mp.inputs['Vector'])

        def tex(key_, srgb):
            p = os.path.realpath(os.path.join(ASSETS, entry[key_]))
            if not p.startswith(os.path.realpath(ASSETS) + os.sep) or not os.path.isfile(p):
                raise KitError('Texture %r is not available.' % name)
            n = nt.nodes.new('ShaderNodeTexImage')
            n.image = _image(p, srgb)
            n.projection = 'BOX'
            n.projection_blend = 0.25
            n.interpolation = 'Smart'
            nt.links.new(mp.outputs['Vector'], n.inputs['Vector'])
            return n

        d = tex('diff', True)
        if tint:
            mix = nt.nodes.new('ShaderNodeMix')
            mix.data_type = 'RGBA'
            mix.blend_type = 'MULTIPLY'
            sock(mix.inputs, 'Factor_Float').default_value = 1.0
            nt.links.new(d.outputs['Color'], sock(mix.inputs, 'A_Color'))
            sock(mix.inputs, 'B_Color').default_value = colour(tint, 0, 1)
            nt.links.new(sock(mix.outputs, 'Result_Color'), sock(b.inputs, 'Base Color'))
        else:
            nt.links.new(d.outputs['Color'], sock(b.inputs, 'Base Color'))
        nt.links.new(tex('rough', False).outputs['Color'], sock(b.inputs, 'Roughness'))
        nm = nt.nodes.new('ShaderNodeNormalMap')
        nt.links.new(tex('nor', False).outputs['Color'], nm.inputs['Color'])
        if 'disp' in entry and bump > 0:
            bp = nt.nodes.new('ShaderNodeBump')
            bp.inputs['Strength'].default_value = float(bump)
            bp.inputs['Distance'].default_value = 0.01
            nt.links.new(tex('disp', False).outputs['Color'], bp.inputs['Height'])
            nt.links.new(nm.outputs['Normal'], bp.inputs['Normal'])
            nt.links.new(bp.outputs['Normal'], sock(b.inputs, 'Normal'))
        else:
            nt.links.new(nm.outputs['Normal'], sock(b.inputs, 'Normal'))
        S['mats'][key] = m
        return m

    def model(name='lime_whole', loc=(0, 0, 0), heading=0, scale=1.0, rot=(0, 0, 0)):
        """A scanned model from the asset list (glTF with its own textures), grouped so it moves as one. Returns the
        group. Its origin sits on the floor at `loc`."""
        with open(os.path.join(ASSETS, 'manifest.json'), encoding='utf-8') as fh:
            entry = (json.load(fh).get('models') or {}).get(str(name))
        if not entry:
            raise KitError('No model named %r.' % name)
        p = os.path.realpath(os.path.join(ASSETS, entry['file']))
        if not p.startswith(os.path.realpath(ASSETS) + os.sep) or not os.path.isfile(p):
            raise KitError('Model %r is not available.' % name)
        before = set(bpy.data.objects.keys())
        bpy.ops.import_scene.gltf(filepath=p)
        new = [bpy.data.objects[n] for n in bpy.data.objects.keys() if n not in before]
        grp = kit.group(kit._name(name), (0, 0, 0), (0, 0, 0))
        roots = [o for o in new if o.parent is None or o.parent not in new]
        coll = kit._coll()
        for o in new:
            for c in list(o.users_collection):
                c.objects.unlink(o)
            coll.objects.link(o)
        for o in roots:
            o.parent = grp
        # Rotate and scale first, then lower it until its lowest point rests on the floor at `loc`.
        grp.rotation_euler = Euler((math.radians(rot[0]), math.radians(rot[1]), -math.radians(heading) + math.radians(rot[2])), 'XYZ')
        grp.scale = (float(scale),) * 3
        grp.location = (loc[0], loc[1], 0.0)
        bpy.context.view_layer.update()
        lo = min((o.matrix_world @ Vector(c)).z for o in new if o.type == 'MESH' for c in o.bound_box)
        grp.location = (loc[0], loc[1], loc[2] - lo)
        return grp

    def _render_cycles(mode, scale):
        """Cycles with the denoiser, on the GPU when there is one (Metal, OptiX, CUDA, HIP, oneAPI)."""
        scn = bpy.context.scene
        job = S['job']
        scn.render.engine = 'CYCLES'
        c = scn.cycles
        backend = None
        try:
            prefs = bpy.context.preferences.addons['cycles'].preferences
            for be in ('METAL', 'OPTIX', 'CUDA', 'HIP', 'ONEAPI'):
                try:
                    prefs.compute_device_type = be
                except TypeError:
                    continue
                prefs.get_devices()
                devs = [d for d in prefs.devices if d.type == be]
                if devs:
                    for d in prefs.devices:
                        d.use = d.type == be
                    backend = be
                    break
        except Exception as e:  # no Cycles add-on: render on the CPU and say so
            kit.warn('Cycles GPU setup failed (%s): rendering on the CPU.' % e)
        c.device = 'GPU' if backend and not job.get('cpu') else 'CPU'
        c.samples = int(job.get('samples', 64)) if mode != 'preview' else int(job.get('preview_samples', 24))
        c.use_adaptive_sampling = True
        c.adaptive_threshold = 0.02 if mode != 'preview' else 0.06
        c.adaptive_min_samples = 8
        c.max_bounces, c.diffuse_bounces, c.glossy_bounces = 12, 3, 8
        c.transmission_bounces, c.volume_bounces, c.transparent_max_bounces = 12, 0, 12
        c.sample_clamp_direct, c.sample_clamp_indirect = 0.0, 5.0
        c.caustics_reflective = c.caustics_refractive = False
        c.blur_glossy = 0.2
        try:
            c.use_light_tree = True
        except AttributeError:
            pass
        c.use_denoising = True
        try:
            c.denoiser = 'OPENIMAGEDENOISE'
            c.denoising_input_passes = 'RGB_ALBEDO_NORMAL'
            c.denoising_use_gpu = True
        except (AttributeError, TypeError):
            pass
        scn.render.use_motion_blur = mode != 'preview'
        scn.render.motion_blur_shutter = 0.5
        scn.view_settings.view_transform = 'AgX'
        for look in (job.get('look') or 'AgX - Punchy', 'Punchy', 'AgX - Base Contrast', 'Base Contrast'):
            try:
                scn.view_settings.look = look
                break
            except TypeError:
                continue
        scn.view_settings.exposure = float(job.get('exposure', S.get('exposure', 0.0)))
        scn.render.film_transparent = bool(job.get('transparent'))
        scn.render.image_settings.file_format = 'PNG'
        scn.render.image_settings.color_mode = 'RGBA' if job.get('transparent') else 'RGB'
        scn.render.image_settings.color_depth = '16' if job.get('depth16') else '8'
        S['backend'] = backend or 'CPU'

    for fn in (can, droplets, floor_drops, ice, lime, spray, softbox, product_world, studio_floor, glow_card, bolt, flash,
               studio, aluminium, liquid_mat, hdri, pbr, model):
        setattr(kit, fn.__name__, fn)
    kit._render_cycles = _render_cycles
