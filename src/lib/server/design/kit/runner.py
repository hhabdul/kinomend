# Renders one piece of motion design from a design script the plan's model wrote.
# Run: Blender -b --factory-startup --python-exit-code 1 -P runner.py -- <job.json>
# job.json: {script, guard_dir, width, height, fps, seconds, assets, voice, mode: "preview" | "final", preview: [frames],
#            out, result}
# Writes `result` (JSON): {ok, stage, error, files, cues, problems}. A mistake in the script is reported there (with
# the script's line), not as a crash, so the studio can hand it back to be fixed.
import importlib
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
sys.path.insert(1, job['guard_dir'])
guard = importlib.import_module('guard')  # the scene guard: the same rules for every script the studio runs
kit = importlib.import_module('kit')

result = {'ok': False}


def done(**kw):
    """Writes the result whole or not at all (a temporary file, then a rename), so the studio never reads half of it."""
    out = dict(result, **kw)
    tmp = job['result'] + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as fh:
        json.dump(out, fh, allow_nan=False)  # NaN or Infinity would be JSON the studio can't read
    os.replace(tmp, job['result'])


def script_error(e):
    """The error and the script line it came from, in one short sentence the writer can act on."""
    lines = job['script'].splitlines()
    at = [f for f in traceback.extract_tb(e.__traceback__) if f.filename == 'design.py']
    where = ''
    if at:
        n = at[-1].lineno
        code = lines[n - 1].strip() if 0 < n <= len(lines) else ''
        where = ' (design.py line %d: %s)' % (n, code[:160])
    return '%s: %s%s' % (type(e).__name__, str(e)[:400], where)


def fail_script(e, prefix=''):
    """A mistake in the script goes back to the writer; a fault in the kit itself is the studio's."""
    tb = traceback.extract_tb(e.__traceback__)
    from_script = any(f.filename == 'design.py' for f in tb)
    if isinstance(e, kit.StudioError) or (not isinstance(e, kit.KitError) and not from_script):
        done(ok=False, stage='kit', error='%s: %s' % (type(e).__name__, str(e)[:300]), trace=traceback.format_exc()[-1500:])
    else:
        done(ok=False, stage='script', error=prefix + script_error(e), trace=traceback.format_exc()[-1500:])


# What a design script may reach with a dot: the kit's documented API, plain math and random, and everyday string, list
# and dict methods. Everything else (a layer's Blender object, its scene, str.format's field lookups) is refused before
# anything runs, on top of the shared scene guard.
KIT_NAMES = {'background', 'group', 'rect', 'circle', 'shade', 'text', 'words', 'counter', 'check', 'footage', 'picture',
             'reveal', 'phone', 'camera', 'shake', 'sound', 'frame', 'rgba', 'W', 'H', 'FPS', 'SECONDS'}
LAYER_NAMES = {'set', 'to', 'enter', 'exit', 'show', 'hide', 'flip', 'sheen', 'sw', 'sh'}
RANDOM_NAMES = {'random', 'uniform', 'randint', 'randrange', 'choice', 'choices', 'shuffle', 'sample', 'gauss', 'seed'}
PLAIN_NAMES = {'join', 'upper', 'lower', 'title', 'capitalize', 'strip', 'lstrip', 'rstrip', 'split', 'replace',
               'startswith', 'endswith', 'center', 'ljust', 'rjust', 'zfill', 'count', 'find', 'index', 'isdigit',
               'isalpha', 'append', 'extend', 'insert', 'pop', 'remove', 'reverse', 'sort', 'copy', 'get', 'items',
               'keys', 'values', 'setdefault', 'update'}


def design_check(script):
    """The design runner's own rules, stricter than the scene guard: only the names above after a dot, nothing set on
    an attribute, and no match statements (their class patterns read attributes the guard can't see)."""
    import ast
    import math
    allowed = KIT_NAMES | LAYER_NAMES | RANDOM_NAMES | PLAIN_NAMES | {n for n in dir(math) if not n.startswith('_')}
    try:
        tree = ast.parse(script, 'design.py')
    except SyntaxError:
        return []  # the guard reports syntax errors with their line
    found = []
    for node in ast.walk(tree):
        line = getattr(node, 'lineno', 0)
        if isinstance(node, (ast.Import, ast.ImportFrom)):
            names = [a.name for a in node.names] if isinstance(node, ast.Import) else [node.module or '']
            if any(n not in ('math', 'random') for n in names):
                found.append('Line %d: a design script may only import math and random' % line)
        elif isinstance(node, ast.Match):
            found.append('Line %d: match statements are not allowed' % line)
        elif isinstance(node, ast.Attribute):
            if not isinstance(node.ctx, ast.Load):
                found.append('Line %d: setting .%s is not allowed (use the kit\'s methods)' % (line, node.attr))
            elif node.attr not in allowed:
                found.append('Line %d: .%s is not part of the motion kit' % (line, node.attr))
    return found


