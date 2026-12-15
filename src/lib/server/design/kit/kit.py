"""The Kinomend motion kit: ads and explainers drawn in code, rendered in Blender.

A design script (written by the plan's model, checked by guard.py, run by runner.py) builds one finished piece of
motion design with `k`: footage and pictures the studio prepared, titles, cards, devices, checkmarks, counters, wipes
and a camera. Everything is placed in frame pixels (x right, y down, origin at the top-left of the frame) and timed in
seconds, so a script reads like a motion designer's notes. The kit turns that into Blender objects: unlit layers
(colours come out exactly as written), a real perspective camera (a phone can flip in 3D), motion blur, and EEVEE.

The script never touches files: footage and pictures are asked for by name and the kit loads them. Only this file
uses bpy.data.images, fonts and the like.
"""
import math
import os

import bpy
from mathutils import Vector

PX = 0.01  # Blender units per frame pixel


class KitError(Exception):
    """A wrong value in the design script: reported back to the writer with its line."""


class StudioError(Exception):
    """A fault on the studio's side (footage that won't load): never handed to the writer to 'fix'."""


S = {}


# ---------- Colours ----------

NAMED = {
    'white': '#ffffff', 'black': '#000000', 'red': '#e5383b', 'green': '#2bb673', 'blue': '#2f6fec', 'yellow': '#ffd23f',
    'orange': '#ff8c32', 'purple': '#7b5cff', 'pink': '#ff5fa2', 'grey': '#8a8f98', 'gray': '#8a8f98', 'navy': '#14213d',
    'cream': '#f4efe6', 'teal': '#1fa39a', 'lime': '#b6f23a', 'gold': '#d4a72c', 'sage': '#9bb59a', 'clear': '#00000000',
}


def _lin(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def rgba(c, name='colour'):
    """'#rgb', '#rrggbb', '#rrggbbaa', a plain name or an (r, g, b[, a]) tuple of 0..1 sRGB, as linear RGBA."""
    if isinstance(c, (tuple, list)) and len(c) in (3, 4):
        r, g, b = (float(v) for v in c[:3])
        a = float(c[3]) if len(c) == 4 else 1.0
        return (_lin(r), _lin(g), _lin(b), a)
    if not isinstance(c, str):
        raise KitError('%s must be a colour like "#1a1a1a", got %r' % (name, c))
    s = NAMED.get(c.strip().lower(), c.strip())
    if s.startswith('#'):
        h = s[1:]
        if len(h) in (3, 4):
            h = ''.join(ch * 2 for ch in h)
        if len(h) in (6, 8):
            try:
                v = [int(h[i:i + 2], 16) / 255 for i in range(0, len(h), 2)]
            except ValueError:
                v = None
            if v:
                return (_lin(v[0]), _lin(v[1]), _lin(v[2]), v[3] if len(v) == 4 else 1.0)
    raise KitError('%s must be a colour like "#1a1a1a" or a plain name (%s), got %r' % (name, ', '.join(sorted(NAMED)), c))


# ---------- Time and easing ----------

def frame(t):
    """Seconds from the start to a frame number."""
    try:
        v = float(t)
    except (TypeError, ValueError):
        raise KitError('a time must be a number of seconds, got %r' % (t,))
    if not math.isfinite(v):
        raise KitError('a time must be a finite number of seconds, got %r' % (t,))
    return v * S['fps']


EASES = {
    'linear': ('LINEAR', None), 'smooth': ('BEZIER', None), 'out': ('CUBIC', 'EASE_OUT'), 'in': ('CUBIC', 'EASE_IN'),
    'inout': ('CUBIC', 'EASE_IN_OUT'), 'snap': ('EXPO', 'EASE_OUT'), 'back': ('BACK', 'EASE_OUT'),
    'bounce': ('BOUNCE', 'EASE_OUT'), 'elastic': ('ELASTIC', 'EASE_OUT'), 'hold': ('CONSTANT', None),
}


def _fcurves(idb):
    ad = idb.animation_data
    if not ad or not ad.action:
        return []
    act = ad.action
    if getattr(act, 'layers', None) is not None and len(act.layers):
        try:
            from bpy_extras import anim_utils
            bag = anim_utils.action_get_channelbag_for_slot(act, ad.action_slot)
            return list(bag.fcurves) if bag else []
        except (ImportError, AttributeError, RuntimeError) as e:
            # Easing and lifting layers both read these curves: losing them silently would change the piece.
            raise StudioError('the animation curves could not be read (%s: %s)' % (type(e).__name__, e))
    return list(getattr(act, 'fcurves', []))


def _key(idb, path, f, value=None, index=-1, ease='smooth', owner=None):
    """Sets (when value is given) and keys one property at frame f; the key's ease shapes the move that leaves it."""
    if ease not in EASES:
        raise KitError('ease must be one of %s, got %r' % (', '.join(EASES), ease))
    target = owner if owner is not None else idb
    if value is not None:
        if path.startswith('['):
            target[path[2:-2]] = value
        elif index >= 0:
            getattr(target, path)[index] = value
        else:
            setattr(target, path, value)
    target.keyframe_insert(path, index=index, frame=f)
    interp, easing = EASES[ease]
    for fc in _fcurves(idb):
        if not fc.data_path.endswith(path) or (index >= 0 and fc.array_index != index):
            continue
        for kp in fc.keyframe_points:
            if abs(kp.co.x - f) < 1e-3:
                kp.interpolation = interp
                if easing:
                    kp.easing = easing


# ---------- Materials ----------

def _render_method(mat):
    if hasattr(mat, 'surface_render_method'):
        mat.surface_render_method = 'BLENDED'
    if hasattr(mat, 'blend_method'):
        try:
            mat.blend_method = 'BLEND'
        except Exception:
            pass
    mat.use_backface_culling = True
    if hasattr(mat, 'use_backface_culling_shadow'):
        mat.use_backface_culling_shadow = True


class _Graph:
    def __init__(self, mat):
        self.t = mat.node_tree
        self.t.nodes.clear()

    def n(self, kind, x=0, **inputs):
        node = self.t.nodes.new(kind)
        node.location = (x, 0)
        for k_, v in inputs.items():
            node.inputs[k_].default_value = v
        return node

    def link(self, a, b):
        self.t.links.new(a, b)

    def mul(self, a, b, x=0):
        m = self.n('ShaderNodeMath', x)
        m.operation = 'MULTIPLY'
        for i, v in enumerate((a, b)):
            if isinstance(v, (int, float)):
                m.inputs[i].default_value = v
            else:
                self.link(v, m.inputs[i])
        return m.outputs[0]


def _material(name, obj, colour=None, tex=None, feather=False, extra=None, also=None):
    """An unlit layer material: colour (or a texture) as emission, alpha from the colour, the texture, a feathered
    edge and the layer's opacity (which includes every group it sits in)."""
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    _render_method(mat)
    g = _Graph(mat)
    out = g.n('ShaderNodeOutputMaterial', 900)
    mix = g.n('ShaderNodeMixShader', 700)
    tr = g.n('ShaderNodeBsdfTransparent', 500)
    em = g.n('ShaderNodeEmission', 500)
    em.inputs['Strength'].default_value = 1.0
    g.link(tr.outputs[0], mix.inputs[1])
    g.link(em.outputs[0], mix.inputs[2])
    g.link(mix.outputs[0], out.inputs['Surface'])
    op = g.n('ShaderNodeValue', 0)
    op.name = 'opacity'
    op.outputs[0].default_value = 1.0
    alpha = op.outputs[0]
    if tex is not None:
        col, a = tex(g)
        g.link(col, em.inputs['Color'])
        alpha = g.mul(alpha, a, 200)
    else:
        c = rgba(colour if colour is not None else '#ffffff')
        em.inputs['Color'].default_value = c
        alpha = g.mul(alpha, c[3], 200)
    if feather:
        at = g.n('ShaderNodeAttribute', 100)
        at.attribute_name = 'fa'
        alpha = g.mul(alpha, at.outputs['Fac'], 300)
    if extra:
        alpha = extra(g, em, alpha)
    g.link(alpha, mix.inputs['Fac'])
    _drive_opacity(op, obj, also)
    obj.data.materials.clear()
    obj.data.materials.append(mat)
    return mat


def _drive_opacity(value_node, obj, also=None):
    """The material's opacity = the layer's own alpha times every group's alpha above it (and above `also`, for a
    layer that follows another), as a plain driver expression, so it needs no Python at render time."""
    chain = []
    for start in (obj, also):
        o = start
        while o is not None and len(chain) < 16:
            if o not in chain:
                chain.append(o)
            o = o.parent
    fc = value_node.outputs[0].driver_add('default_value')
    d = fc.driver
    d.type = 'SCRIPTED'
    names = []
    for i, o in enumerate(chain):
        v = d.variables.new()
        v.name = 'a%d' % i
        v.type = 'SINGLE_PROP'
        v.targets[0].id_type = 'OBJECT'
        v.targets[0].id = o
        v.targets[0].data_path = '["alpha"]'
        names.append(v.name)
    d.expression = '*'.join(names)


# ---------- Meshes ----------

def _outline(w, h, r, seg=10):
    """Points around a rounded rectangle centred on 0, counter-clockwise, in units."""
    r = max(0.0, min(r, w / 2, h / 2))
    if r <= 1e-6:
        return [(-w / 2, -h / 2), (w / 2, -h / 2), (w / 2, h / 2), (-w / 2, h / 2)]
    pts = []
    corners = [(w / 2 - r, -h / 2 + r, -90), (w / 2 - r, h / 2 - r, 0), (-w / 2 + r, h / 2 - r, 90), (-w / 2 + r, -h / 2 + r, 180)]
    for cx, cy, a0 in corners:
        for i in range(seg + 1):
            a = math.radians(a0 + 90 * i / seg)
            pts.append((cx + r * math.cos(a), cy + r * math.sin(a)))
    return pts


def _flat_mesh(name, w, h, r=0.0, feather=0.0, seg=10, fade=None):
    """A flat rounded rectangle (w, h, r in units) with UVs over its box; `feather` adds a soft edge that fades to
    nothing (shadows, glows); `fade` = (top_alpha, bottom_alpha) makes a vertical gradient (shades)."""
    pts = _outline(w, h, r, seg)
    verts = [(0.0, 0.0, 0.0)] + [(x, y, 0.0) for x, y in pts]
    fa = [1.0] * len(verts)
    n = len(pts)
    faces = [(0, 1 + i, 1 + (i + 1) % n) for i in range(n)]
    if feather > 0:
        base = len(verts)
        for x, y in pts:
            ln = math.hypot(x, y) or 1.0
            # Push each edge point straight out from the nearest point of the inner (straight-sided) box.
            ix = max(-w / 2 + r, min(w / 2 - r, x))
            iy = max(-h / 2 + r, min(h / 2 - r, y))
            dx, dy = x - ix, y - iy
            dl = math.hypot(dx, dy)
            if dl < 1e-9:
                dx, dy, dl = x / ln, y / ln, 1.0
            verts.append((x + dx / dl * feather, y + dy / dl * feather, 0.0))
            fa.append(0.0)
        faces += [(1 + i, base + i, base + (i + 1) % n, 1 + (i + 1) % n) for i in range(n)]
    if fade:
        top, bottom = fade
        for i, v in enumerate(verts):
            u = (v[1] + h / 2) / h  # 0 at the bottom, 1 at the top
            fa[i] *= bottom + (top - bottom) * max(0.0, min(1.0, u))
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, [], faces)
    me.update()
    uv = me.uv_layers.new(name='UVMap')
    for poly in me.polygons:
        for li in poly.loop_indices:
            vx, vy, _ = verts[me.loops[li].vertex_index]
            uv.data[li].uv = ((vx + w / 2) / w, (vy + h / 2) / h)
    att = me.attributes.new('fa', 'FLOAT', 'POINT')
    for i, a in enumerate(fa):
        att.data[i].value = a
    return me


