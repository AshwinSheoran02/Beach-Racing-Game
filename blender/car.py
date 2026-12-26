"""Builds the lifted beach racer in Blender and exports public/models/car.glb.

Run:  python3 blender/car.py          (with `pip install bpy scipy`)
or:   blender -b -P blender/car.py
Coordinates in this file are the game's: x sideways, y up, z forward, metres.
"""
import bpy, bmesh, math, os
import numpy as np
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree
from mathutils.interpolate import poly_3d_calc
from scipy.interpolate import PchipInterpolator as Curve

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
V = lambda x, y, z: Vector((x, -z, y))  # game axes to Blender axes

COLORS = dict(paint=(.8, .1, .06), glass=(.01, .015, .02), trim=(.02, .02, .022), gap=(.004, .004, .004),
              lens=(.03, .032, .035), head=(1, .95, .8), tail=(1, .03, .01), red=(.25, .005, .005),
              tyre=(.02, .02, .021), rim=(.55, .57, .6), disc=(.35, .35, .36), caliper=(.75, .05, .02), chrome=(.8, .8, .8), stripe=(.95, .9, .78), decal=(1, 1, 1))
ROUGH = dict(paint=.25, glass=.05, lens=.05, red=.1, rim=.3, chrome=.1, disc=.35)
MATS = {}
for k, c in COLORS.items():
    m = MATS[k] = bpy.data.materials.new(k)
    m.use_nodes = True
    b = m.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = (*c, 1)
    b.inputs['Roughness'].default_value = ROUGH.get(k, .7)
    b.inputs['Metallic'].default_value = 1 if k in ('rim', 'chrome', 'disc') else 0
    if k in ('head', 'tail'):
        b.inputs['Emission Color'].default_value = (*c, 1); b.inputs['Emission Strength'].default_value = 3

def obj(name, verts, faces, mat):
    me = bpy.data.meshes.new(name)
    me.from_pydata([tuple(v) for v in verts], [], faces)
    o = bpy.data.objects.new(name, me); scene.collection.objects.link(o)
    me.materials.append(MATS[mat])
    bm = bmesh.new(); bm.from_mesh(me)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(me); bm.free()
    return o

def apply(o):
    dg = bpy.context.evaluated_depsgraph_get()
    me = bpy.data.meshes.new_from_object(o.evaluated_get(dg), preserve_all_data_layers=True, depsgraph=dg)
    o.modifiers.clear(); o.data = me
    return o

def boolean(o, cutter, op='DIFFERENCE', keep=False):
    m = o.modifiers.new('b', 'BOOLEAN'); m.operation = op; m.solver = 'EXACT'; m.object = cutter
    m.material_mode = 'TRANSFER'
    apply(o)
    if not keep: bpy.data.objects.remove(cutter)
    return o

def copy(o, name=None, inset=0., mat=None):
    c = o.copy(); c.data = o.data.copy(); scene.collection.objects.link(c)
    if name: c.name = name
    if inset:
        ns = [v.normal.copy() for v in c.data.vertices]
        for v, n in zip(c.data.vertices, ns): v.co -= n * inset
    if mat:
        c.data.materials.clear(); c.data.materials.append(MATS[mat])
    return c

# ---------------------------------------------------------------- shapes ---
def spline(pts, n):
    """Centripetal Catmull-Rom through control points."""
    P = [np.array(p, float) for p in pts]
    P = [2 * P[0] - P[1]] + P + [2 * P[-1] - P[-2]]
    out = []
    for i in range(1, len(P) - 2):
        p0, p1, p2, p3 = P[i - 1:i + 3]
        t = [0]
        for a, b in ((p0, p1), (p1, p2), (p2, p3)): t.append(t[-1] + max(1e-4, np.linalg.norm(b - a)) ** .5)
        for u in np.linspace(t[1], t[2], n, endpoint=False):
            A1 = (t[1]-u)/(t[1]-t[0])*p0 + (u-t[0])/(t[1]-t[0])*p1
            A2 = (t[2]-u)/(t[2]-t[1])*p1 + (u-t[1])/(t[2]-t[1])*p2
            A3 = (t[3]-u)/(t[3]-t[2])*p2 + (u-t[2])/(t[3]-t[2])*p3
            B1 = (t[2]-u)/(t[2]-t[0])*A1 + (u-t[0])/(t[2]-t[0])*A2
            B2 = (t[3]-u)/(t[3]-t[1])*A2 + (u-t[1])/(t[3]-t[1])*A3
            out.append((t[2]-u)/(t[2]-t[1])*B1 + (u-t[1])/(t[2]-t[1])*B2)
    out.append(P[-2])
    return out

