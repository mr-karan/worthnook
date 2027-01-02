"""Worthnook's README photographs. Model dimensions are in centimetres."""
import sys
from random import Random
from math import cos, sin, radians, pi
from pathlib import Path

import bpy
from mathutils import Vector

ROOT = Path(__file__).resolve().parents[2]
SHOTS = ROOT / "mobile/build/phone"
OUT = Path(__file__).resolve().parent


def place(name, parent, xyz, angles=(0, 0, 0), data=None):
    obj = bpy.data.objects.new(name, data)
    scene.collection.objects.link(obj)
    obj.parent = parent
    obj.location = xyz
    obj.rotation_euler = tuple(map(radians, angles))
    return obj


def material(name, rgb, metal=0, rough=.38):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    shader = mat.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value = (*rgb, 1)
    shader.inputs["Metallic"].default_value = metal
    shader.inputs["Roughness"].default_value = rough
    return mat


def texture(path, paper=False):
    # The screenshot emits through a weakly reflecting layer of coated glass.
    mat = material(path.stem, (0, 0, 0), rough=.78 if paper else .095)
    nodes = mat.node_tree.nodes
    shader = nodes.get("Principled BSDF")
    image = nodes.new("ShaderNodeTexImage")
    image.image = bpy.data.images.load(str(path))
    image.extension = "EXTEND"
    if not paper:
        shader.inputs["Emission Strength"].default_value = 1
        shader.inputs["IOR"].default_value = 1.12
    mat.node_tree.links.new(image.outputs["Color"], shader.inputs["Base Color" if paper else "Emission Color"])
    w, h = image.image.size
    return mat, w / h


def mesh(name, parent, xyz, points, faces, mat, angles=(0, 0, 0)):
    data = bpy.data.meshes.new(name)
    data.from_pydata(points, [], faces)
    data.materials.append(mat)
    return place(name, parent, xyz, angles, data)


def slab(parent, mat, xyz, size, radius, bevel=0, angles=(0, 0, 0)):
    """Round corners independently of the bevel around the lip."""
    w, h, d = size
    ring = []
    for quadrant, (x, y) in enumerate(((1, 1), (-1, 1), (-1, -1), (1, -1))):
        for i in range(17):
            a = (quadrant + i / 16) * pi / 2
            ring.append((x * (w / 2 - radius) + radius * cos(a),
                         y * (h / 2 - radius) + radius * sin(a)))
    n = len(ring)
    points = [(x, y, z) for z in (-d / 2, d / 2) for x, y in ring]
    faces = [(i, (i+1) % n, (i+1) % n + n, i+n) for i in range(n)]
    faces.extend([tuple(reversed(range(n))), tuple(range(n, 2*n))])
    obj = mesh(mat.name, parent, xyz, points, faces, mat, angles)
    if bevel:
        edge = obj.modifiers.new("Lip", "BEVEL")
        edge.width, edge.segments = bevel, 6
        edge.harden_normals = True
        obj.modifiers.new("Normals", "WEIGHTED_NORMAL")
    return obj


def screen(parent, mat, xyz, width, ratio, radius):
    h = width / ratio
    obj = slab(parent, mat, xyz, (width, h, .004), radius)
    uv = obj.data.uv_layers.new()
    for loop in obj.data.loops:
        x, y, _ = obj.data.vertices[loop.vertex_index].co
        uv.data[loop.index].uv = (.5 + x / width, .5 + y / h)
    obj.visible_diffuse = False