def _slab_mesh(name, w, h, r, d, seg=12):
    """A rounded slab (a device body) d units thick, centred on 0."""
    pts = _outline(w, h, r, seg)
    n = len(pts)
    verts = [(x, y, d / 2) for x, y in pts] + [(x, y, -d / 2) for x, y in pts] + [(0, 0, d / 2), (0, 0, -d / 2)]
    ct, cb = 2 * n, 2 * n + 1
    faces = [(ct, i, (i + 1) % n) for i in range(n)]
    faces += [(cb, n + (i + 1) % n, n + i) for i in range(n)]
    faces += [(i, n + i, n + (i + 1) % n, (i + 1) % n) for i in range(n)]
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, [], faces)
    me.update()
    return me


# ---------- Layers ----------

class Layer:
    """Something on screen. Move it with to(), bring it in with enter(), take it out with exit()."""

    def __init__(self, obj, w=0.0, h=0.0, kind='layer', parent=None):
        self.obj = obj
        self.w, self.h = w, h  # pixels
        self.kind = kind
        self.parent = parent
        self.base_scale = (1.0, 1.0)
        self.k = 1.0  # perspective correction for a root layer that sits in front of the frame plane
        obj['alpha'] = 1.0
        S['layers'].append(self)

    # Where the layer sits, in its parent's pixels.
    def _space(self):
        return self.parent.space() if self.parent is not None else (S['W'], S['H'])

    def _xy(self, x, y):
        pw, ph = self._space()
        return ((float(x) - pw / 2) * PX * self.k, (ph / 2 - float(y)) * PX * self.k)

    def place(self, x, y, depth=None):
        if depth is not None:
            self.obj.location.z = float(depth) * PX
            if self.obj.parent is None:
                # A layer in front of the frame plane is drawn a little smaller and closer to the middle, so it lands
                # exactly where the script put it: depth only decides what draws on top.
                k = (S['dist'] - self.obj.location.z) / S['dist']
                r = k / self.k
                self.k = k
                self.base_scale = (self.base_scale[0] * r, self.base_scale[1] * r)
                self.obj.scale = (self.obj.scale.x * r, self.obj.scale.y * r, self.obj.scale.z * r)
        bx, by = self._xy(x, y)
        self.obj.location.x, self.obj.location.y = bx, by
        self.x, self.y = float(x), float(y)
        return self

    def _state(self):
        o = self.obj
        return {'x': self.x, 'y': self.y, 'scale': o.scale.x / self.base_scale[0], 'sx': o.scale.x / self.base_scale[0],
                'sy': o.scale.y / self.base_scale[1], 'rot': -math.degrees(o.rotation_euler.z),
                'turn': math.degrees(o.rotation_euler.y), 'tilt': math.degrees(o.rotation_euler.x),
                'opacity': float(o['alpha']), 'depth': o.location.z / PX}

    def _apply(self, f, ease, vals):
        o = self.obj
        for k_, v in vals.items():
            if v is None:
                continue
            try:
                v = float(v)
            except (TypeError, ValueError):
                raise KitError('%s must be a number, got %r' % (k_, v))
            if k_ == 'x':
                self.x = v
                _key(o, 'location', f, self._xy(v, self.y)[0], 0, ease)
            elif k_ == 'y':
                self.y = v
                _key(o, 'location', f, self._xy(self.x, v)[1], 1, ease)
            elif k_ == 'depth':
                _key(o, 'location', f, v * PX, 2, ease)
            elif k_ == 'scale':
                _key(o, 'scale', f, v * self.base_scale[0], 0, ease)
                _key(o, 'scale', f, v * self.base_scale[1], 1, ease)
                _key(o, 'scale', f, v * self.base_scale[0], 2, ease)
            elif k_ == 'sx':
                _key(o, 'scale', f, v * self.base_scale[0], 0, ease)
            elif k_ == 'sy':
                _key(o, 'scale', f, v * self.base_scale[1], 1, ease)
            elif k_ == 'rot':
                _key(o, 'rotation_euler', f, -math.radians(v), 2, ease)
            elif k_ == 'turn':
                _key(o, 'rotation_euler', f, math.radians(v), 1, ease)
            elif k_ == 'tilt':
                _key(o, 'rotation_euler', f, math.radians(v), 0, ease)
            elif k_ == 'opacity':
                _key(o, '["alpha"]', f, max(0.0, min(1.0, v)), -1, 'linear' if ease == 'smooth' else ease)
            else:
                raise KitError('a layer can move x, y, scale, sx, sy, rot, turn, tilt, opacity or depth, not %r' % k_)

    def _hold(self, f, vals):
        """A jump at frame f: what the layer was doing just before is kept up to f, then these values hold. (One key
        alone would hold its value for the whole piece, before f too.)"""
        if f >= 1:
            S['scene'].frame_set(int(round(f)) - 1)
            st = self._state()
            self._apply(f - 1, 'hold', {k_: st[k_] for k_ in vals})
            S['scene'].frame_set(0)
        self._apply(f, 'hold', vals)

    def set(self, t, **vals):
        """Jump to these values at time t (no move)."""
        self._hold(frame(t), vals)
        return self

    def to(self, t, dur=0.5, ease='smooth', **vals):
        """Move from what the layer is doing at time t to these values at t + dur."""
        if not vals:
            raise KitError('to() needs at least one value to move, such as x=, y=, scale= or opacity=')
        f0, f1 = frame(t), frame(t + max(0.0, float(dur)))
        S['scene'].frame_set(int(round(f0)))
        st = self._state()
        self._apply(f0, ease, {k_: st[k_] for k_ in vals})
        self._apply(f1, ease, vals)
        S['scene'].frame_set(0)
        return self

    def enter(self, kind='fade', t=0.0, dur=0.5, dist=60):
        """Come in at time t: fade, rise, drop, pop, zoom, slide_left (from the right), slide_right, flip or spin."""
        return self._move(kind, t, dur, dist, True)

    def exit(self, kind='fade', t=0.0, dur=0.4, dist=60):
        """Leave at time t, the reverse of enter()."""
        return self._move(kind, t, dur, dist, False)

    def _move(self, kind, t, dur, dist, entering):
        kinds = {
            'fade': {}, 'rise': {'y': dist}, 'drop': {'y': -dist}, 'slide_left': {'x': dist * 2}, 'slide_right': {'x': -dist * 2},
            'pop': {'scale': 0.6}, 'zoom': {'scale': 1.18}, 'flip': {'turn': 90}, 'spin': {'rot': -120, 'scale': 0.4},
        }
        if kind not in kinds:
            raise KitError('enter/exit kind must be one of %s, got %r' % (', '.join(kinds), kind))
        f0, f1 = frame(t), frame(t + max(1.0 / S['fps'], float(dur)))
        S['scene'].frame_set(int(round(f0 if not entering else f1)))
        home = self._state()
        S['scene'].frame_set(0)
        off = {}
        for k_, v in kinds[kind].items():
            off[k_] = home[k_] + v if k_ in ('x', 'y', 'rot', 'turn') else home[k_] * v
        a, b = ({**off, 'opacity': 0.0}, {**{k_: home[k_] for k_ in off}, 'opacity': home['opacity'] or 1.0})
        if not entering:
            a, b = b, a
        ease = ('back' if kind in ('pop', 'spin') else 'snap') if entering else 'in'
        self._apply(f0, ease, a)
        self._apply(f1, ease, b)
        if entering:
            self._apply(0, 'hold', {'opacity': 0.0}) if f0 > 0.5 else None
        return self

    def show(self, t0, t1=None):
        """Visible only from t0 (to t1), with no move."""
        f0 = frame(t0)
        if f0 > 0.5:
            self._apply(0, 'hold', {'opacity': 0.0})
            self._apply(f0, 'hold', {'opacity': 1.0})
        if t1 is not None:
            self._hold(frame(t1), {'opacity': 0.0})
        return self

    def hide(self, t):
        self._hold(frame(t), {'opacity': 0.0})
        return self