def loft(name, stations, section, bow, mat, n):
    verts, faces, ring = [], [], 0
    for z in stations:
        half = spline(section(z), n)
        half[0][0] = half[-1][0] = 0
        pts = [(x, y) for x, y in half] + [(-x, y) for x, y in half[-2:0:-1]]
        ring = len(pts)
        verts += [V(x, y, z + bow(x, z)) for x, y in pts]
    for i in range(len(stations) - 1):
        for j in range(ring):
            k = (j + 1) % ring
            faces.append((i*ring+j, i*ring+k, (i+1)*ring+k, (i+1)*ring+j))
    # Caps as strips between mirrored points keep them planar and triangle friendly.
    for base in (0, (len(stations)-1)*ring):
        h = ring // 2
        for j in range(h):
            a, b = base + j, base + j + 1
            c, d = base + (ring - j - 1) % ring, base + (ring - j) % ring
            f = [a, b, c, d]
            f = list(dict.fromkeys(f))
            if len(f) > 2: faces.append(tuple(f))
    return obj(name, verts, faces, mat)

def rounded(poly, r=.25, it=3):
    for _ in range(it):
        q = []
        for i in range(len(poly)):
            a, b = np.array(poly[i]), np.array(poly[(i+1) % len(poly)])
            L = np.linalg.norm(b - a); c = min(r, .05 / max(L, 1e-6)) if it == 3 else r
            q += [tuple(a + (b-a)*c), tuple(b - (b-a)*c)]
        poly = q; r = .25; it = 0 if it == 0 else it
    return poly

def prism(poly, axis, lo, hi, mat):
    """Extrude a 2D outline. axis x: outline is (z, y). axis z: (x, y). axis y: (x, z)."""
    f = dict(x=lambda a, b, d: V(d, b, a), z=lambda a, b, d: V(a, b, d), y=lambda a, b, d: V(a, d, b))[axis]
    n = len(poly)
    return obj('cut', [f(a, b, lo) for a, b in poly] + [f(a, b, hi) for a, b in poly],
               [tuple(range(n)), tuple(range(n, 2*n))] + [(i, (i+1) % n, n+(i+1) % n, n+i) for i in range(n)], mat)

def ribbon(path, w, closed=False):
    """Outline of a thin line, for panel gaps."""
    P = [np.array(p, float) for p in path]; L, R = [], []
    for i, p in enumerate(P):
        a = P[i-1] if (i or closed) else p; b = P[(i+1) % len(P)] if (i < len(P)-1 or closed) else p
        t = (b - a) / np.linalg.norm(b - a); nrm = np.array((-t[1], t[0]))
        L.append(tuple(p + nrm*w)); R.append(tuple(p - nrm*w))
    return L + R[::-1]

mirror = lambda poly: [(-a, b) for a, b in poly]
ss = lambda a, b, x: (lambda t: t*t*(3-2*t))(min(1, max(0, (x-a)/(b-a))))

# ------------------------------------------------------------------ body ---
# The shell is modelled at road height, then raised by LIFT onto big tyres.
LIFT, TYRE, TRACK = .30, .48, .90
AX, R_ARCH, WY = 1.26, .575, TYRE - LIFT
Z = [-2.10, -2.07, -1.96, -1.6, -1.28, -.7, 0, .7, 1.28, 1.65, 1.90, 2.04, 2.10]
H = Curve(Z, [.80, .905, .955, .965, .96, .94, .925, .92, .865, .795, .715, .63, .55])
S = Curve(Z, [.72, .80, .85, .875, .88, .845, .82, .82, .815, .755, .675, .59, .51])
W = Curve(Z, [.68, .76, .83, .875, .89, .86, .85, .855, .88, .865, .80, .72, .63])
B = Curve(Z, [.42, .34, .27, .21, .20, .19, .19, .19, .20, .20, .21, .25, .31])
def body_section(z):
    h, s, w, b = H(z), S(z), W(z), B(z)
    f = .04 * sum(math.exp(-((z - a) / .43) ** 4) for a in (AX, -AX))
    return [(0, h), (.3*w, h-.002), (.58*w, h-.012), (.80*w, s+.62*(h-s)), (.93*w+f*.5, s+.14*(h-s)+.012),
            (.985*w+f, s-.03), (w+f, s-.10*(s-b)-.03), (.975*w+f, s-.45*(s-b)), (.99*w+f, s-.72*(s-b)),
            (.965*w+f*.9, b+.05), (.90*w, b+.004), (.5*w, b), (0, b)]
