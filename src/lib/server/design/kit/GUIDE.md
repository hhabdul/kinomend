# Writing a design with the Kinomend motion kit

A design script makes one finished piece of motion design (an ad, a promo, an explainer card) in Blender. It runs
with these names ready: `k` (the kit), `math`, `random`, `W` and `H` (the frame in pixels), `FPS`, `SECONDS` (the
piece's length), `VOICE` (the spoken lines: a list of `{'text', 'start', 'end'}` in seconds) and `ASSETS` (the
footage and pictures you were given, by name: `{'kind': 'video' | 'image', 'w', 'h', 'seconds'}`).

Positions are frame pixels: x from the left, y from the top, (W/2, H/2) is the centre. Times are seconds from the
start. Colours are '#rrggbb', '#rrggbbaa' (with transparency) or a plain name. Layers made later draw on top.
Only `import math` and `import random` are allowed; there is no file, network or other module access. After a dot,
use only what this guide names (the `k.` functions, the layer and phone methods, `ph.sw`/`ph.sh`), math and random,
and everyday string, list and dict methods: anything else, setting an attribute, `.format` and `match` are refused.
Build text with `+` or `%`, or f-strings with plain names.

## Layers (each returns a layer you can animate)
- `k.background(top, bottom=None)`: the colour behind everything (two colours: a vertical gradient).
- `k.footage(name, x, y, w, h, t=0, trim=0, radius=0, parent=None, window=False, shape='rect', focus=(0.5, 0.5), push=1.06, until=None, bright=1, sat=1)`:
  a clip (or picture) from ASSETS filling the box centred on (x, y), cropped to fill (no bars). Leave the box out to
  fill the frame. It starts playing at `t`, `trim` seconds into the clip, and shows until `until`. `push` is a slow
  push-in over its life (1 = none). `focus` keeps that point of the clip in the crop. `bright`/`sat` grade it
  (bright 0.7 darkens for words on top). `window=True` shows the clip as if it filled the frame, seen through this
  shape.
- `k.picture(name, x, y, w=None, h=None, radius=0, parent=None, shadow=0)`: a picture (logo, icon, screenshot), keeps
  its shape. A picture named `logo` is the brand's real logo: always use it, never redraw it.
- `k.rect(x, y, w, h, color, radius=0, parent=None, shadow=0)`: a rounded card; `shadow` is a soft drop shadow (blur px).
- `k.circle(x, y, r, color, parent=None, ring=0)`: a disc, or an outline `ring` pixels thick.
- `k.shade(where='bottom' | 'top' | 'full', strength=0.65, size=0.5)`: a dark gradient so words read on footage.
- `k.text(words, x, y, size=72, color, weight=600, align='center' | 'left' | 'right', width=None, parent=None, spacing=0, leading=1.1)`:
  words centred on (x, y). `size` in pixels, `weight` 300..900, `width` wraps lines.
- `k.words(line, x, y, size=72, t=0, every=0.08, kind='rise', color, weight=700, align, width, parent, dur=0.45, accent=None, accent_color=None)`:
  kinetic type: the line comes in word by word from `t`. `accent` (a word or list) is drawn in `accent_color`.
  Returns a group: `.exit()` takes the whole line out.
- `k.counter(x, y, values, times, size=96, color, weight=800, parent=None, prefix='', suffix='')`: a number that rolls
  to `values[i]` at `times[i]` (rep 9 to 10, 120 g, 4.8 stars).
- `k.check(x, y, size=80, t=0, color='#ffffff', circle_color=None, dur=0.35, parent=None)`: a checkmark drawn on at `t`,
  in a circle that pops in when `circle_color` is given.
- `k.group(x, y, w, h, parent=None)`: an empty group; put layers in it with `parent=` (they use the group's own pixels,
  top-left 0, 0) and move them together.

## Devices
- `ph = k.phone(x, y, height, body='#16171a', screen='#ffffff')`: a real 3D phone. Its screen is `ph.sw` (390) by
  `ph.sh` points; put layers on it with `parent=ph`, in screen points (a 390-wide UI, like a real app). Move it like
  any layer: `turn=` and `tilt=` tip it in 3D.
- `page = ph.flip(t, dur=0.7, color)`: turns the phone over to a new screen in `color` and returns it: put the new
  screen's layers on it with `parent=page`.
- `ph.sheen(t, dur=0.6, strength=0.35)`: a band of light sweeping across the glass.

## Moving things
- `layer.enter(kind, t, dur=0.5)` and `layer.exit(kind, t, dur=0.4)`: kind fade, rise, drop, pop, zoom, slide_left (comes
  from the right), slide_right, flip or spin. A layer that enters is hidden before it.
- `layer.to(t, dur, ease='smooth', x=, y=, scale=, sx=, sy=, rot=, turn=, tilt=, opacity=, depth=)`: moves from what it
  is doing at `t` to these values at `t + dur`. Eases: smooth, out, in, inout, snap (fast then settles), back
  (overshoots), bounce, elastic, linear, hold.
