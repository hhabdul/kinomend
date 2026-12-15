"""Checks a scene script Codex wrote before Blender runs it.

A scene script builds and animates one shot with the Kinomend kit (`k`), `bpy`, `bmesh`, `math`, `random` and
`mathutils`. It never needs the file system, the network, other modules, Blender's preferences or saving, so anything
that could reach those is refused here, before it runs. The runner then executes it with a short list of builtins and an
import that only hands out those modules, and on a Mac Blender itself runs in a sandbox with no network that can write
only to the shot's folder. Three layers, so one gap is not enough.

Plain Python (no bpy): `python3 guard.py <file>` prints the problems as JSON, one per line, for the studio's checks.
"""
import ast
import json
import string
import sys

MODULES = {'bpy', 'bmesh', 'math', 'random', 'mathutils', 'mathutils.noise'}

NAMES = {
    'eval', 'exec', 'compile', 'open', 'globals', 'locals', 'vars', 'getattr', 'setattr', 'delattr', 'input',
    'breakpoint', 'help', 'memoryview', 'type', 'super', 'object', 'classmethod', 'staticmethod', 'property', 'exit',
    'quit', 'dir', 'file', 'reload', 'os', 'sys', 'subprocess', 'socket', 'shutil', 'pathlib', 'importlib', 'ctypes',
}

# Parts of bpy (and anything else) a scene has no use for, that touch files, code, preferences or the app.
ATTRS = {
    'app', 'utils', 'handlers', 'texts', 'libraries', 'library', 'filepath', 'filepath_raw', 'directory', 'save',
    'save_as', 'save_as_mainfile', 'save_mainfile', 'save_render', 'save_copy', 'window_manager', 'window_managers', 'screen',
    'screens', 'workspaces', 'preferences', 'addons', 'driver_add', 'driver_namespace', 'drivers', 'load', 'reload',
    'write', 'pack', 'unpack', 'images', 'movieclips', 'sounds', 'fonts', 'cache_files', 'volumes', 'msgbus',
    'timers', 'register_class', 'unregister_class', 'register_module', 'types', 'props', 'abspath', 'gpu',
    'system', 'environ', 'scripts', 'script', 'console', 'use_autopack', 'frame_change_pre', 'frame_change_post',
    'render_pre', 'render_post', 'load_post', 'temp_override', 'execute', 'invoke', 'as_pointer', 'from_pointer',
    'bl_rna', 'rna_type', 'id_data', 'func_code', 'gi_frame', 'f_globals', 'f_locals', 'f_back', 'tb_frame',
    # Ways to reach the parts above by a string, and operators in the allowed groups that read or write files.
    'path_resolve', 'path_from_id', 'driver_remove', 'bake', 'bake_image', 'export_layout', 'copybuffer',
    'simulation_nodes_cache_bake', 'geometry_node_bake_single', 'geometry_nodes_bake', 'format_map',
    # The video sequencer loads any picture, film or sound by a path given in order (new_image('x', '/path', 1, 0)),
    # which no keyword check sees; a scene has no use for it.
    'sequence_editor', 'sequence_editor_create', 'sequences', 'sequences_all', 'new_image', 'new_movie', 'new_sound',
    # Other places Blender reads or writes a file it is pointed at (the OS sandbox stops the writes as well).
    'base_path', 'cache_directory', 'proxy_dir', 'image_output_path', 'files', 'temp_data', 'file_path_map',
    'ocean_bake', 'multires_external_save', 'clipboard', 'filepaths',
}

# bpy.ops is allowed only for building geometry; never render, save, export, import, scripts or preferences.
OPS = {'mesh', 'object', 'transform', 'curve', 'material', 'uv'}

MAX_BYTES = 120_000
# Python before 3.10 has no match statement (it is a syntax error there, so refused anyway).
MATCH = getattr(ast, 'Match', ())


def _plain_format(text):
    """True for a literal format string whose fields only name or number an argument ('{}', '{0}', '{name:>4}'):
    '{0.attr}' or '{0[key]}' would read attributes and items the checks below never see."""
    try:
        for _, field, spec, _ in string.Formatter().parse(text):
            if field is not None and not (field == '' or field.isdigit() or field.isidentifier()):
                return False
            if spec and ('{' in spec) and not _plain_format(spec):
                return False
    except ValueError:
        return False
    return True


def _chain(node):
    """['bpy', 'ops', 'render', 'render'] for bpy.ops.render.render, or [] when it doesn't start at a name."""
    parts = []
    while isinstance(node, ast.Attribute):
        parts.append(node.attr)
        node = node.value
    if isinstance(node, ast.Name):
        parts.append(node.id)
        return parts[::-1]
    return []