def body_bow(x, z):
    return -math.copysign(.20 if z > 0 else .13, z) * ss(1.35, 2.1, abs(z)) * (x / W(z)) ** 2
st = np.unique(np.concatenate([np.linspace(-2.1, -1.9, 9), np.linspace(-1.9, 1.9, 46), np.linspace(1.9, 2.1, 9)]))
body = loft('body', st, body_section, body_bow, 'paint', 3)
clean = copy(body, 'clean')          # untouched surface, the source of smooth normals
shell3 = lambda d, mat: copy(clean, 'inset', d, mat)

# ------------------------------------------------------------ greenhouse ---
GZ = [-1.85, -1.55, -1.2, -.8, -.4, 0, .2, .4, .7, 1.0, 1.12]
G = Curve(GZ, [.86, 1.00, 1.145, 1.262, 1.315, 1.322, 1.297, 1.22, 1.055, .885, .82])
XB = Curve([-1.85, -1.0, 0, 1.12], [.66, .745, .765, .74])
def cab_section(z):
    r, xb, y0 = max(G(z), .80), XB(z), .78
    k = min(1, max(0, (r - y0) / .54)); xr = xb - .20 * k
    return [(0, r), (.45*xr, r-.008*k), (.80*xr, r-.034*k), (.955*xr, r-.085*k), (xr+.035*k, r-.17*k),
            (xb-.055*k, y0+.22*k), (xb, y0+.02*k), (xb, y0-.06), (.5*xb, y0-.08), (0, y0-.08)]
def cab_bow(x, z): return (-.17 * ss(.1, .9, z) + .11 * ss(-.8, -1.7, z)) * (x / .75) ** 2
cab = loft('cabin', np.linspace(-1.85, 1.12, 38), cab_section, cab_bow, 'paint', 4)
cab_clean = copy(cab, 'cab_clean')
glass = copy(cab, 'glass', .011, 'glass')

roofline = lambda z: float(G(min(1.12, z + .13*ss(.1, .9, z+.1) - .08*ss(-.8, -1.7, z))))
def window(z0, z1, lo, gap, slant0=0., slant1=0.):
    zs = np.linspace(z0, z1, 12)
    top = [(z, max(lo + .012, roofline(z) - gap)) for z in zs]
    return [(z1 + slant1, lo + .01), (z0 + slant0, lo)] + top
door, quarter = window(.66, -.40, .905, .105, .06), window(-.485, -1.22, .915, .105, .0, -.02)
for poly in (door, quarter):
    for s in (1, -1): boolean(cab, prism(rounded(poly, it=3), 'x', *sorted((s*.40, s*1.2)), 'trim'))
boolean(cab, prism(rounded([(-.67, .875), (.67, .875), (.565, 1.05), (.475, 1.232), (0, 1.247), (-.475, 1.232), (-.565, 1.05)]), 'z', .12, 1.6, 'trim'))
boolean(cab, prism(rounded([(-.60, .945), (.60, .945), (.46, 1.205), (0, 1.222), (-.46, 1.205)]), 'z', -2.2, -.72, 'trim'))

# ------------------------------------------------- arches, lamps, grilles ---
def circle(cx, cy, r, n=48): return [(cx + r*math.cos(a), cy + r*math.sin(a)) for a in np.linspace(0, 2*math.pi, n, endpoint=False)]
parts = []
for z in (AX, -AX):
    for s in (1, -1): boolean(body, prism(circle(z, WY, R_ARCH), 'x', *sorted((s*.44, s*1.3)), 'gap'))
def insert(poly, z0, z1, d, mat, recess='gap'):
    """Cut a pocket in the body and fill it with a flush piece that follows the bodywork."""
    parts.append(boolean(shell3(d, mat), prism(poly, 'z', z0, z1, mat), 'INTERSECT'))
    if recess: boolean(body, prism(poly, 'z', z0, z1, recess))
