"""Host-side asset fetcher for the scene kit (never reachable from a scene script).

Downloads CC0 assets from Poly Haven's public API into this folder and records, in manifest.json, where each came
from (URL, author, licence, size, md5). Scenes name assets (`k.hdri('studio_a')`, `k.model('lime')`); only this tool
and the kit ever touch a path.

  python3 fetch.py plan                       print what the default set would download, with sizes, and stop
  python3 fetch.py get                        download the default set (skips files already present and verified)
  python3 fetch.py get hdri:brown_photostudio_02 texture:asphalt_02 model:food_lime_01   (named assets only)

Terms (https://polyhaven.com/license): CC0, no attribution required; the API asks clients to identify themselves and
not to scrape, so this fetches only the short list below, once. Credit: "Textures, HDRIs and models from Poly Haven".
"""
import hashlib
import json
import os
import sys
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
API = 'https://api.polyhaven.com'
UA = 'take-one-asset-fetcher/1.0'

# kind:id -> (name the scene uses, resolution)
DEFAULT = {
    'hdri:brown_photostudio_02': ('studio_warm', '2k'),
    'hdri:ferndale_studio_07': ('studio_soft', '2k'),
    'hdri:cyclorama_hard_light': ('studio_hard', '2k'),
    'texture:asphalt_02': ('asphalt', '2k'),
    'texture:brushed_concrete_03': ('concrete', '2k'),
    'texture:brick_wall_005': ('brick', '2k'),
    'texture:anti_skid_tiles': ('tiles', '2k'),
    'model:food_lime_01': ('lime_whole', '2k'),
    'model:lemon': ('lemon', '2k'),
}
TEXTURE_MAPS = {'diff': 'Diffuse', 'nor': 'nor_gl', 'rough': 'Rough', 'disp': 'Displacement'}


def get_json(path):
    req = urllib.request.Request(API + path, headers={'User-Agent': UA})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.load(r)


def download(url, dest, md5=None):
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    if os.path.isfile(dest) and (not md5 or hashlib.md5(open(dest, 'rb').read()).hexdigest() == md5):
        return 0
    req = urllib.request.Request(url, headers={'User-Agent': UA})
    h = hashlib.md5()
    n = 0
    tmp = dest + '.part'
    with urllib.request.urlopen(req, timeout=120) as r, open(tmp, 'wb') as fh:
        while True:
            chunk = r.read(1 << 20)
            if not chunk:
                break
            fh.write(chunk)
            h.update(chunk)
            n += len(chunk)
    if md5 and h.hexdigest() != md5:
        os.remove(tmp)
        raise RuntimeError('checksum mismatch for %s' % url)
    os.replace(tmp, dest)
    return n


def files_for(kind, aid, res):
    """[(url, relative dest, size, md5)] for one asset, plus the manifest fields to record."""
    meta = get_json('/files/%s' % aid)
    out = []
    if kind == 'hdri':
        f = meta['hdri'][res]['hdr']
        out.append((f['url'], 'hdris/%s_%s.hdr' % (aid, res), f['size'], f['md5']))
        entry = {'file': 'hdris/%s_%s.hdr' % (aid, res)}
    elif kind == 'texture':
        entry = {}
        for key, name in TEXTURE_MAPS.items():
            if name not in meta:
                continue
            f = meta[name][res].get('jpg') or meta[name][res].get('png')
            ext = 'jpg' if 'jpg' in meta[name][res] else 'png'
            out.append((f['url'], 'textures/%s/%s.%s' % (aid, key, ext), f['size'], f['md5']))
            entry[key] = 'textures/%s/%s.%s' % (aid, key, ext)
    else:
        g = meta['gltf'][res]['gltf']
        base = 'models/%s/' % aid
        out.append((g['url'], base + os.path.basename(g['url']), g['size'], g['md5']))
        for rel, inc in (g.get('include') or {}).items():
            out.append((inc['url'], base + rel, inc['size'], inc['md5']))
        entry = {'file': base + os.path.basename(g['url'])}
    info = get_json('/info/%s' % aid)
    entry.update({'license': 'CC0 (Poly Haven)', 'source': 'https://polyhaven.com/a/%s' % aid,
                  'author': ', '.join((info.get('authors') or {}).keys()), 'id': aid, 'resolution': res})
    return out, entry


def main():
    cmd = sys.argv[1] if len(sys.argv) > 1 else 'plan'
    wanted = {}
    named = [a for a in sys.argv[2:] if ':' in a]
    for key, (name, res) in DEFAULT.items():
        if not named or key in named:
            wanted[key] = (name, res)
    for key in named:
        if key not in wanted:
            wanted[key] = (key.split(':')[1], '2k')
    plan, total = [], 0
    for key, (name, res) in wanted.items():
        kind, aid = key.split(':')
        files, entry = files_for(kind, aid, res)
        size = sum(f[2] for f in files)
        total += size
        plan.append((kind, name, files, entry))
        print('%-8s %-22s %-28s %6.1f MB, %d file(s)' % (kind, name, aid, size / 1e6, len(files)))
    print('total %.1f MB' % (total / 1e6))
    if cmd != 'get':
        return
    mpath = os.path.join(HERE, 'manifest.json')
    manifest = json.load(open(mpath)) if os.path.isfile(mpath) else {}
    for kind, name, files, entry in plan:
        for url, rel, size, md5 in files:
            got = download(url, os.path.join(HERE, rel), md5)
            print('  %s %s' % ('fetched' if got else 'have   ', rel))
        manifest.setdefault({'hdri': 'hdris', 'texture': 'textures', 'model': 'models'}[kind], {})[name] = entry
    with open(mpath, 'w', encoding='utf-8') as fh:
        json.dump(manifest, fh, indent=2)
    print('manifest updated:', mpath)


if __name__ == '__main__':
    main()