def laptop(path, location, yaw):
    panel, aspect = texture(path)
    w, h = 30, 30 / aspect
    base = place("Laptop", None, location, (0, 0, yaw))
    slab(base, rubber, (0, -10, .1), (29, 19, .2), 1, .09)
    slab(base, alloy, (0, -10, .62), (31.3, 21.6, 1), 1.1, .36)
    slab(base, silver, (0, -10, 1.065), (31.25, 21.56, .14), 1.08, .06)
    slab(base, alloy, (0, -20.77, 1.03), (9, .18, .19), .08, .075)
    slab(base, alloy, (0, -16.21, 1.139), (12.8, 7.53, .009), .55)
    slab(base, silver, (0, -16.21, 1.145), (12.67, 7.4, .009), .51)
    slab(base, rubber, (0, -6.66, 1.15), (27.6, 10.22, .1), .36, .04)
    # Each row spans fifteen key units, including the wider modifier keys.
    rows = [[1] * 15, [1] * 13 + [2], [1.5] + [1] * 12 + [1.5],
            [1.75] + [1] * 11 + [2.25], [2.25] + [1] * 10 + [2.75],
            [1, 1, 1, 1.25, 5.5, 1.25, 1, 1, 1, 1]]
    legends = [
        ["esc"] + [f"F{i}" for i in range(1, 13)] + ["", ""],
        list("`1234567890-=") + ["delete"],
        ["tab"] + list("QWERTYUIOP[]") + ["|"],
        ["caps"] + list("ASDFGHJKL;'") + ["enter"],
        ["shift"] + list("ZXCVBNM,./") + ["shift"],
        ["fn", "ctrl", "alt", "super", "", "super", "alt", "<", "v", ">"],
    ]
    white = material("Legends", (.89, .91, .89))
    for row, widths in enumerate(rows):
        x = -13.5
        y = -2.24 if not row else -2.04 - row * 1.77
        for units, label in zip(widths, legends[row], strict=True):
            slab(base, key, (x + .9 * units, y, 1.26),
                 (1.8 * units - .15, 1 if not row else 1.61, .25), .19, .09)
            if label:
                letters = bpy.data.curves.new("Legend", "FONT")
                letters.body = label
                letters.align_x, letters.align_y = "CENTER", "CENTER"
                letters.size = .39 if len(label) == 1 else .25
                letters.materials.append(white)
                place(label, base, (x + .9 * units, y, 1.39), data=letters)
            x += 1.8 * units
    for y in (-2, -3.5, -5):
        slab(base, rubber, (-15.65, y, .64), (.32, .92, .018), .15, angles=(0, -90, 0))
    slab(base, rubber, (0, 0, 1.18), (25, 1.12, .65), .34, .3)
    lid = place("Display", base, (0, 0, 1.35), (80, 0, 0))
    centre = h / 2 + .88
    slab(lid, silver, (0, centre, 0), (31.3, h + 1.7, .52), .91, .185)
    slab(lid, rubber, (0, centre, .23), (31.15, h + 1.56, .18), .84, .08)
    slab(lid, glass, (0, centre, .323), (31, h + 1.41, .039), .77, .017)
    screen(lid, panel, (0, centre + .065, .347), w, aspect, .32)
    slab(lid, lens, (0, centre + h / 2 + .4, .35), (.2, .2, .01), .099)


def phone(path, location, tilt, yaw):
    panel, aspect = texture(path)
    w, h = 7.1, 7.1 / aspect
    body = place("Phone", None, location, (tilt, 0, yaw))
    slab(body, alloy, (0, 0, 0), (w + .6, h + .6, .84), 1.46, .18)
    slab(body, silver, (0, 0, .32), (w + .54, h + .54, .2), 1.43, .088)
    slab(body, glass, (0, 0, .41), (w + .46, h + .46, .15), 1.39, .073)
    screen(body, panel, (0, 0, .49), w, aspect, 1.16)
    for side, y, length in [(-1, 4.9, .73), (-1, 3.1, 1.42), (-1, 1.38, 1.42), (1, 2.46, 2.2)]:
        slab(body, silver, (side * 3.865, y, 0), (.31, length, .13), .15, .05, (0, 90, 0))
    slab(body, glass, (0, h / 2 - .57, .5), (2.1, .61, .014), .3)
    slab(body, lens, (.74, h / 2 - .57, .51), (.29, .29, .01), .144)


def camera(position, target, lens_mm):
    cam = place("Camera", None, position, data=bpy.data.cameras.new("Camera"))
    cam.rotation_euler = (Vector(target) - cam.location).to_track_quat("-Z", "Y").to_euler()
    cam.data.lens = lens_mm
    scene.camera = cam


def light(position, target, size, watts, color):
    data = bpy.data.lights.new("Softbox", "AREA")
    data.energy, data.color = watts, color
    data.shape, data.size, data.size_y = "RECTANGLE", *size
    lamp = place("Softbox", None, position, data=data)
    lamp.rotation_euler = (Vector(target) - lamp.location).to_track_quat("-Z", "Y").to_euler()


def studio(dark, name):
    scene.world = bpy.data.worlds.new("Studio")
    scene.world.color = (.055, .08, .09) if dark else (.25, .27, .29)
    desk = material("Surface", (.013, .046, .042) if dark else (.57, .745, .675), rough=.65)
    if name == "receipt":
        desk = material("Table", (.735, .595, .475), rough=.75)
    if name == "plan":
        desk = material("Sand", (.83, .62, .36), rough=.7)
    # A continuous sweep removes the horizon where the floor becomes the backdrop.
    profile = [(-100, 0)] + [(10 + 22 * sin(i*pi/64), 22 * (1-cos(i*pi/64))) for i in range(33)] + [(32, 90)]
    sweep = mesh("Sweep", None, (0, 0, 0),
                 [(x, y, z) for y, z in profile for x in (-100, 100)],
                 [(i, i+1, i+3, i+2) for i in range(0, 2*len(profile)-2, 2)], desk)
    for face in sweep.data.polygons:
        face.use_smooth = True
    if name == "receipt":
        light((-31, 9, 34), (0, 0, 0), (16, 16), 16300, (1, .93, .84))
        light((24, 7, 31), (0, 0, 0), (18, 24), 5900, (.83, .88, 1))
        return
    light((-32, -24, 46), (0, 0, 0), (24, 32), 24500 if dark else 18500, (1, .94, .85))
    light((36, 12, 25), (0, -8, 7), (14, 32), 9800, (.63, .9, 1))
    if dark:
        light((14, 14, 27), (9, 0, 14), (14, 6), 16000, (.34, .97, .82))
    light((-13, 23, 30), (-8, 0, 0), (32, 8), 7300, (.52, 1, .8))