for m in (lambda p: p, mirror):
    # One big round lamp each side, front and back, easy to read from a distance.
    insert(m(circle(.64, .625, .108, 36)), 1.70, 2.3, .012, 'chrome')
    insert(m(circle(.64, .625, .088, 32)), 1.70, 2.3, .002, 'head', None)
    insert(m(circle(.655, .765, .088, 32)), -2.3, -1.75, .010, 'trim')
    insert(m(circle(.655, .765, .070, 28)), -2.3, -1.75, .001, 'tail', None)
grille = rounded([(-.40, .575), (.40, .575), (.36, .665), (-.36, .665)])
insert(grille, 1.8, 2.3, .03, 'gap')
for x in np.linspace(-.27, .27, 5): insert([(x-.016, .58), (x+.016, .58), (x+.016, .66), (x-.016, .66)], 1.8, 2.3, .010, 'trim', None)

# ------------------------------------------------------------ panel gaps ---
g = .0045
door_line = [(.60, .25), (.63, .45), (.62, .70), (.66, .99)], [(.60, .25), (-.30, .25), (-.42, .33), (-.55, .55), (-.55, .75), (-.46, .99)]
for path in door_line:
    p = [tuple(q) for q in spline(path, 6)]
    for s in (1, -1): boolean(body, prism(ribbon(p, g), 'x', *sorted((s*.62, s*1.3)), 'gap'))
bon = [tuple(q) for q in spline([(.68, .96), (.665, 1.3), (.60, 1.62), (.44, 1.82), (0, 1.90)], 7)]
boolean(body, prism(ribbon(bon + mirror(bon)[-2::-1], g), 'y', .50, 1.2, 'gap'))
boot = [tuple(q) for q in spline([(.60, -1.45), (.63, -1.75), (.62, -2.4)], 6)]
for m in (lambda p: p, mirror): boolean(body, prism(ribbon(m(boot), g), 'y', .845, 1.2, 'gap'))

# --------------------------------------------------------- small pieces ---
def block(c, size, mat, bevel=.01, rot=(0, 0, 0), seg=2, taper=None):
    x, y, z = [d/2 for d in size]
    o = obj('block', [V(a*x*(taper if taper and k > 0 else 1), b*y, k*z) for a in (-1, 1) for b in (-1, 1) for k in (-1, 1)],
            [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)], mat)
    if bevel:
        m = o.modifiers.new('v', 'BEVEL'); m.width = bevel; m.segments = seg
    o.rotation_euler = (rot[0], -rot[2], rot[1]); o.location = V(*c)
    apply(o); o.data.transform(o.matrix_basis); o.matrix_basis.identity()
    parts.append(o); return o
def tube(a, b, r, mat, n=20, r2=None):
    A, Bb = V(*a), V(*b); d = (Bb - A).normalized(); u = d.orthogonal().normalized(); w = d.cross(u)
    vs = [p + (u*math.cos(t) + w*math.sin(t))*q for p, q in ((A, r), (Bb, r2 or r)) for t in np.linspace(0, 2*math.pi, n, endpoint=False)]
    o = obj('tube', vs, [tuple(range(n)), tuple(range(n, 2*n))] + [(i, (i+1) % n, n+(i+1) % n, n+i) for i in range(n)], mat)
    parts.append(o); return o
def egg(c, r, mat, cut=None):
    bm = bmesh.new(); bmesh.ops.create_uvsphere(bm, u_segments=22, v_segments=14, radius=1)
    for v in bm.verts:
        p = [math.copysign(abs(q) ** .72, q) for q in v.co]
        v.co = V(c[0] + p[0]*r[0], c[1] + p[2]*r[1], c[2] + p[1]*r[2])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = bpy.data.meshes.new('egg'); bm.to_mesh(me); bm.free(); me.materials.append(MATS[mat])
    o = bpy.data.objects.new('egg', me); scene.collection.objects.link(o); parts.append(o); return o
def bar(path, r, mat, n=12):
    for a, b in zip(path, path[1:]): tube(a, b, r, mat, n)
    for p in path[1:-1]: egg(p, (r, r, r), mat)