class Group(Layer):
    """Layers that move together. Children are placed in the group's own pixels (top-left = 0, 0)."""

    def __init__(self, x, y, w, h, parent=None, name='group', px_scale=1.0):
        e = bpy.data.objects.new(name, None)
        S['col'].objects.link(e)
        super().__init__(e, w, h, 'group', parent)
        if parent is not None:
            e.parent = parent.obj
        e.scale = (px_scale, px_scale, px_scale)
        self.base_scale = (px_scale, px_scale)
        self.order = 0
        self.place(x, y, _next_depth(parent))

    def space(self):
        return (self.w, self.h)


def _next_depth(parent):
    """Each new layer sits a hair in front of the one before, so later layers draw on top."""
    if parent is not None:
        parent.order += 1
        return parent.order * 0.2
    S['order'] += 1
    return S['front'] + S['order'] * 0.2


def _parent(parent):
    if parent is None:
        return None
    if isinstance(parent, Device):
        return parent.screen
    if not isinstance(parent, Group):
        raise KitError('parent must be a group, a device or a device page')
    return parent


def _obj(name, data, parent):
    o = bpy.data.objects.new(name, data)
    S['col'].objects.link(o)
    if parent is not None:
        o.parent = parent.obj
    return o


def _name(kind):
    S['n'] = S.get('n', 0) + 1
    return '%s_%03d' % (kind, S['n'])


# ---------- Public: frame ----------

def background(top='#0d0d0f', bottom=None):
    """The colour behind everything (two colours make a vertical gradient)."""
    w = S['scene'].world
    nt = w.node_tree
    nt.nodes.clear()
    out = nt.nodes.new('ShaderNodeOutputWorld')
    bg = nt.nodes.new('ShaderNodeBackground')
    bg.inputs['Strength'].default_value = 1.0
    nt.links.new(bg.outputs[0], out.inputs[0])
    if bottom is None:
        bg.inputs['Color'].default_value = rgba(top)
        return
    tc = nt.nodes.new('ShaderNodeTexCoord')
    sep = nt.nodes.new('ShaderNodeSeparateXYZ')
    ramp = nt.nodes.new('ShaderNodeValToRGB')
    ramp.color_ramp.elements[0].color = rgba(bottom)
    ramp.color_ramp.elements[1].color = rgba(top)
    nt.links.new(tc.outputs['Window'], sep.inputs[0])
    nt.links.new(sep.outputs['Y'], ramp.inputs[0])
    nt.links.new(ramp.outputs[0], bg.inputs['Color'])


def group(x=None, y=None, w=None, h=None, parent=None):
    """An empty group centred at (x, y), w by h pixels; put layers in it with parent=."""
    p = _parent(parent)
    pw, ph = p.space() if p else (S['W'], S['H'])
    return Group(pw / 2 if x is None else x, ph / 2 if y is None else y, w or pw, h or ph, p, _name('group'))


def rect(x, y, w, h, color='#ffffff', radius=0, parent=None, shadow=0):
    """A rounded rectangle centred at (x, y). shadow= blur in pixels adds a soft drop shadow under it."""
    p = _parent(parent)
    if shadow:
        _shadow(x, y + shadow * 0.35, w, h, radius, shadow, p)
    me = _flat_mesh(_name('rect'), w * PX, h * PX, radius * PX)
    o = _obj(me.name, me, p)
    L = Layer(o, w, h, 'rect', p).place(x, y, _next_depth(p))
    _material(me.name, o, color, feather=False)
    return L


