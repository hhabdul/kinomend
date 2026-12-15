"""Numeric acceptance checks for a 3D shot, computed inside Blender (free: no model call, no plan allowance).

Why numbers: agents that look at their own renders rarely act on
what they see, and symbolic checks agree with human judges far more often than a vision model does. So the studio
checks numbers (what is in the frame, where the camera is, what is floating or buried, how bright the picture is) and
hands the scene writer only short sentences naming what to change.

Two stages, both called by runner.py:
  scene_facts(kit, job)   after the scene is built and baked, before rendering: geometry and camera, sampled at the
                          first, middle and last frame.
  image_facts(paths)      after the preview frames are written: brightness and clipping of each.

Each returns {'facts': {...numbers...}, 'problems': [sentence, ...], 'notes': [sentence, ...]}. A *problem* is a
mistake the writer should fix (the shot would not read); a *note* is information (a lot of objects, low contrast).
Kept free of anything the scene's author can reach: this module is the studio's, not the scene's.
"""
import math

import bpy
from bpy_extras.object_utils import world_to_camera_view
from mathutils import Vector

# Names the kit gives to set dressing that is not a subject (fog, sky, floor, far scenery).
BACKGROUND = ('Haze', 'Ground', 'Water', 'Mountain', 'Cloud', 'Sky', 'Road', 'Grass', 'Hill')

SAFE = (0.04, 0.96)  # a subject whose centre is outside this part of the frame is "cut off"


def _is_background(o):
    n = o.name
    if any(n.startswith(b) for b in BACKGROUND):
        return True
    p = o.parent
    while p:
        if any(p.name.startswith(b) for b in ('Mountain', 'Cloud', 'Hill', 'Grass')):
            return True
        p = p.parent
    return False


def _corners(o):
    mw = o.matrix_world
    return [mw @ Vector(c) for c in o.bound_box]


def _bounds(o):
    cs = _corners(o)
    lo = Vector((min(c.x for c in cs), min(c.y for c in cs), min(c.z for c in cs)))
    hi = Vector((max(c.x for c in cs), max(c.y for c in cs), max(c.z for c in cs)))
    return lo, hi


def _screen_box(scn, cam, points):
    """(x0, y0, x1, y1, nearest depth, behind) of points in the frame; x and y run 0..1 left to right, bottom to top."""
    ps = [world_to_camera_view(scn, cam, p) for p in points]
    front = [p for p in ps if p.z > 0.01]
    if not front:
        return None
    return (min(p.x for p in front), min(p.y for p in front), max(p.x for p in front), max(p.y for p in front),
            min(p.z for p in front), len(front) < len(ps))


def _target_point(kit, f):
    c = kit.S['camera']
    try:
        return c['aim_at'](f)
    except Exception:
        return None