SAFE = ('abs', 'all', 'any', 'bool', 'dict', 'enumerate', 'filter', 'float', 'int', 'isinstance', 'len', 'list', 'map',
        'max', 'min', 'pow', 'print', 'range', 'reversed', 'round', 'set', 'sorted', 'str', 'sum', 'tuple', 'zip',
        'Exception', 'ValueError', 'TypeError', 'KeyError', 'IndexError', 'ZeroDivisionError', 'AttributeError',
        'RuntimeError', 'True', 'False', 'None')


def script_globals():
    import builtins
    import math
    import random
    allowed = {'math': math, 'random': random}

    def only(name, globs=None, locs=None, fromlist=(), level=0):  # Python passes these by position
        if level or name not in allowed:
            raise ImportError('import %s is not allowed in a design script (only math and random)' % name)
        return allowed[name]

    safe = {n: getattr(builtins, n) for n in SAFE if hasattr(builtins, n)}
    safe['__import__'] = only
    return {
        '__builtins__': safe, '__name__': 'design', 'k': kit._env(), 'math': math, 'random': random,
        'W': job['width'], 'H': job['height'], 'FPS': job['fps'], 'SECONDS': job['seconds'],
        'VOICE': job.get('voice') or [], 'ASSETS': {n: {k_: v for k_, v in a.items() if k_ in ('kind', 'w', 'h', 'seconds', 'about')}
                                                    for n, a in (job.get('assets') or {}).items()},
    }


try:
    problems = design_check(job['script']) + guard.check(job['script'])
    if problems:
        done(ok=False, stage='check', error='The design script uses things it may not: ' + '; '.join(problems[:10]))
        sys.exit(0)
    import random as _random
    _random.seed(job.get('seed', 1))
    kit._begin(job)
    try:
        exec(compile(job['script'], 'design.py', 'exec'), script_globals())
    except Exception as e:
        fail_script(e)
        sys.exit(0)
    try:
        facts = kit._finish()
    except Exception as e:
        fail_script(e, 'While finishing: ')
        sys.exit(0)
    mode = job.get('mode', 'preview')
    kit._render_settings(mode)
    layout = []
    if job.get('checks', True):
        try:
            layout = kit.check_layout()
        except Exception as e:  # the checks are the studio's: a fault in them is reported, never silently dropped
            layout = ['The layout checks could not run (%s: %s).' % (type(e).__name__, str(e)[:200])]
    scn = bpy.context.scene
    os.makedirs(job['out'], exist_ok=True)
    files = []
    if mode == 'check':
        pass  # build and check only: no pictures
    elif mode == 'preview':
        scale = int(job.get('preview_scale', 50))
        scn.render.resolution_percentage = max(20, min(100, scale))
        for f in job.get('preview') or [0]:
            f = max(0, min(int(f), facts['frames'] - 1))
            scn.frame_set(f)
            scn.render.filepath = os.path.join(job['out'], 'preview-%04d.png' % f)
            bpy.ops.render.render(write_still=True)
            files.append(scn.render.filepath)
    else:
        # Numbered PNG frames, which the studio adds sound to and encodes. Each run starts in an empty folder.
        first, last = (job.get('range') or [0, facts['frames'] - 1])
        scn.frame_start, scn.frame_end = int(first), int(last)
        if hasattr(scn.render.image_settings, 'media_type'):
            scn.render.image_settings.media_type = 'IMAGE'
        scn.render.image_settings.file_format = 'PNG'
        scn.render.image_settings.color_mode = 'RGB'
        scn.render.image_settings.compression = 15
        scn.render.filepath = os.path.join(job['out'], 'frame_')
        bpy.ops.render.render(animation=True)
        files = [os.path.join(job['out'], 'frame_%04d.png' % int(first)), os.path.join(job['out'], 'frame_%04d.png' % int(last))]
    done(ok=True, stage='done', files=files, problems=layout, **facts)
except SystemExit:
    raise
except Exception as e:
    done(ok=False, stage='blender', error='%s: %s' % (type(e).__name__, str(e)[:400]), trace=traceback.format_exc()[-1500:])
