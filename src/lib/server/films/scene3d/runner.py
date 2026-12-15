# Renders one plan-film 3D shot from a scene script Codex wrote.
# Run: Blender -b --factory-startup --python-exit-code 1 -P runner.py -- <job.json>
# job.json: {script, shot, cast, fps, frames, width, height, mode: "preview" | "final", preview: [frames], out, result,
#            samples}
# Writes `result` (JSON): {ok, stage, error, warnings, objects, figures, files}. A problem in the script itself is
# reported there (with the script's line), not as a crash, so the studio can hand it back to Codex to fix.
import json
import os
import sys
import traceback

import bpy

argv = sys.argv[sys.argv.index('--') + 1:]
with open(argv[0], encoding='utf-8') as fh:
    job = json.load(fh)
here = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, here)
import gate  # noqa: E402
import guard  # noqa: E402
import kit  # noqa: E402

result = {'ok': False}


def done(**kw):
    result.update(kw)
    with open(job['result'], 'w', encoding='utf-8') as fh:
        json.dump(result, fh)


def kit_fault(e):
    """'kit.py line N' when the kit itself failed with no call from the scene on the way (while baking or finishing),
    else None. A bad value the scene passed in fails inside the kit too, but that's the scene's to fix."""
    if isinstance(e, kit.KitError):
        return None
    tb = traceback.extract_tb(e.__traceback__)
    if tb and os.path.basename(tb[-1].filename) == 'kit.py' and not any(f.filename == 'scene.py' for f in tb):
        return 'kit.py line %d' % tb[-1].lineno
    return None


def fail_script(e, prefix=''):
    """A mistake in the scene goes back to Codex; a fault in the kit is the studio's, so it isn't handed back."""
    where = kit_fault(e)
    if where:
        done(stage='kit', error='%s: %s (%s)' % (type(e).__name__, str(e)[:300], where), trace=traceback.format_exc()[-1500:])
    else:
        done(stage='script', error=prefix + script_error(e))


def script_error(e):
    """The error and the script line it came from, in one short sentence Codex can act on."""
    lines = job['script'].splitlines()
    at = [f for f in traceback.extract_tb(e.__traceback__) if f.filename == 'scene.py']
    where = ''
    if at:
        n = at[-1].lineno
        code = lines[n - 1].strip() if 0 < n <= len(lines) else ''
        where = ' (scene.py line %d: %s)' % (n, code[:160])
    tb = traceback.extract_tb(e.__traceback__)
    inside = ' inside the kit at %s()' % tb[-1].name if tb and os.path.basename(tb[-1].filename) == 'kit.py' and not isinstance(e, kit.KitError) else ''
    return '%s%s: %s%s' % (type(e).__name__, inside, str(e)[:400], where)


SAFE = ('abs', 'all', 'any', 'bool', 'dict', 'enumerate', 'filter', 'float', 'int', 'isinstance', 'len', 'list', 'map',
        'max', 'min', 'pow', 'print', 'range', 'reversed', 'round', 'set', 'sorted', 'str', 'sum', 'tuple', 'zip',
        'Exception', 'ValueError', 'TypeError', 'KeyError', 'IndexError', 'ZeroDivisionError', 'AttributeError',
        'RuntimeError', 'True', 'False', 'None')


def scene_globals():
    import builtins
    import math
    import random
    import bmesh
    import mathutils
    allowed = {'bpy': bpy, 'bmesh': bmesh, 'math': math, 'random': random, 'mathutils': mathutils, 'mathutils.noise': mathutils.noise}

    def only(name, globals=None, locals=None, fromlist=(), level=0):  # noqa: A002 (the import hook's own names)
        if level or name not in allowed:
            raise ImportError('import %s is not allowed in a scene' % name)
        return allowed[name] if fromlist or '.' not in name else allowed[name.split('.')[0]]

    safe = {n: getattr(builtins, n) for n in SAFE if hasattr(builtins, n)}
    safe['__import__'] = only
    return {
        '__builtins__': safe, '__name__': 'scene', 'k': kit._env(), 'bpy': bpy, 'bmesh': bmesh, 'math': math,
        'random': random, 'mathutils': mathutils, 'Vector': mathutils.Vector, 'Euler': mathutils.Euler,
        'SHOT': job.get('shot') or {}, 'CAST': job.get('cast') or {}, 'FPS': job['fps'], 'FRAMES': job['frames'],
    }