def lamp(c, r, d=1, tilt=0):
    """Round rally lamp facing forwards (d=1) with a chunky black shell."""
    x, y, z = c
    tube((x, y, z - .09*d), (x, y, z), r*.62, 'trim', 18, r)
    tube((x, y, z), (x, y, z + .025*d), r, 'trim', 18)
    tube((x, y, z + .02*d), (x, y, z + .034*d), r*.82, 'head', 18)
for s in (1, -1):
    egg((s*.915, .975, .535), (.11, .070, .062), 'trim')
    block((s*.80, .925, .548), (.18, .032, .05), 'trim', .010, (0, 0, s*.30))
    block((s*.872, .775, -.36), (.035, .032, .17), 'trim', .012, seg=2)
    # Rock slider: a step bar between the wheels.
    bar([(s*.72, .20, .60), (s*.98, .15, .52), (s*.98, .15, -.52), (s*.72, .20, -.60)], .042, 'trim')
    # Fat black arch flares.
    for z in (AX, -AX):
        a = np.linspace(math.radians(12), math.radians(168), 23); vs, fs = [], []
        sec = [(.80, -.005), (1.015, -.005), (1.04, .012), (1.03, .040), (.96, .058), (.80, .058)]
        for t in a:
            for x, dr in sec: vs.append(V(s*x, WY + (R_ARCH+dr)*math.sin(t), z + (R_ARCH+dr)*math.cos(t)))
        m = len(sec)
        for q in range(len(a)-1):
            for w in range(m): k = (w+1) % m; fs.append((q*m+w, q*m+k, q*m+m+k, q*m+m+w))
        fs += [tuple(range(m)), tuple(range(len(vs)-m, len(vs)))]
        parts.append(obj('flare', vs, fs, 'trim'))
        # Suspension arm and a coloured coil spring.
        tube((s*.20, .22, z), (s*.72, WY, z), .045, 'trim', 10)
        a0, a1 = np.array((s*.40, .62, z - .16)), np.array((s*.62, WY + .02, z - .06))
        tube(a0, a1, .030, 'chrome', 10)
        for q in np.linspace(.12, .80, 7):
            c = a0 + (a1-a0)*q; d = (a1-a0)/np.linalg.norm(a1-a0)*.014; tube(c-d, c+d, .068, 'caliper', 14)
    on = lambda x, z: (x, float(G(z)) + .004, z + cab_bow(x, z))
    pts = [on(s*.20 - .20 + .42*t, .965 - .13*t) for t in (0, .5, 1)]
    for a, c in zip(pts, pts[1:]): tube(a, c, .008, 'trim', 8)
# Front bumper: one solid piece in black, wrapped around the nose, with tow
# hooks and a skid plate. Rear bumper to match.
def bumper(front, y0, y1, out, half):
    xs = np.linspace(-half, half, 23); z0 = 2.03 if front else -2.04; g2 = 1 if front else -1; vs, fs = [], []
    for x in xs:
        z = z0 + body_bow(x, z0)*1.15; e = 1 - .25*(abs(x)/half)**6; ym = (y0+y1)/2
        for dy, dz in ((-.5, -.10), (-.5, out*.72), (-.34, out), (.34, out), (.5, out*.72), (.5, -.10)):
            vs.append(V(x, ym + dy*(y1-y0)*e, z + g2*dz))
    for q in range(len(xs)-1):
        for w in range(6): k = (w+1) % 6; fs.append((q*6+w, q*6+k, q*6+6+k, q*6+6+w))
    fs += [tuple(range(6)), tuple(range(len(vs)-6, len(vs)))]
    parts.append(obj('bumper', vs, fs, 'trim'))
bumper(True, .285, .485, .17, .80)
bumper(False, .330, .500, .15, .80)
plate = obj('skid', [V(x, y, z) for x in (-.46, .46) for y, z in ((.315, 2.12), (.215, 1.80), (.185, 1.80), (.285, 2.14))],
            [(0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7), (0, 3, 2, 1), (4, 5, 6, 7)], 'rim'); parts.append(plate)
for x in (-.30, .30):
    block((x, .385, 2.235), (.055, .11, .07), 'caliper', .016)
    block((x, .415, -2.235), (.055, .10, .07), 'caliper', .016)