- `layer.set(t, ...)`: jumps at `t`. `layer.show(t0, t1=None)`, `layer.hide(t)`.
- `k.reveal(name, kind='circle' | 'wipe' | 'iris', t, dur=0.6, x, y, angle=-25, trim=0, bright, sat)`: brings in a
  clip over everything: a circle growing from (x, y) (start it where the action is, like a checkmark), a diagonal
  wipe, or an iris. After it, everything under it is gone and the clip fills the frame.
- `k.camera(t, dur, ease, x=, y=, zoom=, roll=, orbit=, tilt=)`: moves the camera (zoom 1 = the whole frame; zoom 3
  on the phone's screen then back to 1 is a pull-back). `k.shake(t0, t1, amount=6)`: a hand-held wobble.
- `k.sound(name, t)`: a sound at `t`: whoosh, riser, boom, punch, drop, pop, ding or glitch. Checks, flips and reveals
  get a sound automatically when you don't put one near them.

## Craft: what makes it good
These come from motion-design ads that work. Follow them.
1. **One premise, shown in one picture.** Decide the single idea. Show it so it's understood with the sound off
   (a shared dish plus two portion cards with names and numbers).
2. **One concrete action per beat.** A checkmark lands, a counter goes from 9 to 10, a card lifts off the screen.
   Never a beat where nothing happens. Nothing holds still for more than about 2 seconds.
3. **Transitions grow out of the action.** The circle reveal starts at the checkmark; the shot pulls back into the
   phone; a wipe follows the direction things were moving. Plain crossfades are a last resort.
4. **Real footage for the world, the kit for the product.** Never draw people, food or places with shapes: use the
   footage you were given. Draw interfaces, cards, numbers and type with the kit. If no footage fits a beat, make that
   beat pure design (type, cards, the phone) rather than a fake picture.
5. **Words on screen are short** (2 to 6 words a line), big (at least 64 px on a 1080-wide frame for headlines, 34+ on a
   phone screen), weight 700+ for headlines, and timed to the voice: a line appears as it is said. Two beats for a
   hook ("Same dinner." then "Different goals?").
6. **Readable always:** keep words inside the safe area (5% from the sides, 4% from top and bottom), on a shade or a
   solid card over footage (or footage darkened with `bright=0.6` or less), fully on a card or clear of it (never
   half on), and never over the phone's buttons or another line of words. The layout checks report each of these.
7. **The brand lands at about 80% of the length** (the logo picture, the name, the address or tagline), and the last
   frame holds it to the end.
8. **Sound is cut to the picture:** a sound on every flip, check, reveal and the logo; the music drops under speech
   by itself.
9. **Motion is eased and layered:** things come in with snap or back, the camera drifts (zoom 1.0 to 1.04), layers
   move at slightly different times. Use `push` on footage so no clip is a still picture.
10. **Honest:** sample data in a mock interface uses made-up names and numbers that look real, never a real person's
    data, and never claims the product can do something it can't.

## Example (a 15 s vertical ad, abridged)
```python
k.background('#0e0e10')
food = k.footage('dinner', t=0, push=1.08, bright=0.85, until=3.2)
k.shade('bottom', 0.75, 0.5).show(0, 3.2)
l1 = k.words('Same dinner.', W/2, H*0.72, size=112, t=0.2, weight=800)
l2 = k.words('Different goals?', W/2, H*0.72 + 140, size=112, t=1.0, weight=800, accent='goals?', accent_color='#ffb020')
l1.exit('fade', 2.8, 0.3); l2.exit('fade', 2.8, 0.3)
ph = k.phone(W/2, H/2 + 60, height=1400)
ph.enter('zoom', 3.0, 0.6)
k.camera(3.0, 1.4, 'smooth', zoom=1.0)
k.footage('dinner', 195, 260, 360, 300, t=3.0, radius=24, parent=ph, push=1.0)
card = k.rect(110, 520, 170, 120, '#ffffff', 22, parent=ph, shadow=24)
card.enter('rise', 3.8, 0.4)
k.text('Maya', 110, 495, 26, '#111111', 700, parent=ph)
k.counter(110, 545, [0, 120], [3.8, 4.2], size=38, color='#111111', parent=ph, suffix=' g')
page = ph.flip(6.0, 0.7, '#f6f6f6')
k.check(60, 200, 40, t=6.9, circle_color='#2bb673', parent=page)
k.reveal('gym', 'circle', t=8.0, dur=0.6, x=W/2, y=H*0.4)
logo = k.picture('logo', W/2, H*0.42, w=280, radius=62)
logo.enter('spin', 12.0, 0.7)
k.text('yourapp.com', W/2, H*0.42 + 260, 52, '#ffffff', 600).enter('rise', 12.4, 0.5)
```
