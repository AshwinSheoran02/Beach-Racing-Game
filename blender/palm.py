"""Grows coconut palms in Blender and exports public/models/palms.glb.

Run:  python3 blender/palm.py         (with `pip install bpy numpy`)
Three trees, each in a detailed and a distant version. Game axes, metres.
"""
import bpy, math, os, random
import numpy as np
from mathutils import Vector, Quaternion, noise

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
def material(name, rough):
    m = bpy.data.materials.new(name); m.use_nodes = True; n = m.node_tree
    b = n.nodes['Principled BSDF']; b.inputs['Roughness'].default_value = rough
    a = n.nodes.new('ShaderNodeVertexColor'); a.layer_name = 'Color'
    n.links.new(a.outputs['Color'], b.inputs['Base Color']); return m
LEAF, WOOD = material('leaf', .5), material('bark', .9)
UP = Vector((0, 1, 0))
lerp = lambda a, b, t: tuple(x + (y-x)*t for x, y in zip(a, b))

class Mesh:
    def __init__(s): s.v, s.f, s.c, s.m, s.n = [], [], [], [], []
    def add(s, verts, faces, cols, mat, normals=None):
        k = len(s.v); s.v += [Vector(p) for p in verts]; s.f += [tuple(i+k for i in f) for f in faces]
        s.c += cols; s.m += [mat]*len(faces); s.n += normals or [None]*len(verts)

def frond(M, base, yaw, pitch, L, sag, rnd, pairs, state, detail):
    """state: 0 fresh spear, 1 mature, 2 yellowing, 3 dead and hanging."""
    fwd, side = Vector((math.sin(yaw), 0, math.cos(yaw))), Vector((math.cos(yaw), 0, -math.sin(yaw)))
    # The midrib is integrated so it bends progressively under its own weight.
    n, pts, dirs = 14, [base.copy()], []
    ang, twist, swing = pitch, rnd.uniform(-.7, .7), rnd.uniform(-.35, .35)
    for i in range(n):
        t = i/(n-1); a = ang - sag*(t**1.35); y = swing*t*t
        d = ((fwd*math.cos(y) + side*math.sin(y))*math.cos(a) + UP*math.sin(a)).normalized()
        dirs.append(d); pts.append(pts[-1] + d*(L/n))
    dirs.append(dirs[-1])
    def at(t):
        x = min(n-1e-4, t*n); i = int(x); f = x-i
        return pts[i].lerp(pts[i+1], f), dirs[i].lerp(dirs[min(n, i+1)], f).normalized()
    greens = {0: ((.17, .30, .045), (.30, .42, .08)), 1: ((.045, .13, .018), (.10, .22, .032)),
              2: ((.13, .19, .03), (.36, .30, .07)), 3: ((.20, .13, .06), (.33, .23, .12))}[state]
    rib = lerp((.24, .26, .07), (.30, .20, .10), 1 if state == 3 else (.4 if state == 2 else 0))
    # Midrib: a tapering triangular rod, broad and clasping at the trunk.
    steps = 9 if detail else 5; vs, fs, cs = [], [], []
    for i in range(steps+1):
        t = i/steps; p, d = at(t); s = d.cross(UP).normalized(); u = s.cross(d)
        w = .050*(1-t)**1.1 + .055*math.exp(-t*22) + .004
        vs += [p - s*w, p + u*w*.7, p + s*w, p - u*w*.55]; cs += [lerp(rib, (.16, .10, .05), .7*math.exp(-t*14))]*4
        if i: 
            for j in range(4): a, b = (i-1)*4+j, (i-1)*4+(j+1) % 4; fs.append((a, b, b+4, a+4))
    M.add(vs, fs, cs, 0)
    for i in range(pairs):
        t = .17 + .83*(i + .5)/pairs
        size = L*.235*(math.sin(math.pi*min(1, .22 + .70*t))**.75)*(1 - .35*max(0, t-.8)/.2)
        for sg in (1, -1):
            if state == 3 and rnd.random() < .30: continue
            tt = min(1, max(.14, t + rnd.uniform(-.4, .4)/pairs)); p, d = at(tt)
            s = (d.cross(UP).normalized() * sg); u = (s*sg).cross(d).normalized()
            roll = twist*t; s = Quaternion(d, roll) @ s; u = Quaternion(d, roll) @ u
            sweep = .35 + .75*t + rnd.uniform(-.10, .10); lift = .42 - .32*t + rnd.uniform(-.14, .14)
            out = (s + d*sweep + u*lift).normalized(); l = size*rnd.uniform(.86, 1.12)
            w = (.030 if detail else .030*52/pairs*.62)*(L/4.3)*(1 - .35*t); fold = u*w*.55
            limp = {0: .10, 1: .42, 2: .62, 3: 1.4}[state]*rnd.uniform(.75, 1.25)
            c0, c1 = greens; tone = rnd.uniform(-.25, .35)
            base_c, tip_c = lerp(c0, c1, max(0, .15+tone)), lerp(c0, c1, min(1, .62+tone))
            if state in (1, 2) and rnd.random() < .16: tip_c = lerp(tip_c, (.42, .33, .11), .6)
            q, dirn, rows = p.copy(), out.copy(), [(0, .45), (.30, 1), (.66, .82), (1, 0)] if detail else [(0, .7), (.5, 1), (1, 0)]
            vs, cs, ns, last = [], [], [], 0
            for k, (f, wd) in enumerate(rows):
                q = q + dirn*(l*(f-last)); last = f
                a = (d - dirn*d.dot(dirn)).normalized()
                cc = lerp(base_c, tip_c, f)
                # Real leaflets fold in a shallow V along their own midrib.
                nn = a.cross(dirn).normalized(); nn = nn if nn.dot(u) > 0 else -nn
                soft = (nn + UP*.45).normalized()
                if k == len(rows)-1: vs.append(q); cs.append(cc); ns.append(soft)
                elif detail:
                    vs += [q - a*w*wd + fold*wd, q, q + a*w*wd + fold*wd]; cs += [cc, lerp(cc, rib, .35), cc]
                    ns += [(soft + a*.38).normalized(), soft, (soft - a*.38).normalized()]
                else: vs += [q - a*w*wd, q + a*w*wd]; cs += [cc, cc]; ns += [soft, soft]
                dirn = (dirn - UP*limp*(.35 + f)*.62).normalized()
            if detail: fs = [(0, 1, 4, 3), (1, 2, 5, 4), (3, 4, 7, 6), (4, 5, 8, 7), (6, 7, 9), (7, 8, 9)]
            else: fs = [(0, 1, 3, 2), (2, 3, 4)]
            M.add(vs, fs, cs, 0, ns)