def coffee():
    # Revolve a porcelain cup and the coffee surface around the same axis.
    def lathe(mat, profile):
        n = 128
        points = [(r*cos(2*pi*i/n), r*sin(2*pi*i/n), z) for r, z in profile for i in range(n)]
        faces = [(j+i, j+(i+1)%n, j+n+(i+1)%n, j+n+i)
                 for j in range(0, len(points)-n, n) for i in range(n)]
        obj = mesh("Cup", None, (-12.1, 5.75, 0), points, faces, mat)
        for face in obj.data.polygons:
            face.use_smooth = True

    porcelain = material("Celadon", (.38, .655, .565), rough=.23)
    lathe(porcelain, [(0, 0), (2.2, 0), (2.3, .15), (2.3, .4), (3.4, 1.25),
                      (4.1, 2.5), (4.38, 4), (4.42, 5.3), (4.38, 5.4),
                      (4.25, 5.44), (4.13, 5.39), (4.08, 5.3), (4, 3), (0, .5)])
    lathe(material("Crema", (.4, .175, .05), rough=.42),
          [(4.1, 4.9), (4, 4.86), (3.74, 4.814), (3.6, 4.8)])
    brew = material("Coffee", (.042, .009, .002), rough=.115)
    lathe(brew, [(4.1, 4.9), (4, 4.84), (3.8, 4.815), (0, 4.815)])
    random = Random(42)
    for i in range(110):
        a, r = random.uniform(-1.5, .1), random.uniform(3.78, 4.02)
        bpy.ops.mesh.primitive_uv_sphere_add(segments=12, ring_count=8, radius=random.uniform(.015, .07),
                                             location=(-12.1 + r*cos(a), 5.75 + r*sin(a), 4.83))
        bpy.context.object.data.materials.append(brew)


def receipt():
    coffee()
    # This is the fixture the simulator passed to the phone's receipt reader.
    paper, aspect = texture(ROOT / "mobile/integration_test/receipts/paper.png", paper=True)
    points, faces = [], []
    n = 100
    for i in range(n + 1):
        t = i / n
        curl = .03 + .46 * (2*t-1)**4 + .055 * sin(5*pi*t)**2
        for x in (-4, 4):
            points.append((x, 8 * (t - .5) / aspect, curl))
        if i:
            j = i * 2
            faces.append((j-2, j-1, j+1, j))
    slip = mesh("Receipt", None, (-3.56, .48, 0), points, faces, paper, (0, 0, 8))
    uv = slip.data.uv_layers.new()
    for loop in slip.data.loops:
        row, side = divmod(loop.vertex_index, 2)
        uv.data[loop.index].uv = (side, row / n)
    slip.modifiers.new("Paper", "SOLIDIFY").thickness = .018
    phone(SHOTS / "places/04-paper.png", (6.32, .2, .425), 0, -10)
    camera((0, -19, 55), (0, -.12, 0), 80)


def compose(name):
    dark = name.endswith("-dark")
    studio(dark, name)
    if name.startswith("hero"):
        laptop(ROOT / f"website/site/media/{name}.webp", (-4.8, 0, 0), 18)
        phone(SHOTS / ("dark" if dark else "light") / "overview.png", (13.15, -20.4, 8), 82, -18)
        camera((0, -111, 24), (-.45, -4, 8.35), 80)
    elif name == "receipt":
        receipt()
    elif name == "plan":
        laptop(ROOT / "server/webapp/public/screenshots/plan-wide.png", (0, 0, 0), -23)
        camera((5.11, -65, 26), (5.09, 1, 16.32), 96)
        scene.camera.rotation_euler.rotate_axis("Z", radians(-4.7))


names = sys.argv[sys.argv.index("--") + 1:]
for name in names or ["hero", "hero-dark", "plan", "receipt"]:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.render.threads_mode, scene.render.threads = "FIXED", 5
    scene.cycles.samples = 16
    scene.cycles.max_bounces = 4
    scene.cycles.use_denoising = True
    scene.view_settings.view_transform = "Standard"
    scene.render.filter_size = 1.1
    scene.render.resolution_x = 1920
    scene.render.resolution_y = 1296 if name == "receipt" else 1200
    scene.render.image_settings.file_format = "WEBP"
    scene.render.image_settings.quality = 94
    scene.render.filepath = str(OUT / f"{name}.webp")
    silver = material("Aluminium", (.55, .595, .635), .83, .29)
    alloy = material("Titanium", (.225, .24, .255), .82, .24)
    key = material("Keycap", (.009, .011, .014), .08, .53)
    rubber = material("Rubber", (.008, .009, .011), rough=.58)
    glass = material("Glass", (.004, .005, .007), rough=.115)
    lens = material("Lens", (.013, .028, .068), .48, .09)
    compose(name)
    bpy.ops.render.render(write_still=True)