def _shadow(x, y, w, h, radius, blur, p, strength=0.35, follow=None):
    me = _flat_mesh(_name('shadow'), w * PX, h * PX, radius * PX, feather=blur * PX)
    o = _obj(me.name, me, p)
    L = Layer(o, w, h, 'shadow', p).place(x, y, _next_depth(p))
    _material(me.name, o, (0, 0, 0, strength), feather=True, also=follow.obj if follow else None)
    if follow is not None:
        # Moves and scales with `follow` (keeping its own offset), fades with it, never turns with it.
        c = o.constraints.new('COPY_LOCATION')
        c.target = follow.obj
        c.use_offset = True
        c.use_z = False
        o.location.x -= follow.obj.location.x
        o.location.y -= follow.obj.location.y
        cs = o.constraints.new('COPY_SCALE')
        cs.target = follow.obj
    return L


def circle(x, y, r, color='#ffffff', parent=None, ring=0):
    """A circle of radius r centred at (x, y); ring= draws only an outline that many pixels thick."""
    p = _parent(parent)
    if ring:
        g = group(x, y, 2 * r, 2 * r, p)
        steps = 64
        me = bpy.data.meshes.new(_name('ring'))
        ro, ri = r * PX, max(0.0, r - ring) * PX
        verts = [(ro * math.cos(2 * math.pi * i / steps), ro * math.sin(2 * math.pi * i / steps), 0) for i in range(steps)]
        verts += [(ri * math.cos(2 * math.pi * i / steps), ri * math.sin(2 * math.pi * i / steps), 0) for i in range(steps)]
        faces = [(i, (i + 1) % steps, steps + (i + 1) % steps, steps + i) for i in range(steps)]
        me.from_pydata(verts, [], faces)
        me.update()
        o = _obj(me.name, me, g)
        Layer(o, 2 * r, 2 * r, 'ring', g).place(r, r, 0.1)
        _material(me.name, o, color)
        return g
    me = _flat_mesh(_name('circle'), 2 * r * PX, 2 * r * PX, r * PX, seg=24)
    o = _obj(me.name, me, p)
    L = Layer(o, 2 * r, 2 * r, 'circle', p).place(x, y, _next_depth(p))
    _material(me.name, o, color)
    return L


def shade(where='bottom', strength=0.65, size=0.5, color='#000000'):
    """A dark gradient over the whole frame so words stay readable on footage: where = bottom, top or full."""
    if where not in ('bottom', 'top', 'full'):
        raise KitError('shade where must be bottom, top or full')
    W, H = S['W'], S['H']
    h = H if where == 'full' else H * max(0.1, min(1.0, float(size)))
    y = H / 2 if where == 'full' else (H - h / 2 if where == 'bottom' else h / 2)
    fade = (strength, strength) if where == 'full' else ((0.0, strength) if where == 'bottom' else (strength, 0.0))
    me = _flat_mesh(_name('shade'), W * 1.6 * PX, h * PX, 0, fade=fade)
    o = _obj(me.name, me, None)
    L = Layer(o, W * 1.6, h, 'shade', None).place(W / 2, y, _next_depth(None))
    _material(me.name, o, color, feather=True)
    return L


# ---------- Public: words ----------

def _font():
    if 'font' not in S:
        path = os.path.join(bpy.utils.system_resource('DATAFILES', path='fonts'), 'Inter.woff2')
        try:
            S['font'] = bpy.data.fonts.load(path, check_existing=True)
        except Exception:
            S['font'] = None  # Blender's built-in font
    return S['font']


ALIGN = {'left': 'LEFT', 'center': 'CENTER', 'right': 'RIGHT'}


def text(words, x, y, size=72, color='#ffffff', weight=600, align='center', width=None, parent=None, spacing=0.0,
         leading=1.1):
    """Words centred (or left/right aligned) on (x, y), size in pixels (cap height is about 0.7 of it), weight 300..900,
    width= wraps lines at that many pixels."""
    if not isinstance(words, str) or not words.strip():
        raise KitError('text() needs some words')
    if align not in ALIGN:
        raise KitError('align must be left, center or right')
    p = _parent(parent)
    cu = bpy.data.curves.new(_name('text'), 'FONT')
    cu.body = words
    f = _font()
    if f:
        cu.font = f
    cu.size = float(size) * PX
    cu.align_x = ALIGN[align]
    cu.align_y = 'CENTER'
    cu.space_line = float(leading)
    cu.space_character = 1.0 + float(spacing)
    w8 = max(100.0, min(900.0, float(weight)))
    cu.offset = (w8 - 400.0) / 500.0 * 0.03 * float(size) * PX
    if width:
        box = cu.text_boxes[0]
        box.width = float(width) * PX
        box.x = {'LEFT': 0.0, 'CENTER': -float(width) * PX / 2, 'RIGHT': -float(width) * PX}[ALIGN[align]]
    o = _obj(cu.name, cu, p)
    L = Layer(o, width or 0, size, 'text', p).place(x, y, _next_depth(p))
    _material(cu.name, o, color)
    L.words = words
    return L


def words(line, x, y, size=72, t=0.0, every=0.08, kind='rise', color='#ffffff', weight=700, align='center', width=None,
          parent=None, dur=0.45, accent=None, accent_color=None):
    """A line that comes in word by word from time t (kinetic type). accent= a word (or list) drawn in accent_color."""
    if not isinstance(line, str) or not line.split():
        raise KitError('words() needs some words')
    p = _parent(parent)
    g = Group(x, y, width or S['W'], size * 3, p, _name('words'))
    accents = {a.lower() for a in ([accent] if isinstance(accent, str) else (accent or []))}
    pieces = []
    for wd in line.split():
        c = accent_color if accent_color and wd.strip('.,!?:;').lower() in accents else color
        L = text(wd, 0, 0, size, c, weight, 'left', None, g)
        pieces.append(L)
    bpy.context.view_layer.update()
    gap = size * 0.28
    maxw = float(width or S['W'] * 0.86)
    lines, cur, cw = [], [], 0.0
    for L in pieces:
        w_ = L.obj.dimensions.x / PX
        L.w = w_
        if cur and cw + gap + w_ > maxw:
            lines.append((cur, cw))
            cur, cw = [], 0.0
        cw = cw + (gap if cur else 0) + w_
        cur.append(L)
    if cur:
        lines.append((cur, cw))
    lh = size * 1.12
    total = lh * len(lines)
    gw = g.w
    for li, (row, rw) in enumerate(lines):
        start = {'left': 0.0, 'center': (gw - rw) / 2, 'right': gw - rw}[align]
        yy = g.h / 2 - total / 2 + lh * (li + 0.5)
        xx = start
        for L in row:
            L.place(xx, yy)
            xx += L.w + gap
    for i, L in enumerate(pieces):
        L.enter(kind, t + i * every, dur, dist=size * 0.5)
    g.pieces = pieces
    return g


def counter(x, y, values, times, size=96, color='#ffffff', weight=800, parent=None, prefix='', suffix=''):
    """A number that rolls from one value to the next: values[i] shows from times[i]."""
    if not values or len(values) != len(times):
        raise KitError('counter() needs values and times of the same length')
    p = _parent(parent)
    g = Group(x, y, size * 6, size * 2, p, _name('counter'))
    for i, v in enumerate(values):
        L = text('%s%s%s' % (prefix, v, suffix), g.w / 2, g.h / 2, size, color, weight, 'center', None, g)
        if i == 0:
            if times[0] > 0:
                L.enter('rise', times[0], 0.3, dist=size * 0.6)
        else:
            L.enter('rise', times[i], 0.28, dist=size * 0.6)
        if i + 1 < len(values):
            L.exit('rise', times[i + 1], 0.24, dist=-size * 0.6)
    return g