def palm(seed, height, lean, detail):
    rnd = random.Random(seed); M = Mesh()
    H, yaw = height, rnd.uniform(0, 6.28)
    # Trunk leans at the foot then straightens, like palms on a windy beach.
    def axis(t): off = lean*(t**.75 - .28*t*t); return Vector((off*math.cos(yaw), -.35 + (H+.35)*t, off*math.sin(yaw)))
    rings, segs = (int(H/.125), 16) if detail else (12, 7); vs, fs, cs = [], [], []
    rows = []
    for i in range(rings+1):
        t = i/rings; r = .135 + .055*(1-t) + .16*math.exp(-t*H/.42) + .035*math.exp(-((1-t)*H/.5)**2)
        rows += [(t, r, 0)] + ([(min(1, t+.30/rings), r+.013, 1), (min(1, t+.42/rings), r+.004, 2)] if detail and i < rings else [])
    for i, (t, r, kind) in enumerate(rows):
        c = axis(t)
        for j in range(segs):
            a = j/segs*2*math.pi; tilt = .035*math.sin(a + i*.35)
            q = Vector((math.cos(a), 0, math.sin(a))); nz = noise.noise(Vector((q.x*2.2, t*H*2.5, q.z*2.2+seed)))
            vs.append(c + q*(r*(1 + .09*nz)) + UP*tilt*(1 if detail else 0))
            g = .5 + .5*noise.noise(Vector((q.x*4, t*H*1.4, q.z*4+seed)))
            col = lerp((.20, .155, .115), (.40, .335, .26), g)
            cs.append(lerp(col, (.085, .06, .045), (.62, .0, .35)[kind]))
        if i:
            for j in range(segs): k = (j+1) % segs; b = (i-1)*segs; fs.append((b+j, b+segs+j, b+segs+k, b+k))
    M.add(vs, fs, cs, 1)
    top = axis(1)
    # Fibrous sheath and the swollen bases of old fronds around the crown.
    for i in range(16 if detail else 0):
        a = i*2.39996; q = Vector((math.cos(a), 0, math.sin(a))); s = Vector((-q.z, 0, q.x)); y = -.42 + .028*i
        p0, p1 = top + q*.13 + UP*y, top + q*(.27 + rnd.uniform(0, .07)) + UP*(y + .34)
        c0, c1 = (.13, .08, .045), (.30, .22, .11)
        M.add([p0 - s*.10, p0 + s*.10, p0 + q*.06, p1 - s*.045, p1 + s*.045, p1 + q*.03], [(0, 2, 5, 3), (2, 1, 4, 5), (1, 0, 3, 4), (3, 5, 4)], [c0]*3 + [c1]*3, 1)
    heart = top + UP*.02; count = 27; spin = rnd.uniform(0, 6)
    for i in range(count):
        # Golden angle spacing; age runs from the upright spear to hanging skirts.
        age = i/(count-1); y = spin + i*2.39996 + rnd.uniform(-.16, .16)
        pitch = 1.42 - 1.62*age**.85 + rnd.uniform(-.09, .09); sag = .45 + 1.05*math.sin(math.pi*min(1, age+.12)) + rnd.uniform(0, .25)
        L = (2.5 + 1.75*min(1, age*3.2))*rnd.uniform(.92, 1.07); state = 0 if age < .10 else (1 if age < .80 else 2)
        if not detail and i % 9 == 4: continue
        b = heart + Vector((math.sin(y), 0, math.cos(y)))*.09*(1+age) - UP*.20*age
        frond(M, b, y, pitch, L, sag, rnd, 52 if detail else 15, state, detail)
    for i in range(4):
        y = spin + 1 + i*1.7; frond(M, heart - UP*.32 + Vector((math.sin(y), 0, math.cos(y)))*.13, y, -.75 + rnd.uniform(-.2, .2), 2.5*rnd.uniform(.8, 1.1), .75, rnd, 26 if detail else 9, 3, detail)
    if detail:
        for b in range(3):          # coconut bunches
            y = spin + .6 + b*2.1; c = heart + Vector((math.sin(y), 0, math.cos(y)))*.32 - UP*.34
            for k in range(4):
                o = c + Vector((rnd.uniform(-.13, .13), rnd.uniform(-.16, .08), rnd.uniform(-.13, .13))); vs, fs, cs = [], [], []
                col = lerp((.16, .22, .04), (.30, .20, .07), rnd.random())
                for i in range(7):
                    ph = math.pi*i/6
                    for j in range(9):
                        th = j/9*2*math.pi; rr = .098*math.sin(ph)*(1 + .05*math.cos(3*th)); vs.append(o + Vector((rr*math.cos(th), .125*math.cos(ph), rr*math.sin(th)))); cs.append(lerp(col, (.12, .08, .03), .5*(1-math.sin(ph))))
                        if i: a, d = (i-1)*9+j, (i-1)*9+(j+1) % 9; fs.append((a, d, d+9, a+9))
                M.add(vs, fs, cs, 1)
    return M