# Roof rack with four round lamps.
for s in (1, -1): bar([(s*.50, 1.24, .12), (s*.50, 1.385, .06), (s*.50, 1.385, -.62), (s*.50, 1.24, -.68)], .022, 'trim', 10)
for z in (.06, -.28, -.62): tube((-.50, 1.385, z), (.50, 1.385, z), .020, 'trim', 10)
for x in (-.36, -.12, .12, .36): lamp((x, 1.475, .10), .092)
# Stubby tail spoiler.
xs = np.linspace(-.72, .72, 19); vs, fs = [], []
for x in xs:
    z = -1.93 + body_bow(x, -1.93); y = float(S(-1.93)) + (float(H(-1.93)) - float(S(-1.93)))*(1-(abs(x)/.8)**3)
    vs += [V(x, y-.04, z+.16), V(x, y+.02, z+.10), V(x, y+.095, z-.09), V(x, y+.07, z-.12), V(x, y-.04, z-.03)]
for i in range(len(xs)-1):
    for j in range(5): k = (j+1) % 5; fs.append((i*5+j, i*5+k, (i+1)*5+k, (i+1)*5+j))
fs += [tuple(range(5)), tuple(range(len(vs)-5, len(vs)))]
parts.append(obj('spoiler', vs, fs, 'paint'))
# Twin cream stripes over bonnet, roof and tail.
for a, b in ((-.20, -.05), (.05, .20)):
    strip = lambda: prism([(a, -2.4), (b, -2.4), (b, 2.4), (a, 2.4)], 'y', .72, 1.7, 'stripe')
    parts.append(boolean(shell3(-.003, 'stripe'), strip(), 'INTERSECT'))
    c2 = copy(cab, 'roofstripe', -.004, 'stripe'); parts.append(boolean(c2, prism([(a, -.71), (b, -.71), (b, .10), (a, .10)], 'y', 1.2, 1.7, 'stripe'), 'INTERSECT'))
# Race number roundels, cut from the door skin so they curve with it.
for s in (1, -1): 
    o = boolean(shell3(-.0015, 'decal'), prism(circle(.03, .575, .175, 40), 'x', *sorted((s*.70, s*1.3)), 'decal'), 'INTERSECT')
    parts.append(o)
    bm = bmesh.new(); bm.from_mesh(o.data); uv = bm.loops.layers.uv.new('UVMap'); bm.normal_update()
    bmesh.ops.delete(bm, geom=[f for f in bm.faces if f.normal.x * s < .5], context='FACES')
    for f in bm.faces:
        for l in f.loops:
            zz, yy = -l.vert.co.y, l.vert.co.z
            l[uv].uv = (.5 + (zz-.03)/.35 * -s, .5 + (yy-.575)/.35)
    bm.to_mesh(o.data); bm.free()

# ----------------------------------------------------- shading and export ---
def smooth(o, sources, angle=38):
    """Give cut surfaces the normals of the uncut bodywork, and sharpen real edges."""
    me = o.data
    bm = bmesh.new(); bm.from_mesh(me)
    bmesh.ops.dissolve_degenerate(bm, dist=1e-5, edges=bm.edges)
    bmesh.ops.triangulate(bm, faces=[f for f in bm.faces if len(f.verts) > 4]); bm.normal_update()
    cos = math.cos(math.radians(angle)); bm.to_mesh(me)
    trees = []
    for q in sources:
        sm = q.data; trees.append((BVHTree.FromPolygons([v.co for v in sm.vertices], [p.vertices for p in sm.polygons]), sm))
    out = [None]*len(me.loops); bm.verts.ensure_lookup_table()
    for f in bm.faces:
        for l in f.loops:
            n = None
            for tree, sm in trees:
                loc, fn, idx, d = tree.find_nearest(l.vert.co, .016)
                if loc and fn.dot(f.normal) > .80:
                    p = sm.polygons[idx]; w = poly_3d_calc([sm.vertices[i].co for i in p.vertices], loc)
                    n = sum((sm.vertices[i].normal*k for i, k in zip(p.vertices, w)), Vector()).normalized(); break
            if n is None:
                n = Vector()
                for g2 in l.vert.link_faces:
                    if g2.normal.dot(f.normal) > cos: n += g2.normal * g2.calc_area()
                n = n.normalized() if n.length else f.normal
            out[l.index] = n
    bm.free()
    for p in me.polygons: p.use_smooth = True
    me.normals_split_custom_set(out)
def join(objs, name):
    bpy.ops.object.select_all(action='DESELECT')
    for o in objs: o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]; bpy.ops.object.join(); objs[0].name = name
    return objs[0]