def check(x, y, size=80, t=0.0, color='#ffffff', circle_color=None, dur=0.35, parent=None, stroke=None):
    """A checkmark drawn on at time t, in a circle that pops in (circle_color=None for no circle)."""
    p = _parent(parent)
    g = Group(x, y, size, size, p, _name('check'))
    if circle_color:
        c = circle(size / 2, size / 2, size / 2, circle_color, g)
        c.enter('pop', t, 0.3)
    cu = bpy.data.curves.new(_name('tick'), 'CURVE')
    cu.dimensions = '3D'
    sp = cu.splines.new('POLY')
    pts = [(-0.26, 0.0), (-0.07, -0.19), (0.28, 0.2)]
    sp.points.add(len(pts) - 1)
    for i, (px_, py_) in enumerate(pts):
        sp.points[i].co = (px_ * size * PX, py_ * size * PX, 0, 1)
    cu.bevel_depth = (stroke or size * 0.085) * PX
    cu.bevel_resolution = 4
    cu.use_fill_caps = True
    cu.bevel_factor_mapping_end = 'SPLINE'
    o = _obj(cu.name, cu, g)
    L = Layer(o, size, size, 'tick', g).place(size / 2, size / 2, 0.6)
    _material(cu.name, o, color)
    f0, f1 = frame(t + (0.1 if circle_color else 0.0)), frame(t + dur + (0.1 if circle_color else 0.0))
    _key(cu, 'bevel_factor_end', f0, 0.0, -1, 'out')
    _key(cu, 'bevel_factor_end', f1, 1.0, -1, 'out')
    if f0 > 0.5:
        L.show(t)
    S['cues'].append({'t': round(t + (0.1 if circle_color else 0.0), 3), 'what': 'check'})
    return g


# ---------- Public: pictures and footage ----------

def _asset(name, want=None):
    a = S['assets'].get(name)
    if not a:
        raise KitError('there is no picture or clip called %r; use one of: %s' % (name, ', '.join(sorted(S['assets'])) or '(none were given)'))
    if want and a['kind'] != want:
        raise KitError('%r is a %s, not a %s' % (name, a['kind'], want))
    if 'image' not in a:
        try:
            img = bpy.data.images.load(a['path'], check_existing=True)
        except RuntimeError as e:
            raise StudioError('the %s %r could not be loaded (%s)' % ('clip' if a['kind'] == 'video' else 'picture', name, str(e)[:200]))
        if a['kind'] == 'video':
            img.source = 'MOVIE'
        img.colorspace_settings.name = 'sRGB'
        a['image'] = img
    return a


def _texture(a, rect_aspect, start_frame=0, trim=0.0, loop=True, window=False, focus=(0.5, 0.5), push=1.0, lifetime=None,
             bright=1.0, sat=1.0):
    def build(g):
        tc = g.n('ShaderNodeTexCoord', -800)
        mp = g.n('ShaderNodeMapping', -600)
        g.link(tc.outputs['Window' if window else 'UV'], mp.inputs['Vector'])
        aspect = (S['W'] / S['H']) if window else rect_aspect
        fa = a['w'] / max(1.0, a['h'])
        sx, sy = (aspect / fa, 1.0) if fa > aspect else (1.0, fa / aspect)
        fx, fy = focus
        mp.inputs['Scale'].default_value = (sx, sy, 1.0)
        # Shift so the chosen focus point stays where it is in the crop, clamped so the crop stays inside the clip.
        lx = min(max(fx - sx / 2, 0.0), 1.0 - sx)
        ly = min(max((1 - fy) - sy / 2, 0.0), 1.0 - sy)
        mp.inputs['Location'].default_value = (lx, ly, 0.0)
        if push and abs(push - 1.0) > 1e-3 and lifetime:
            # A slow push into the clip over its life: shrink the crop around its centre.
            f0, f1 = lifetime
            for f, k_ in ((f0, 1.0), (f1, 1.0 / push)):
                mp.inputs['Scale'].default_value = (sx * k_, sy * k_, 1.0)
                mp.inputs['Location'].default_value = (lx + sx * (1 - k_) / 2, ly + sy * (1 - k_) / 2, 0.0)
                mp.inputs['Scale'].keyframe_insert('default_value', frame=f)
                mp.inputs['Location'].keyframe_insert('default_value', frame=f)
        im = g.n('ShaderNodeTexImage', -400)
        im.image = a['image']
        im.extension = 'EXTEND'
        if a['kind'] == 'video':
            u = im.image_user
            u.frame_start = int(start_frame)
            u.frame_offset = int(round(trim * S['fps']))
            u.frame_duration = max(1, int(a['frames']) - int(round(trim * S['fps'])))
            u.use_auto_refresh = True
            u.use_cyclic = bool(loop)
        g.link(mp.outputs[0], im.inputs['Vector'])
        col = im.outputs['Color']
        if abs(bright - 1.0) > 1e-3 or abs(sat - 1.0) > 1e-3:
            hsv = g.n('ShaderNodeHueSaturation', -200)
            hsv.inputs['Saturation'].default_value = sat
            hsv.inputs['Value'].default_value = bright
            g.link(col, hsv.inputs['Color'])
            col = hsv.outputs[0]
        return col, im.outputs['Alpha']
    return build


def footage(name, x=None, y=None, w=None, h=None, t=0.0, trim=0.0, radius=0, parent=None, window=False, shape='rect',
            focus=(0.5, 0.5), push=1.06, until=None, bright=1.0, sat=1.0, loop=True):
    """A clip (or picture) filling a w x h box centred at (x, y), cropped to fill it (no bars). It starts playing at
    time t, trim seconds in. Leave the box out to fill the frame. window=True shows the clip as if it filled the whole
    frame, seen through this shape (a circle or a moving rect reveals the next clip). push= a slow push-in over its life;
    focus= the point of the clip to keep in the crop (0..1, 0..1 from the top-left); bright= and sat= grade it."""
    a = _asset(name)
    p = _parent(parent)
    pw, ph = p.space() if p else (S['W'], S['H'])
    w = float(w if w is not None else pw)
    h = float(h if h is not None else ph)
    x = pw / 2 if x is None else x
    y = ph / 2 if y is None else y
    if shape not in ('rect', 'circle'):
        raise KitError('footage shape must be rect or circle')
    r = min(w, h) / 2 if shape == 'circle' else radius
    me = _flat_mesh(_name('footage'), w * PX, h * PX, r * PX, seg=24 if shape == 'circle' else 10)
    o = _obj(me.name, me, p)
    L = Layer(o, w, h, 'footage', p).place(x, y, _next_depth(p))
    L.window = window
    L.dim = bright <= 0.6  # darkened for words on top: a backing in itself
    f0 = frame(t)
    f1 = frame(until) if until is not None else S['frames']
    _material(me.name, o, tex=_texture(a, w / h, int(round(f0)), float(trim), loop, window, focus, push, (f0, f1), bright, sat))
    if f0 > 0.5:
        L.show(t)
    if until is not None:
        L.hide(until)
    L.asset = name
    return L


def picture(name, x, y, w=None, h=None, radius=0, parent=None, shadow=0):
    """A picture (a logo, an app icon, a screenshot) at (x, y), w or h in pixels (the other keeps its shape)."""
    a = _asset(name, 'image')
    p = _parent(parent)
    fa = a['w'] / max(1.0, a['h'])
    if w is None and h is None:
        w = min(a['w'], S['W'] * 0.5)
    if w is None:
        w = float(h) * fa
    if h is None:
        h = float(w) / fa
    if shadow:
        _shadow(x, y + shadow * 0.35, w, h, radius, shadow, p)
    me = _flat_mesh(_name('picture'), w * PX, h * PX, radius * PX)
    o = _obj(me.name, me, p)
    L = Layer(o, w, h, 'picture', p).place(x, y, _next_depth(p))
    _material(me.name, o, tex=_texture(a, w / h, push=1.0))
    L.asset = name
    return L