def scene_facts(kit, job):
    scn = bpy.context.scene
    cam = scn.camera
    facts, problems, notes = {}, [], []
    frames = int(job['frames'])
    samples = sorted({0, frames // 2, frames - 1})
    meshes = [o for o in scn.objects if o.type == 'MESH' and not o.hide_render]
    subjects = [o for o in meshes if not _is_background(o)]
    facts['objects'] = len(meshes)
    facts['subjects'] = len(subjects)
    if len(meshes) > 6000:
        notes.append('The scene has %d objects; it may render slowly.' % len(meshes))
    if cam is None:
        return {'facts': facts, 'problems': ['There is no camera.'], 'notes': notes}
    c = kit.S['camera'] or {}
    facts['camera_move'] = c.get('move')
    facts['camera_size'] = c.get('size')

    # --- camera position and what it looks at, at each sampled frame
    in_frame, cover, head, heights, pitches, inside, over = [], [], [], [], [], [], []
    is_fig = isinstance(c.get('target'), kit.Figure)
    for f in samples:
        scn.frame_set(f)
        bpy.context.view_layer.update()
        pos = cam.matrix_world.translation.copy()
        heights.append(pos.z)
        look = -(cam.matrix_world.to_3x3() @ Vector((0, 0, 1)))
        pitches.append(math.degrees(math.asin(max(-1.0, min(1.0, look.z)))))
        tgt = _target_point(kit, f)
        if tgt is not None:
            v = world_to_camera_view(scn, cam, tgt)
            in_frame.append(SAFE[0] <= v.x <= SAFE[1] and SAFE[0] <= v.y <= SAFE[1] and v.z > 0)
        # The subject nearest the target, and how much of the frame it fills.
        if tgt is not None and subjects:
            best, bd = None, 1e9
            for o in subjects:
                lo, hi = _bounds(o)
                d = max(0.0, lo.x - tgt.x, tgt.x - hi.x) ** 2 + max(0.0, lo.y - tgt.y, tgt.y - hi.y) ** 2 + max(0.0, lo.z - tgt.z, tgt.z - hi.z) ** 2
                if d < bd:
                    best, bd = o, d
            if best is not None and bd < 2.5 ** 2:
                root = best
                while root.parent and not _is_background(root.parent):
                    root = root.parent
                pts = []
                stack = [root]
                while stack:
                    o = stack.pop()
                    if o.type == 'MESH':
                        pts += _corners(o)
                    stack += list(o.children)
                sb = _screen_box(scn, cam, pts)
                if sb:
                    x0, y0, x1, y1 = max(0, sb[0]), max(0, sb[1]), min(1, sb[2]), min(1, sb[3])
                    cover.append(max(0.0, x1 - x0) * max(0.0, y1 - y0))
                    head.append(1.0 - sb[3])
                    # How far the whole subject runs past the frame (unclipped); a figure is framed by design from the
                    # waist up, so for one only the top (its head) counts.
                    mv = c.get('move')
                    vertical_ok = mv in ('tilt_up', 'tilt_down', 'crane_up', 'crane_down')
                    if is_fig:
                        over.append(max(0.0, sb[3] - 1.0))
                    elif vertical_ok:
                        over.append(max(0.0, -sb[0], sb[2] - 1.0))
                    else:
                        over.append(max(0.0, -sb[0], sb[2] - 1.0, -sb[1], sb[3] - 1.0))
        # Camera inside a solid object (a dolly through a wall).
        for o in subjects[:400]:
            lo, hi = _bounds(o)
            if lo.x < pos.x < hi.x and lo.y < pos.y < hi.y and lo.z < pos.z < hi.z and (hi - lo).length > 1.0 and o.name.split('.')[0] not in ('Haze',):
                inside.append(o.name)
    facts['camera_height_m'] = [round(h, 2) for h in heights]
    facts['camera_pitch_deg'] = [round(p, 1) for p in pitches]
    if in_frame:
        facts['target_in_frame'] = in_frame
        if not all(in_frame):
            where = ', '.join(['start', 'middle', 'end'][i] if len(in_frame) == 3 else str(i) for i, ok in enumerate(in_frame) if not ok)
            problems.append('The camera\'s target is outside the frame (or within its outer 4%%) at the %s of the shot: '
                            'aim the camera at the subject, or lower the camera distance.' % where)
    if cover:
        facts['subject_coverage'] = [round(x, 3) for x in cover]
        size = c.get('size', 'medium')
        lo_c = {'aerial': 0.0, 'wide': 0.004, 'medium': 0.02, 'close': 0.10, 'detail': 0.18}.get(size, 0.02)
        if min(cover) < lo_c:
            problems.append('The subject fills only %d%% of the frame for a %s shot (it should fill at least %d%%): '
                            'move the camera closer or enlarge the subject.' % (round(min(cover) * 100), size, round(lo_c * 100)))
        limit = {'aerial': 0.03, 'wide': 0.03, 'medium': 0.08, 'close': 0.45, 'detail': 9.0}.get(size, 0.08)
        facts['subject_overflow'] = [round(x, 3) for x in over]
        if is_fig:
            limit = 0.01  # a person's head is never cut off
        if c.get('move') == 'push_in':
            over = over[:1]  # a push-in ends tighter on purpose: the opening frame is the composition
        if over and max(over) > limit:
            problems.append('The subject is cut off by the edge of the frame (it runs %d%% of the frame past it): move the camera back, '
                            'or pass the whole object as the target.' % round(max(over) * 100))
    elif subjects and in_frame:
        if c.get('size') in ('medium', 'close', 'detail'):
            problems.append('Nothing solid is within 2.5 m of the camera\'s target, so a %s shot shows empty space: aim the camera at the '
                            'subject (pass the object or figure as the target, not a point in the air).' % c.get('size'))
        else:
            notes.append('No solid object was found near the camera\'s target, so the subject\'s size in the frame was not checked.')
    if head:
        facts['headroom'] = [round(h, 3) for h in head]
    if inside:
        problems.append('The camera is inside %s: move the camera outside it.' % ', '.join(sorted(set(inside))[:3]))
    if min(heights) < 0.02:
        problems.append('The camera is at or below the ground.')

    # --- floating and buried objects
    scn.frame_set(frames // 2)
    bpy.context.view_layer.update()
    floating, buried = [], []
    boxes = []
    for o in subjects:
        if o.parent is not None:
            continue
        lo, hi = _bounds(o)
        boxes.append((o, lo, hi))
    for o, lo, hi in boxes:
        name = o.name
        if name.startswith(('Weather', 'Sun', 'Star', 'Moon', 'Cloud', 'Snowcap', 'Flake', 'Petal', 'Leaf', 'Dust', 'Rain', 'Drop', 'Spray')) or 'Bird' in name:
            continue
        if hi.z < -0.05 and (hi - lo).length > 0.2:
            buried.append(name)
        elif lo.z > 0.3 and (hi - lo).length > 0.2 and (hi.x - lo.x) < 40:
            supported = False
            for o2, lo2, hi2 in boxes:
                if o2 is o:
                    continue
                if lo2.x - 0.1 <= hi.x and hi2.x + 0.1 >= lo.x and lo2.y - 0.1 <= hi.y and hi2.y + 0.1 >= lo.y and hi2.z >= lo.z - 0.2 and lo2.z < lo.z:
                    supported = True
                    break
            if not supported:
                floating.append(name)
    facts['floating'] = floating[:8]
    facts['buried'] = buried[:8]
    if floating:
        problems.append('These objects float above the ground with nothing under them: %s. Stand them on the ground (z = 0) or on what holds them.' % ', '.join(floating[:5]))
    if buried:
        problems.append('These objects are below the ground: %s.' % ', '.join(buried[:5]))

    # --- orbit shots: radius and sweep
    if c.get('move') in ('orbit', 'orbit_left'):
        tgt = _target_point(kit, 0)
        radii, angs = [], []
        for f in sorted({0, frames // 4, frames // 2, 3 * frames // 4, frames - 1}):
            scn.frame_set(f)
            p = cam.matrix_world.translation
            t = _target_point(kit, f) or tgt
            radii.append(math.hypot(p.x - t.x, p.y - t.y))
            angs.append(math.degrees(math.atan2(p.x - t.x, p.y - t.y)))
        facts['orbit_radius_m'] = [round(r, 2) for r in radii]
        spread = (max(radii) - min(radii)) / max(1e-6, sum(radii) / len(radii))
        facts['orbit_radius_spread'] = round(spread, 3)
        sweep = abs(angs[-1] - angs[0])
        facts['orbit_sweep_deg'] = round(sweep, 1)
        if spread > 0.06:
            problems.append('The orbit camera\'s distance to the subject changes by %d%%: an orbit keeps one distance.' % round(spread * 100))
        if sweep < 20:
            problems.append('The orbit camera sweeps only %d degrees: an orbit should travel visibly around the subject.' % round(sweep))
    scn.frame_set(0)
    return {'facts': facts, 'problems': problems, 'notes': notes}


def image_facts(paths):
    """Brightness and clipping of rendered preview frames. Reads the PNGs back through Blender (numpy ships with it)."""
    import numpy as np
    facts, problems, notes = {'frames': []}, [], []
    for p in paths:
        img = bpy.data.images.load(p, check_existing=False)
        try:
            w, h = img.size
            px = np.array(img.pixels[:], dtype=np.float32).reshape(-1, 4)[:, :3]
        finally:
            bpy.data.images.remove(img)
        # Display-referred values (PNG), so a mean around 0.15 to 0.7 reads well on a screen.
        lum = px @ np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)
        d = {
            'mean': round(float(lum.mean()), 4), 'p1': round(float(np.percentile(lum, 1)), 4), 'p99': round(float(np.percentile(lum, 99)), 4),
            'black_pct': round(float((lum < 0.02).mean() * 100), 1), 'clipped_pct': round(float((lum > 0.985).mean() * 100), 1),
            'size': [int(w), int(h)],
        }
        facts['frames'].append(d)
    if facts['frames']:
        means = [f['mean'] for f in facts['frames']]
        blk = [f['black_pct'] for f in facts['frames']]
        clip = [f['clipped_pct'] for f in facts['frames']]
        if max(means) < 0.03 or min(blk) > 97:
            problems.append('The picture is black. Something blocks the light or the camera sees nothing: check the world and lights, '
                            'and do not use a fog or haze setting that hides the scene.')
        elif max(means) < 0.06:
            problems.append('The picture is almost black (average brightness %.2f): add light or raise the world\'s brightness.' % max(means))
        elif min(means) > 0.88:
            problems.append('The picture is blown out to white (average brightness %.2f): lower the light or use a darker world.' % min(means))
        if max(clip) > 25 and max(means) >= 0.06:
            notes.append('%d%% of the frame is clipped to pure white.' % round(max(clip)))
        spread = max(f['p99'] - f['p1'] for f in facts['frames'])
        if max(means) >= 0.06 and spread < 0.12:
            problems.append('The picture is flat (almost no difference between its darkest and lightest parts): add contrast with a key light and shadow.')
    return {'facts': facts, 'problems': problems, 'notes': notes}