for o in [body] + parts: smooth(o, [clean])
for o in (cab, glass): smooth(o, [cab_clean])
for o in (clean, cab_clean): bpy.data.objects.remove(o)
car = join([body, cab, glass] + parts, 'body')
car.data.transform(Matrix.Translation(V(0, LIFT, 0)))

# ----------------------------------------------------------------- wheel ---
parts = []
R = TYRE
def lathe(pts, mat, n=36):
    """pts are (axial x, radius); the outer face is +x."""
    m = len(pts); vs = [V(a, r*math.cos(t), r*math.sin(t)) for t in np.linspace(0, 2*math.pi, n, endpoint=False) for a, r in pts]
    o = obj('lathe', vs, [(i*m+j, i*m+(j+1) % m, ((i+1) % n)*m+(j+1) % m, ((i+1) % n)*m+j) for i in range(n) for j in range(m)], mat)
    parts.append(o); return o
C = R - .035     # carcass radius, lugs stand proud of it
lathe([(-.13, .255), (-.172, .285), (-.180, .345), (-.165, C-.035), (-.120, C), (.120, C), (.165, C-.035), (.180, .345), (.172, .285), (.13, .255)], 'tyre', 40)
N = 18
for i in range(N):       # chunky chevron tread, alternating sides
    for sd, off in ((1, 0), (-1, .5)):
        o = block((0, 0, 0), (.165, .050, .062), 'tyre', .010, (0, sd*.42, 0), seg=1)
        o.data.transform(Matrix.Translation(V(sd*.078, C+.012, 0)))
        e = block((0, 0, 0), (.040, .105, .060), 'tyre', .010, (0, 0, sd*.35), seg=1)
        e.data.transform(Matrix.Translation(V(sd*.160, C-.030, -.030)))
        for q in (o, e): q.data.transform(Matrix.Rotation((i+off)/N*2*math.pi, 4, 'X'))
# Simple steel wheel: dish, six round windows, beadlock ring with bolts.
lathe([(-.12, .245), (-.12, .262), (.135, .262), (.165, .285), (.180, .280), (.178, .245), (.150, .232), (.05, .225), (-.10, .235)], 'rim')
face = lathe([(.030, .001), (.030, .228), (.062, .228), (.075, .16), (.070, .09), (.095, .075), (.095, .001)], 'rim')
for i in range(6):
    t = i/6*2*math.pi; h = prism(circle(.158*math.cos(t), .158*math.sin(t), .043, 18), 'x', -.05, .2, 'gap'); boolean(face, h)
for i in range(12):
    t = i/12*2*math.pi; tube((.17, .262*math.cos(t), .262*math.sin(t)), (.189, .262*math.cos(t), .262*math.sin(t)), .012, 'trim', 6)
lathe([(.09, .001), (.09, .048), (.125, .040), (.125, .001)], 'caliper', 18)
lathe([(-.03, .001), (-.03, .235), (-.02, .235), (-.02, .001)], 'gap', 24)
for o in parts: smooth(o, [], 32)
wheel = join(parts, 'wheel')
# Spare wheel on the tail, a little smaller so the lamps stay visible.
spare = wheel.copy(); spare.data = wheel.data.copy(); scene.collection.objects.link(spare)
spare.data.transform(Matrix.Translation(V(0, .66 + LIFT, -2.17)) @ Matrix.Rotation(math.radians(90), 4, 'Z') @ Matrix.Scale(.80, 4))
if spare.data.vertices: pass
car = join([car, spare], 'body')

# Lighter copies for rivals further away.
def lighter(o, ratio):
    c = copy(o, o.name + '_far'); m = c.modifiers.new('d', 'DECIMATE'); m.ratio = ratio
    return apply(c)
far = [lighter(car, .17), lighter(wheel, .14)]
for o in (car, wheel, *far):
    o.data.calc_loop_triangles(); print(o.name, len(o.data.loop_triangles), 'tris', [m.name for m in o.data.materials])
bpy.context.preferences.filepaths.save_version = 0
wheel.location = V(1.9, 0, 0)
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(ROOT, 'blender/car.blend'), compress=True)
wheel.location = (0, 0, 0)
bpy.ops.export_scene.gltf(filepath=os.path.join(ROOT, 'public/models/car.glb'), export_format='GLB', export_yup=True, export_apply=False, export_normals=True)