def reveal(name, kind='circle', t=0.0, dur=0.6, x=None, y=None, angle=-25, trim=0.0, push=1.06, bright=1.0, sat=1.0):
    """Brings in the clip `name` over everything before it: kind circle (grows from (x, y)), wipe (a diagonal edge at
    `angle` degrees sweeping left to right), or iris (a rounded box opening from the middle). From t + dur it simply
    fills the frame."""
    W, H = S['W'], S['H']
    x = W / 2 if x is None else x
    y = H / 2 if y is None else y
    if kind == 'circle':
        far = max(math.hypot(x - cx, y - cy) for cx in (0, W) for cy in (0, H)) * 1.05
        L = footage(name, x, y, 40, 40, t=t, trim=trim, window=True, shape='circle', push=push, bright=bright, sat=sat)
        L.set(t, scale=0.02)
        L.to(t, dur, 'in' if dur < 0.3 else 'inout', scale=far / 20)
    elif kind == 'wipe':
        d = math.hypot(W, H) * 1.2
        L = footage(name, -d / 2, H / 2, d, d, t=t, trim=trim, window=True, push=push, bright=bright, sat=sat)
        L.set(t, rot=angle)
        L.to(t, dur, 'inout', x=W / 2)
    elif kind == 'iris':
        L = footage(name, x, y, W, H, t=t, trim=trim, window=True, radius=min(W, H) * 0.08, push=push, bright=bright, sat=sat)
        L.set(t, sx=0.05, sy=0.02)
        L.to(t, dur, 'snap', sx=1.02, sy=1.02)
    else:
        raise KitError('reveal kind must be circle, wipe or iris')
    # Once the clip fills the frame, everything under it is gone for good: hidden, so it costs nothing to draw and the
    # checks don't count it.
    for other in S['layers']:
        if other is not L and other.parent is None and other.obj.parent is None and other.obj.location.z < L.obj.location.z:
            other.hide(t + dur + 1.0 / S['fps'])
    S['cues'].append({'t': round(t, 3), 'what': 'reveal'})
    return L


# ---------- Public: devices ----------

class Device(Group):
    """A phone. Put layers on its screen with parent=phone (or a page); flip it with flip()."""

    def __init__(self, x, y, height, body, screen, parent):
        w = height / 2.06
        super().__init__(x, y, w, height, parent, _name('phone'))
        d = w * 0.085
        r = w * 0.16
        bez = w * 0.035
        self.d = d
        # The shadow stays on the ground: it follows the phone around but doesn't turn over with it.
        sh = _shadow(x, y + height * 0.03, w * 0.92, height * 0.96, r, height * 0.06, parent, 0.45, follow=self)
        sh.obj.location.z -= d * PX * 2
        me = _slab_mesh(_name('body'), w * PX, height * PX, r * PX, d * PX)
        o = _obj(me.name, me, self)
        body_layer = Layer(o, w, height, 'body', self).place(w / 2, height / 2, 0)

        def rim(g, em, alpha):
            lw = g.n('ShaderNodeLayerWeight', 100)
            lw.inputs['Blend'].default_value = 0.35
            ramp = g.n('ShaderNodeValToRGB', 300)
            c = rgba(body)
            ramp.color_ramp.elements[0].color = c
            ramp.color_ramp.elements[1].color = tuple(min(1.0, v * 3.2 + 0.08) for v in c[:3]) + (1.0,)
            g.link(lw.outputs['Facing'], ramp.inputs[0])
            g.link(ramp.outputs[0], em.inputs['Color'])
            return alpha
        _material(me.name, o, body, extra=rim)
        self.body = body_layer
        sw, shh = w - 2 * bez, height - 2 * bez
        self.sr = r - bez
        self.pts = (390.0, 390.0 * shh / sw)  # the screen in points, like a real phone
        self.scale_pts = sw / 390.0
        self.pages = []
        self.side = 1
        self.turned = 0.0
        self.screen = self._page(screen, 1)
        self.sw, self.sh = self.pts
        # Everything made after the phone draws in front of its glass (objects draw in order of how near they are).
        if parent is None:
            S['front'] = max(S['front'], self.obj.location.z / PX + d / 2 + 12.0)
            self.front = S['front']
            self.index = len(S['layers'])
            S.setdefault('devices', []).append(self)

    def _page(self, color, side):
        sw_pts, sh_pts = self.pts
        g = Group(self.w / 2, self.h / 2, sw_pts, sh_pts, self, _name('page'), self.scale_pts)
        g.obj.location.z = side * (self.d / 2 + 0.6) * PX
        if side < 0:
            g.obj.rotation_euler.y = math.pi
        g.order = 0
        rect(sw_pts / 2, sh_pts / 2, sw_pts, sh_pts, color, self.sr / self.scale_pts, g).chrome = True
        island = rect(sw_pts / 2, 22, 120, 34, '#000000', 17, g)
        island.chrome = True
        island.obj.location.z += 6 * PX
        g.island = island
        self.pages.append(g)
        return g

    def flip(self, t, dur=0.7, color='#ffffff'):
        """Turns the phone over at time t to a new page (returned) in `color`; put the new page's layers on it."""
        self.side = -self.side
        page = self._page(color, self.side)
        old = self.screen
        self.turned += 180.0
        self.to(t, dur, 'smooth', turn=self.turned)
        page.show(t + dur * 0.3)
        old.hide(t + dur * 0.75)
        self.screen = page
        S['cues'].append({'t': round(t + dur * 0.5, 3), 'what': 'flip'})
        return page

    def sheen(self, t, dur=0.6, strength=0.35):
        """A band of light sweeping across the glass at time t."""
        sw_pts, sh_pts = self.pts
        page = self.screen
        L = rect(sw_pts / 2, sh_pts / 2, sw_pts, sh_pts, '#ffffff', self.sr / self.scale_pts, page)
        L.chrome = True
        L.obj.location.z += 8 * PX
        mat = L.obj.data.materials[0]
        g = _Graph.__new__(_Graph)
        g.t = mat.node_tree
        nodes = g.t.nodes
        mix = next(n for n in nodes if n.bl_idname == 'ShaderNodeMixShader')
        src = mix.inputs['Fac'].links[0].from_socket
        tc = g.n('ShaderNodeTexCoord', -400)
        sep = g.n('ShaderNodeSeparateXYZ', -300)
        g.link(tc.outputs['UV'], sep.inputs[0])
        add = g.n('ShaderNodeMath', -200)
        add.operation = 'ADD'
        g.link(sep.outputs['X'], add.inputs[0])
        g.link(sep.outputs['Y'], add.inputs[1])
        pos = g.n('ShaderNodeValue', -200)
        pos.name = 'sheen'
        sub = g.n('ShaderNodeMath', -100)
        sub.operation = 'SUBTRACT'
        g.link(add.outputs[0], sub.inputs[0])
        g.link(pos.outputs[0], sub.inputs[1])
        ab = g.n('ShaderNodeMath', 0)
        ab.operation = 'ABSOLUTE'
        g.link(sub.outputs[0], ab.inputs[0])
        band = g.n('ShaderNodeMapRange', 100)
        band.inputs['From Min'].default_value = 0.0
        band.inputs['From Max'].default_value = 0.22
        band.inputs['To Min'].default_value = strength
        band.inputs['To Max'].default_value = 0.0
        g.link(ab.outputs[0], band.inputs['Value'])
        m = g.mul(src, band.outputs[0], 600)
        g.link(m, mix.inputs['Fac'])
        sock = pos.outputs[0]
        for f, v in ((frame(t) - 1, -0.5), (frame(t), -0.5), (frame(t + dur), 2.5)):
            sock.default_value = v
            sock.keyframe_insert('default_value', frame=f)
        return L