def lock_render(scn):
    """The studio's render settings, whatever the script did. Keyframes on the scene itself (samples, stereo, bounces)
    would set them again on every frame, after the kit set them, so they go; so do the settings the kit doesn't set that
    could make a frame bigger or slower, and the sequencer (a scene never uses it, and it shows pictures from files)."""
    if scn.animation_data:
        kit.warn('Keyframes on the scene itself were removed: the studio sets the render size, length and quality.')
        scn.animation_data_clear()
    r = scn.render
    r.use_sequencer = False
    r.use_border = r.use_crop_to_border = False
    r.pixel_aspect_x = r.pixel_aspect_y = 1.0
    r.use_multiview = False
    scn.frame_step = 1


try:
    problems = guard.check(job['script'])
    if problems:
        done(stage='check', error='The scene script uses things a scene may not: ' + '; '.join(problems[:8]))
        sys.exit(0)
    random_seed = job.get('seed', 1)
    import random as _random
    _random.seed(random_seed)
    kit._begin(job)
    try:
        exec(compile(job['script'], 'scene.py', 'exec'), scene_globals())
    except Exception as e:  # usually the script's own mistake: reported for Codex to fix
        fail_script(e)
        sys.exit(0)
    try:
        facts = kit._finish()
    except Exception as e:
        fail_script(e, 'While finishing the scene: ')
        sys.exit(0)
    mode = job.get('mode', 'preview')
    lock_render(bpy.context.scene)
    kit._render_settings(mode)
    # After the render settings: the checks project into the frame, so they need the real resolution and aspect.
    checks = {'facts': {}, 'problems': [], 'notes': []}
    if job.get('gate', True):
        try:
            checks = gate.scene_facts(kit, job)
        except Exception as e:  # the checks are the studio's: a fault in them is reported, never silently dropped
            checks['notes'].append('The shot checks could not run (%s: %s).' % (type(e).__name__, str(e)[:200]))
    scn = bpy.context.scene
    os.makedirs(job['out'], exist_ok=True)
    files = []
    if mode == 'preview':
        for f in job.get('preview') or [0]:
            scn.frame_set(int(f))
            scn.render.filepath = os.path.join(job['out'], 'preview-%04d.png' % int(f))
            bpy.ops.render.render(write_still=True)
            files.append(scn.render.filepath)
        if job.get('gate', True):
            try:
                seen = gate.image_facts(files)
                checks['facts'].update(seen['facts'])
                checks['problems'] += seen['problems']
                checks['notes'] += seen['notes']
            except Exception as e:
                checks['notes'].append('The picture checks could not run (%s: %s).' % (type(e).__name__, str(e)[:200]))
    elif job.get('frames_out'):
        # Numbered PNG frames, for shots that are finished in post (grading, glow, type, sound). Frames that already
        # exist are skipped, so a render that was stopped carries on where it left off.
        first, last = (job.get('range') or [0, int(job['frames']) - 1])
        scn.frame_start, scn.frame_end = int(first), int(last)
        scn.render.use_overwrite = False
        scn.render.use_placeholder = True
        scn.render.image_settings.file_format = 'PNG'
        scn.render.filepath = os.path.join(job['out'], 'frame_')
        bpy.ops.render.render(animation=True)
        files = [os.path.join(job['out'], 'frame_%04d.png' % int(first)), os.path.join(job['out'], 'frame_%04d.png' % int(last))]
    else:
        # Straight to a video file: a shot's frames as PNGs would need gigabytes of disk.
        if hasattr(scn.render.image_settings, 'media_type'):  # Blender 5: video is its own kind of output
            scn.render.image_settings.media_type = 'VIDEO'
        scn.render.image_settings.file_format = 'FFMPEG'
        scn.render.ffmpeg.format = 'MPEG4'
        scn.render.ffmpeg.codec = 'H264'
        scn.render.ffmpeg.constant_rate_factor = 'PERC_LOSSLESS'
        scn.render.ffmpeg.ffmpeg_preset = 'GOOD'
        scn.render.ffmpeg.audio_codec = 'NONE'
        scn.render.filepath = os.path.join(job['out'], 'shot.mp4')
        scn.render.use_file_extension = False
        bpy.ops.render.render(animation=True)
        files.append(scn.render.filepath)
    done(ok=True, stage='done', files=files, gate=checks, **facts)
except SystemExit:
    raise
except Exception as e:
    done(stage='blender', error='%s: %s' % (type(e).__name__, str(e)[:400]), trace=traceback.format_exc()[-1500:])