def check(source):
    """Problems with a scene script, as short sentences with line numbers. Empty when it may run."""
    if not isinstance(source, str) or not source.strip():
        return ['The scene script is empty.']
    if len(source.encode('utf-8')) > MAX_BYTES:
        return ['The scene script is longer than 120 KB.']
    try:
        tree = ast.parse(source, filename='scene.py')
    except SyntaxError as e:
        return ['Line %s: syntax error: %s' % (e.lineno, e.msg)]
    out = []
    parent = {}
    for node in ast.walk(tree):
        for child in ast.iter_child_nodes(node):
            parent[child] = node

    def bad(node, why):
        out.append('Line %s: %s' % (getattr(node, 'lineno', '?'), why))

    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for a in node.names:
                if a.name not in MODULES:
                    bad(node, 'import %s is not allowed (only %s)' % (a.name, ', '.join(sorted(MODULES))))
        elif isinstance(node, ast.ImportFrom):
            if node.level or (node.module or '') not in MODULES:
                bad(node, 'from %s import is not allowed' % (node.module or '.'))
            for a in node.names:
                if a.name == '*' or a.name.startswith('_'):
                    bad(node, 'import %s is not allowed' % a.name)
        elif isinstance(node, (ast.Global, ast.Nonlocal)):
            bad(node, 'global and nonlocal are not allowed')
        elif isinstance(node, (ast.AsyncFunctionDef, ast.Await, ast.AsyncFor, ast.AsyncWith, ast.With)):
            bad(node, 'with and async are not allowed')
        elif isinstance(node, ast.ClassDef):
            bad(node, 'classes are not allowed; use functions')
        elif isinstance(node, MATCH):
            # A class pattern (case Exception(__traceback__=tb)) reads attributes without a dot.
            bad(node, 'match statements are not allowed; use if and elif')
        elif isinstance(node, ast.Name):
            if node.id.startswith('_'):
                bad(node, 'names starting with _ are not allowed (%s)' % node.id)
            elif node.id in NAMES:
                bad(node, '%s is not allowed' % node.id)
        elif isinstance(node, ast.Attribute):
            if node.attr.startswith('_'):
                bad(node, 'attributes starting with _ are not allowed (.%s)' % node.attr)
            elif node.attr in ATTRS:
                bad(node, '.%s is not allowed in a scene' % node.attr)
            if node.attr == 'format' and not (isinstance(node.value, ast.Constant) and isinstance(node.value.value, str)
                                              and _plain_format(node.value.value)):
                # A format string built while the script runs ('{0.' + name + '}') reads any attribute by name.
                bad(node, '.format is allowed only on a written-out string with plain fields; use an f-string')
            if node.attr == 'path' and _chain(node)[:1] == ['bpy']:
                # bpy.path (file paths); the kit's own k.path and fig.walk(path=...) are fine.
                bad(node, 'bpy.path is not allowed in a scene')
            if node.attr == 'ops' and not (_chain(node)[:1] == ['bmesh'] and len(_chain(node)) == 2):
                # Fails closed: Blender's operators only as bpy.ops.<allowed group>.<name>, never kept in a name.
                up = parent.get(node)
                if _chain(node) != ['bpy', 'ops'] or not isinstance(up, ast.Attribute) or up.attr not in OPS:
                    bad(node, 'operators are allowed only as bpy.ops.<%s>.<name>(...)' % '|'.join(sorted(OPS)))
        elif isinstance(node, ast.keyword):
            # filepath=..., save_mode=...: the same parts of Blender, reached through an argument. **{...} could hide
            # any name, so it isn't allowed at all.
            if node.arg is None:
                bad(node.value, '**arguments are not allowed; name each argument')
            elif node.arg.startswith('_') or node.arg in ATTRS:
                bad(node.value, 'the argument %s= is not allowed in a scene' % node.arg)
        elif isinstance(node, ast.alias):
            if node.asname and node.asname.startswith('_'):
                bad(node, 'names starting with _ are not allowed')
        elif isinstance(node, (ast.FunctionDef, ast.Lambda)):
            name = getattr(node, 'name', '')
            if name.startswith('_'):
                bad(node, 'function names starting with _ are not allowed')
            args = node.args
            for a in args.args + args.kwonlyargs + args.posonlyargs + [x for x in (args.vararg, args.kwarg) if x]:
                if a.arg.startswith('_'):
                    bad(node, 'argument names starting with _ are not allowed')
        elif isinstance(node, ast.Constant) and isinstance(node.value, str):
            # A string naming a dunder is how attribute tricks usually start; a scene never needs one.
            if '__' in node.value:
                bad(node, 'strings containing __ are not allowed')
    return out


if __name__ == '__main__':
    with open(sys.argv[1], encoding='utf-8') as f:
        print(json.dumps(check(f.read())))