def phone(x=None, y=None, height=None, body='#16171a', screen='#ffffff', parent=None):
    """A phone centred at (x, y), `height` pixels tall. Its screen is 390 points wide (phone.sw by phone.sh): place
    layers on it in those points with parent=phone. Move it like any layer (turn= and tilt= tip it in 3D)."""
    W, H = S['W'], S['H']
    p = _parent(parent)
    return Device(W / 2 if x is None else x, H / 2 if y is None else y, float(height or min(H * 0.62, W * 1.3)), body, screen, p)


# ---------- Public: camera, sound cues ----------

def camera(t, dur=1.0, ease='smooth', x=None, y=None, zoom=None, roll=None, orbit=None, tilt=None):
    """Moves the camera from what it's doing at t to these values at t + dur: x, y = the frame point it looks at,
    zoom (1 = the whole frame, 2 = twice as close), roll (degrees), orbit/tilt (degrees around the look point)."""
    rig, cam = S['rig'], S['cam']
    f0, f1 = frame(t), frame(t + max(0.0, float(dur)))
    S['scene'].frame_set(int(round(f0)))
    now = {'x': rig.location.x / PX + S['W'] / 2, 'y': S['H'] / 2 - rig.location.y / PX, 'zoom': cam.data.lens / 50.0,
           'roll': -math.degrees(cam.rotation_euler.z), 'orbit': math.degrees(rig.rotation_euler.y),
           'tilt': math.degrees(rig.rotation_euler.x)}
    S['scene'].frame_set(0)
    want = {k_: v for k_, v in (('x', x), ('y', y), ('zoom', zoom), ('roll', roll), ('orbit', orbit), ('tilt', tilt)) if v is not None}
    if not want:
        raise KitError('camera() needs x, y, zoom, roll, orbit or tilt')
    for f, vals, e in ((f0, {k_: now[k_] for k_ in want}, ease), (f1, want, ease)):
        for k_, v in vals.items():
            v = float(v)
            if k_ == 'x':
                _key(rig, 'location', f, (v - S['W'] / 2) * PX, 0, e)
            elif k_ == 'y':
                _key(rig, 'location', f, (S['H'] / 2 - v) * PX, 1, e)
            elif k_ == 'zoom':
                if v <= 0.05:
                    raise KitError('zoom must be above 0.05')
                # A zoom of the lens, not a move of the camera: layers in front of the frame plane keep their places.
                _key(cam.data, 'lens', f, 50.0 * v, -1, e)
            elif k_ == 'roll':
                _key(cam, 'rotation_euler', f, -math.radians(v), 2, e)
            elif k_ == 'orbit':
                _key(rig, 'rotation_euler', f, math.radians(v), 1, e)
            elif k_ == 'tilt':
                _key(rig, 'rotation_euler', f, math.radians(v), 0, e)


def shake(t0, t1, amount=6.0):
    """A hand-held wobble of about `amount` pixels between t0 and t1."""
    rig = S['rig']
    f0, f1 = frame(t0), frame(t1)
    for axis in (0, 1):
        _key(rig, 'location', f0, None, axis, 'smooth')
    for fc in _fcurves(rig):
        if fc.data_path == 'location' and fc.array_index in (0, 1):
            m = fc.modifiers.new('NOISE')
            m.scale = S['fps'] * 0.35
            m.strength = float(amount) * PX * 2
            m.phase = 7.0 * (fc.array_index + 1)
            m.use_restricted_range = True
            m.frame_start, m.frame_end = f0, f1
            m.blend_in = m.blend_out = min(6.0, (f1 - f0) / 4)


SOUNDS = ('whoosh', 'riser', 'boom', 'punch', 'drop', 'pop', 'ding', 'glitch')


def sound(name, t):
    """A sound effect at time t (whoosh, riser, boom, punch, drop, pop, ding, glitch); the studio mixes it in."""
    if name not in SOUNDS:
        raise KitError('sound must be one of %s' % ', '.join(SOUNDS))
    frame(t)  # a time it can place, or the writer hears why
    S['cues'].append({'t': round(float(t), 3), 'what': 'sound', 'sound': name})


# ---------- Runner hooks ----------

class _Env:
    """What the script sees as `k`."""


def _env():
    e = _Env()
    for name in ('background', 'group', 'rect', 'circle', 'shade', 'text', 'words', 'counter', 'check', 'footage',
                 'picture', 'reveal', 'phone', 'camera', 'shake', 'sound', 'frame', 'rgba'):
        setattr(e, name, globals()[name])
    e.W, e.H, e.FPS, e.SECONDS = S['W'], S['H'], S['fps'], S['seconds']
    return e


def _engine():
    ids = [i.identifier for i in bpy.types.RenderSettings.bl_rna.properties['engine'].enum_items]
    return 'BLENDER_EEVEE_NEXT' if 'BLENDER_EEVEE_NEXT' in ids else 'BLENDER_EEVEE'


def _begin(job):
    for o in list(bpy.data.objects):
        bpy.data.objects.remove(o, do_unlink=True)
    scn = bpy.context.scene
    W, H = int(job['width']), int(job['height'])
    fps = int(job['fps'])
    seconds = float(job['seconds'])
    S.clear()
    S.update({'job': job, 'scene': scn, 'W': W, 'H': H, 'fps': fps, 'seconds': seconds,
              'frames': int(round(seconds * fps)), 'layers': [], 'order': 0, 'front': 0.0, 'cues': [], 'col': scn.collection})
    assets = {}
    for name, a in (job.get('assets') or {}).items():
        assets[name] = dict(a, path=os.path.join(job['out'], a['file']) if not os.path.isabs(a['file']) else a['file'])
    S['assets'] = assets
    scn.render.resolution_x, scn.render.resolution_y = W, H
    scn.render.resolution_percentage = 100
    scn.render.fps, scn.render.fps_base = fps, 1.0
    scn.frame_start, scn.frame_end = 0, S['frames'] - 1
    if scn.world is None:
        scn.world = bpy.data.worlds.new('World')
    scn.world.use_nodes = True
    background('#0d0d0f')
    # Camera: perspective, looking straight at the frame plane, placed so the plane fills the frame exactly.
    cam_data = bpy.data.cameras.new('cam')
    cam_data.lens = 50.0
    cam_data.sensor_width = 36.0
    cam_data.sensor_fit = 'AUTO'
    cam_data.clip_start = 0.05
    cam_data.clip_end = 2000.0
    rig = bpy.data.objects.new('rig', None)
    scn.collection.objects.link(rig)
    cam = bpy.data.objects.new('cam', cam_data)
    scn.collection.objects.link(cam)
    cam.parent = rig
    dist = (max(W, H) * PX) * 50.0 / 36.0
    cam.location = (0, 0, dist)
    scn.camera = cam
    S.update({'rig': rig, 'cam': cam, 'dist': dist})


def _push(L, dz):
    """Moves a root layer dz pixels nearer the camera, keeping where it lands in the frame and its size."""
    o = L.obj
    z0 = o.location.z
    z1 = z0 + dz * PX
    r = (S['dist'] - z1) / (S['dist'] - z0)
    o.location.z = z1
    o.location.x *= r
    o.location.y *= r
    o.scale = (o.scale.x * r, o.scale.y * r, o.scale.z * r)
    L.k *= r
    L.base_scale = (L.base_scale[0] * r, L.base_scale[1] * r)
    for fc in _fcurves(o):
        if (fc.data_path == 'location' and fc.array_index in (0, 1)) or fc.data_path == 'scale':
            for kp in fc.keyframe_points:
                for pt in (kp.co, kp.handle_left, kp.handle_right):
                    pt.y *= r
        elif fc.data_path == 'location' and fc.array_index == 2:
            for kp in fc.keyframe_points:
                for pt in (kp.co, kp.handle_left, kp.handle_right):
                    pt.y += dz * PX


