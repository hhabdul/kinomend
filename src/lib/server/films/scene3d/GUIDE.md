# Writing a scene with the Take One kit

A scene script builds and animates one shot. It runs in Blender (Python) with these names ready to use:
`k` (the kit), `bpy`, `bmesh`, `math`, `random`, `Vector`, `Euler`, `SHOT` (the shot's words), `CAST` (figure specs by
id), `FPS` (30) and `FRAMES` (the shot's length in frames, numbered 0 to FRAMES - 1).

Units are metres. Headings are compass degrees: 0 faces +Y, 90 faces +X, 180 faces -Y. Boxes, cylinders and cones
stand on their `loc` (the centre of their bottom face, so z = 0 is on the ground); spheres are placed by their centre.
`rot` is in degrees. Colours are '#rrggbb' hex or a plain name (red, navy, cream...).

## World
- `k.world(preset, sun=230, haze=0)`: preset day, morning, golden, dusk, night, overcast, studio or interior.
  It draws the sky and its light. Don't build a sky out of boxes or planes behind the action: a wall that big
  blocks the sun and the sky light, and everything in front of it turns dark.
  `sun` is the compass direction the light comes from. `haze` 0..1 adds air in the distance.
- `k.ground(kind, c=None)`: grass, meadow, sand, dirt, stone, concrete, asphalt, snow, wood, tiles, carpet, moon or water.
- `k.grass(area=(x0, y0, x1, y1), count=1500, clear=[(x, y, r)])`: grass tufts near the camera, so the ground has texture.
- `k.light(kind, loc, c, power, size, aim)`: point, spot or area lamp (power in watts; a room lamp is about 100-300).

## Shapes (each returns a Blender object)
- `k.box(size=(w, d, h), loc, mat, rot, bevel=0.03)`, `k.cyl(r, h, loc, mat, rot, r2=None)`, `k.cone(r, h, loc, mat, rot)`,
  `k.sphere(r, loc, mat, scale=(1, 1, 1), rot)`, `k.capsule(r, h, loc, mat, rot)`, `k.torus(R, r, loc, mat, rot)`,
  `k.plane(size=(w, d), loc, mat, rot)`.
- `k.mat(c, rough=0.55, metal=0, emit=0, glass=False)`: a material (pass it as `mat`, or pass a colour string instead).
  `emit` makes it glow (screens, lamps, lit windows, magic).
- `k.group(name, loc, rot)` and `k.parent(child_or_list, group)`: parts that move together.
- `k.hide(obj)`.

## Ready-made props (each returns its root object, which you can move)
- `k.tree(loc, height=6, kind='round' | 'pine' | 'bare')`, `k.bush(loc, size)`, `k.rock(loc, size)`, `k.flowers(loc, area, count)`
- `k.scatter(kind, count, area=(x0, y0, x1, y1), seed, clear=[(x, y, r)], size=1)`: many trees, pines, bushes, rocks or flowers.
- `k.hill(loc, radius, height)`, `k.mountain(loc, radius, height, c, snow=True)` (far away: y 250+), `k.cloud(loc, size)`,
  `k.water(size=(w, d), loc)`.
- `k.building(loc, size=(w, d, h), c, roof='flat' | 'gable', windows=True, lit=None, heading)`, `k.house(loc, c, roof_c, heading)`.
- `k.road(start=(x, y), end=(x, y), width=7)`, `k.fence(start, end, height)`, `k.lamp_post(loc, height)`.
- `k.car(loc, c, heading, kind='sedan' | 'van' | 'truck')`, `k.bench(loc, heading)`, `k.table(loc, size, height)`, `k.chair(loc, heading)`.

## Motion for objects
- `k.path(obj, points=[(x, y), ...], start, end, face=True)`: drive or carry something along a route (a car's wheels roll).
- `k.move(obj, keys=[(frame, loc), (frame, loc, rot), (frame, loc, rot, scale)])`: eased keyframes.
- `k.spin(obj, axis='z', turns=1, start, end)`, `k.bob(obj, height=0.1, period=2, axis='z')`.
- `k.weather(kind, count, area, top=12)`: snow, rain, dust, leaves or petals, looping through the shot.
- `k.frame(seconds)`: seconds from the start of the shot to a frame number.

## Cast
- `fig = k.figure(id, loc, heading)`: a cast member from CAST (people, robots and four-legged animals). It looks the
  same in every shot of the film. Never build a cast member from primitives; never change their colours.
- `k.extra(loc, heading, seed)`: a passer-by in plain clothes (for crowds, a waiter, a driver).
- Actions (each takes start and end frames; leave them out for the whole shot):
  `fig.walk(to=(x, y))` or `fig.walk(path=[...])`, `fig.run(...)`, `fig.idle()`, `fig.talk()`, `fig.wave()`,
  `fig.point(at=(x, y, z))`, `fig.reach(at=(x, y, z))`, `fig.sit(seat=0.45)`, `fig.kneel()`, `fig.cheer()`, `fig.jump()`,
  `fig.dance()`, `fig.look_around()`, `fig.nod()`, `fig.think()`, `fig.clap()`, `fig.turn(heading)`, `fig.look(at=(x, y, z))`
  (head only, on top of another action), `fig.hold(obj, hand='right')`.
  Animals: walk, run, idle, sit, jump, look_around. A figure is about 1.7 m tall; an animal's height is its back.
- `fig.aim('head' | 'chest')` is the height to aim a camera at.

## Camera (call once)
- `k.camera(target=fig_or_obj_or_point, size=None, move=None, angle=None, height=None, distance=None, lens=None, follow=None)`
  size and move default to the shot's own (SHOT['size'], SHOT['move']); keep them unless the words need otherwise.
  `angle` is the compass direction from the target to the camera (a figure facing heading h is seen from the front at
  angle h, three-quarter at h ± 30). The framing distance is automatic from the size. `follow` keeps a walking or
  running figure framed (on by default for one that moves).

## Rules
- Stage exactly what the shot's words say, in the film's look, so it reads at a glance: one clear subject, a
  foreground, middle ground and background, and something that gives scale (a door, a tree, a person, a car).
- Something visibly moves for the whole shot: the cast acting, a vehicle, water, weather, the camera.
- Keep the set where the camera looks; put far things far (mountains 250 m+) and fill the frame edges (trees, buildings).
- No text, letters, numbers, signs, logos or screens with words anywhere.
- Keep it light: up to about 60 scattered trees, 8000 grass tufts, 1500 weather particles, 20 extras.
- Use only the names above, `bpy` and `bmesh` for a custom shape, and `math`/`random`. No imports of other modules, no
  files, no classes, no `match`, no names that start with `_`, no `with`, no `getattr`, no `**arguments`, and f-strings
  rather than `.format`. Blender operators only written out in full, as `bpy.ops.mesh.<name>(...)` (or `object`,
  `transform`, `curve`, `material`, `uv`); never keep `bpy.ops` in a name.
- `k.camera` moves are exactly: push_in, pull_out, pan_left, pan_right, tilt_up, tilt_down, drift, static, orbit,
  orbit_left, dolly_left, dolly_right, crane_up, crane_down, handheld. For a prop, pass the object itself as `target`
  (the camera then frames all of it); a point in the air frames nothing. `fstop=` sets depth of field, `focus_to=` pulls
  focus to a second object or point.
- The studio checks every shot with numbers (subject in frame and not cut off, nothing floating or buried, camera not
  inside anything, not black or blown out) and sends you what failed; fix exactly that.

## Product shots (photoreal: when the shot is a packaged product)
Used with the job's `engine: cycles`; a product stands at the origin, the camera on the -Y side (`angle=180`).
- `k.product_world()`, `k.studio_floor()` (glossy dark floor), `k.studio(loc)` (strip softboxes, top light, accent rims
  and a glow card), `k.softbox(loc, size=(w, h), aim, power, c)`, `k.glow_card(loc, size, c, strength)`.
- `k.can(loc, label='nova_volt', heading=180, fog=0.5)`: a real 473 mL aluminium can with its printed label. `label` is a
  name from the asset list; there is no other way to name a picture. `k.droplets(can, count, micro, runs)`:
  condensation. `k.floor_drops(centre, radius, count)`: water on the floor.
- `k.ice(loc, size, rot, seed)`, `k.lime(loc, r, rot)`, `k.spray(centre, count, speed, start, end)`: liquid thrown
  from a point on ballistic paths, `k.bolt(a, b, seed)` and `k.flash(bolt, [frames])`: a flickering lightning arc.
- A product shot shows the product large, sharp where it matters, lit by soft boxes: never a flat colour.