def build(M, name):
    # Wind every leaf face to agree with its shading normal, so both sides light correctly.
    for i, f in enumerate(M.f):
        if M.n[f[0]]:
            a, b, c = (M.v[k] for k in f[:3])
            if (b-a).cross(c-a).dot(M.n[f[0]]) < 0: M.f[i] = f[::-1]
    me = bpy.data.meshes.new(name); me.from_pydata([(p.x, -p.z, p.y) for p in M.v], [], M.f)
    me.materials.append(LEAF); me.materials.append(WOOD)
    me.polygons.foreach_set('material_index', M.m); me.polygons.foreach_set('use_smooth', [True]*len(M.f))
    ca = me.color_attributes.new('Color', 'FLOAT_COLOR', 'POINT'); ca.data.foreach_set('color', [x for c in M.c for x in (*c, 1)])
    me.color_attributes.active_color = ca; me.color_attributes.render_color_index = 0
    auto = [v.normal.copy() for v in me.vertices]
    me.normals_split_custom_set_from_vertices([Vector((n.x, -n.z, n.y)) if n else a for n, a in zip(M.n, auto)])
    o = bpy.data.objects.new(name, me); scene.collection.objects.link(o)
    me.calc_loop_triangles(); print(name, len(me.loop_triangles), 'tris', len(me.vertices), 'verts'); return o
objs = []
for i, (seed, h, lean) in enumerate([(3, 7.0, .9), (11, 7.9, 1.9), (29, 6.2, .5)]):
    objs += [build(palm(seed, h, lean, True), f'palm{i}'), build(palm(seed, h, lean, False), f'palm{i}_far')]
for i, o in enumerate(objs): o.location.x = 12*(i//2); o.location.y = 14*(i % 2)
bpy.context.preferences.filepaths.save_version = 0
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(ROOT, 'blender/palms.blend'), compress=True)
for o in objs: o.location = (0, 0, 0)
bpy.ops.export_scene.gltf(filepath=os.path.join(ROOT, 'public/models/palms.glb'), export_format='GLB', export_yup=True, export_normals=True, export_vertex_color='ACTIVE')