def _lift_over_devices():
    """A phone that tips or turns pokes forward out of the frame plane, through layers made after it. Find how far
    each one really comes forward over the piece and move every later root layer just in front of that."""
    scn = S['scene']
    for dev in S.get('devices', []):
        body = dev.body.obj
        reach = 0.0
        n = max(1, int(S['seconds'] / 0.2))
        for i in range(n + 1):
            scn.frame_set(min(S['frames'] - 1, int(round(i * 0.2 * S['fps']))))
            m = body.matrix_world
            reach = max(reach, max((m @ Vector(c)).z for c in body.bound_box))
        scn.frame_set(0)
        need = reach / PX + 14.0
        dz = need - dev.front
        if dz <= 0:
            continue
        for L in S['layers'][dev.index:]:
            if L.obj.parent is None and L.kind != 'shadow' and not isinstance(L, Device):
                _push(L, dz)
        for other in S.get('devices', []):
            if other.index > dev.index:
                other.front += dz


def _finish():
    scn = S['scene']
    _lift_over_devices()
    scn.frame_set(0)
    return {'layers': len(S['layers']), 'cues': sorted(S['cues'], key=lambda c: c['t']), 'frames': S['frames']}


def _render_settings(mode):
    scn = S['scene']
    scn.render.engine = _engine()
    ee = scn.eevee
    ee.taa_render_samples = 8 if mode == 'preview' else 16
    for name, v in (('use_gtao', False), ('use_bloom', False), ('use_ssr', False), ('use_shadows', False), ('use_raytracing', False)):
        if hasattr(ee, name):
            setattr(ee, name, v)
    scn.render.use_motion_blur = mode != 'preview'
    scn.render.motion_blur_shutter = 0.5
    if hasattr(ee, 'motion_blur_steps'):
        ee.motion_blur_steps = 1
    scn.view_settings.view_transform = 'Standard'
    scn.view_settings.look = 'None'
    scn.view_settings.exposure = 0.0
    scn.view_settings.gamma = 1.0
    scn.render.film_transparent = False
    scn.render.dither_intensity = 1.0


# ---------- Checks ----------

def _box(L):
    """The layer's box on screen at the current frame, in frame pixels (x0, y0, x1, y1), or None when it's off."""
    from bpy_extras.object_utils import world_to_camera_view
    o = L.obj
    if o.type == 'EMPTY':
        return None
    dg = bpy.context.evaluated_depsgraph_get()
    ev = o.evaluated_get(dg)
    try:
        pts = [ev.matrix_world @ Vector(c) for c in ev.bound_box]
    except Exception:
        return None
    scn = S['scene']
    xs, ys = [], []
    for p in pts:
        v = world_to_camera_view(scn, scn.camera, p)
        if v.z <= 0:
            return None
        xs.append(v.x * S['W'])
        ys.append((1 - v.y) * S['H'])
    return (min(xs), min(ys), max(xs), max(ys))


def _alpha(L):
    a = 1.0
    o = L.obj
    while o is not None:
        a *= float(o.get('alpha', 1.0))
        o = o.parent
    return a


def check_layout(step=0.25):
    """Problems a viewer would see, worked out from the layers themselves: words off the frame or outside the safe
    area, words crossing other words, words over a phone, words half on a card or clip, words on footage with no card or
    shade behind them. Sampled every `step` seconds."""
    scn = S['scene']
    W, H = S['W'], S['H']
    mx, my = W * 0.05, H * 0.04
    texts = [L for L in S['layers'] if L.kind == 'text']
    devices = [L for L in S['layers'] if L.kind == 'body']
    # Cards, clips and pictures (not a phone's own screen): words belong either on them or clear of them, and words
    # on footage need a card or a shade between, drawn after the clip and before the words.
    order = {id(L): i for i, L in enumerate(S['layers'])}
    panels = [L for L in S['layers'] if L.kind in ('rect', 'footage', 'picture') and not getattr(L, 'chrome', False)]
    backs = [L for L in S['layers'] if L.kind in ('rect', 'shade') and not getattr(L, 'chrome', False)]
    found = {}
    f = 0
    n = max(1, int(S['seconds'] / step))
    for i in range(n + 1):
        f = min(S['frames'] - 1, int(round(i * step * S['fps'])))
        scn.frame_set(f)
        t = round(f / S['fps'], 2)
        on = [(L, _box(L)) for L in texts if _alpha(L) > 0.6]
        on = [(L, b) for L, b in on if b]
        for L, b in on:
            label = getattr(L, 'words', '')[:40]
            if b[0] < mx or b[2] > W - mx or b[1] < my or b[3] > H - my:
                found.setdefault(('edge', label), t)
        for a_i in range(len(on)):
            for b_i in range(a_i + 1, len(on)):
                A, B = on[a_i][1], on[b_i][1]
                pa = on[a_i][0].obj.parent
                if pa is not None and pa == on[b_i][0].obj.parent and pa.name.startswith(('words', 'counter')):
                    continue
                if A[0] < B[2] - 2 and B[0] < A[2] - 2 and A[1] < B[3] - 2 and B[1] < A[3] - 2:
                    found.setdefault(('cross', '%s / %s' % (getattr(on[a_i][0], 'words', '')[:30], getattr(on[b_i][0], 'words', '')[:30])), t)
        for L, b in on:
            if _inside_device(L):
                continue
            for D in devices:
                if _alpha(D) < 0.6:
                    continue
                db = _box(D)
                if db and b[0] < db[2] and db[0] < b[2] and b[1] < db[3] and db[1] < b[3]:
                    found.setdefault(('device', getattr(L, 'words', '')[:40]), t)
        boxes = {}
        for P in panels + backs:
            if id(P) not in boxes:
                boxes[id(P)] = _box(P) if _alpha(P) >= (0.3 if P.kind == 'shade' else 0.6) else None
        for P in panels:
            pb = boxes[id(P)]
            if not pb:
                continue
            big = (pb[2] - pb[0]) * (pb[3] - pb[1]) > 0.7 * W * H
            for L, b in on:
                if _space(L) is not _space(P) or order[id(L)] < order[id(P)]:
                    continue  # another screen, or drawn under the panel (hidden, not crossing)
                overlaps = b[0] < pb[2] - 3 and pb[0] < b[2] - 3 and b[1] < pb[3] - 3 and pb[1] < b[3] - 3
                if not overlaps:
                    continue
                inside = b[0] >= pb[0] - 2 and b[2] <= pb[2] + 2 and b[1] >= pb[1] - 2 and b[3] <= pb[3] + 2
                label = getattr(L, 'words', '')[:40]
                if not inside and not big:
                    found.setdefault(('straddle', label), t)
                elif P.kind == 'footage' and not getattr(P, 'dim', False):
                    covered = any(boxes[id(B)] and order[id(P)] < order[id(B)] < order[id(L)] and _covers(boxes[id(B)], b)
                                  for B in backs)
                    if not covered:
                        found.setdefault(('busy', label), t)
    scn.frame_set(0)
    words_ = {'edge': 'The words "%s" reach outside the safe area at %.2f s.',
              'cross': 'Two pieces of words cross each other ("%s") at %.2f s.',
              'device': 'The words "%s" lie over the phone at %.2f s.',
              'straddle': 'The words "%s" lie half on a card or clip at %.2f s.',
              'busy': 'The words "%s" sit on footage with no card or shade behind them at %.2f s.'}
    return [words_[k_[0]] % (k_[1], t_) for k_, t_ in sorted(found.items(), key=lambda kv: kv[1])][:10]


def _space(L):
    """The screen a layer is drawn on (a phone's page), or None for the frame itself."""
    o = L.obj.parent
    while o is not None:
        if o.name.startswith('page'):
            return o
        o = o.parent
    return None


def _covers(outer, inner, slack=4):
    return outer[0] <= inner[0] + slack and outer[2] >= inner[2] - slack and outer[1] <= inner[1] + slack and outer[3] >= inner[3] - slack


def _inside_device(L):
    o = L.obj.parent
    while o is not None:
        if o.name.startswith('phone') or o.name.startswith('page'):
            return True
        o = o.parent
    return False
