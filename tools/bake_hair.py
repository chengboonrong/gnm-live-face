"""Model the hairstyles and the eyebrows: web/public/hair/<style>.bin.

    python tools/bake_hair.py [style ...]
    uv run --with playwright python tools/bake_hair.py --pictures 5204     # then draw <style>.webp for the menus

Every lock is a guide curve on the rest head of web/public/gnm_head.glb with a flattened, ridged cross-section
swept along it. All of them are ray traced against each other, because the page has no shadows: what is dark
is dark in the vertex colours. web/src/hair.ts reads the files. Needs mitsuba, trimesh and scipy.
"""
import gzip
import sys
from pathlib import Path

import mitsuba as mi
import numpy as np
import trimesh
from scipy.interpolate import CubicSpline, PchipInterpolator, RBFInterpolator
from scipy.ndimage import gaussian_filter1d, map_coordinates
from scipy.spatial import cKDTree

mi.set_variant("llvm_ad_rgb")
OUT = Path("web/public/hair")
UNIT = 4e-5  # metres per step in the files
MID = np.array([0, .31, .02])  # of the skull

# The edge of the hair on the left: azimuth from the front, elevation from MID, in degrees.
HAIRLINE = np.array([(0, 39), (13, 38.7), (27, 38.5), (39, 34), (49, 28), (57, 21), (63.5, 9), (69, -7), (72, -19), (75, -26), (78, -19), (82, -7),
                     (92, 1), (104, -3), (111, -17), (118, -32), (128, -44), (145, -50), (165, -51), (180, -51)])


def unit(v):
    return v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-12)


def ease(x, a=0., b=1.):
    x = np.clip((x - a) / (b - a), 0, 1)
    return x * x * (3 - 2 * x)


def toward(az, el):
    """Unit vector; azimuth 0 is the front, 90 the character's left."""
    az, el = np.radians(az), np.radians(el)
    return np.stack([np.sin(az) * np.cos(el), np.sin(el), np.cos(az) * np.cos(el)], -1)


def angles(d):
    return np.degrees(np.arctan2(d[..., 0], d[..., 2])), np.degrees(np.arcsin(np.clip(d[..., 1], -1, 1)))


class Head:
    def __init__(self, path="web/public/gnm_head.glb"):
        skin = next(iter(trimesh.load(path, process=False).geometry.values()))
        self.v, self.f = v, f = np.array(skin.vertices), np.array(skin.faces)
        self.vn = vn = np.array(skin.vertex_normals)
        k = np.array([(a, b, 4 - a - b) for a in range(5) for b in range(5 - a)]) / 4
        self.points, self.normals = np.einsum("kc,fcx->fkx", k, v[f]).reshape(-1, 3), unit(np.einsum("kc,fcx->fkx", k, vn[f]).reshape(-1, 3))
        self.tree = cKDTree(self.points)
        self.ear = (np.abs(v[:, 0]) > .068) & (np.abs(v[:, 1:] - [.272, .018]) < [.034, .022]).all(1)
        d = unit(v - MID)
        out = (np.einsum("ij,ij->i", vn, d) > .1) & (v[:, 1] > .17) & ~(self.ear & (np.abs(v[:, 0]) > .074))
        r = np.linalg.norm(v - MID, axis=1)
        far = np.zeros(len(v), bool)  # only the outermost skin in each direction
        t = cKDTree(d[out]); o = np.flatnonzero(out)
        for i, near in zip(o, t.query_ball_point(d[o], .03)):
            far[i] = r[i] > r[o[near]].max() - .012
        az, el = np.meshgrid(np.arange(-180, 181, 3), np.arange(-75, 91, 3), indexing="ij")
        self.table = RBFInterpolator(d[far], r[far], neighbors=40, smoothing=1e-4)(toward(az, el).reshape(-1, 3)).reshape(az.shape)

        e = np.unique(np.sort(np.concatenate([f[:, [0, 1]], f[:, [1, 2]], f[:, [2, 0]]]), 1), axis=0)
        e = np.concatenate([e, e[:, ::-1]])
        self.edges, self.many = e, np.maximum(np.bincount(e[:, 0], minlength=len(v)), 1)

    def around(self, x):
        """The mean of each skin point's neighbours."""
        return np.bincount(self.edges[:, 0], x[self.edges[:, 1]], len(x)) / self.many

    def skull(self, d, lift=0.):
        """The point of the head in this direction, as if it had no ears."""
        az, el = angles(d)
        r = map_coordinates(self.table, [(az + 180) / 3, (el + 75) / 3], order=1, mode="nearest")
        return MID + d * (r + lift)[..., None]

    def near(self, p):
        """Distance to the skin, below it negative, and the way out."""
        d, i = self.tree.query(p, workers=4)
        n, to = self.normals[i], p - self.points[i]
        s = np.einsum("...i,...i", to, n)
        return np.where(d < .003, s, np.copysign(d, s)), np.where((d < .003)[..., None], n, unit(to) * np.sign(s)[..., None])

    def clear(self, p, least, times=3):
        """Moves points out until they are this far from the skin."""
        for _ in range(times):
            s, n = self.near(p)
            p = p + n * np.maximum(least - s, 0)[..., None]
        return p


def hairline(az):
    return PchipInterpolator(*HAIRLINE.T)(np.abs(az))


class Body:
    """The outside of a hairstyle over direction. `lift(az, el)` is how far it stands off the skull, in mm, once it has
    risen from the hairline within `rise` degrees. With `hang` the hair goes on below elevation LOW: from there to -75
    degrees it runs down to the height END, and {azimuth: (...)} is how far from the axis it is at the HEIGHTS, in mm."""
    LOW, END, HEIGHTS = 6, .06, np.arange(340, 60, -20)

    def __init__(self, head, lift, hang=None, rise=16):
        self.head = head
        az, el = np.meshgrid(np.arange(0, 181, 3), np.arange(-75, 91, 1.5), indexing="ij")
        up = lift(az, el)
        if not hang:
            up = 2.5 + (up - 2.5) * ease(el - hairline(az), -3, rise)
        r = np.linalg.norm(head.skull(toward(az, el)) - MID, axis=-1) + up / 1000
        rho, y = r * np.cos(np.radians(el)), MID[1] + r * np.sin(np.radians(el))
        if hang:
            outline = [PchipInterpolator(self.HEIGHTS[len(row) - 1::-1] / 1000, np.array(row[::-1]) / 1000) for row in hang.values()]
            first = y[:, np.argmin(np.abs(el[0] - self.LOW))][:, None]
            down = np.clip((self.LOW - el) / (self.LOW + 75), 0, 1)
            low = first + (self.END - first) * down
            across = PchipInterpolator(list(hang), np.stack([f(np.clip(low, f.x[0], f.x[-1])) for f in outline]), axis=0)
            across = across(np.clip(az[:, 0], min(hang), max(hang)))[np.arange(len(az)), np.arange(len(az))]
            y = np.where(el < self.LOW, low, y)
            k = ease(el, self.LOW + 22, self.LOW)
            rho = rho * (1 - k) + across * k
        self.first = MID[1] + 0 * az[:, 0] if not hang else first[:, 0]
        self.table = np.stack([np.concatenate([q[:0:-1], q]) for q in (rho, y)])

    def low(self, az, y):
        """The elevation where the hanging hair is at the height y."""
        first = np.interp(np.abs((az + 180) % 360 - 180), np.arange(0, 181, 3), self.first)
        return self.LOW - (self.LOW + 75) * (first - y) / (first - self.END)

    def surface(self, d):
        az, el = angles(d)
        rho, y = (map_coordinates(q, [(az + 180) / 3, (el + 75) / 1.5], order=1, mode="nearest") for q in self.table)
        return np.stack([np.sin(np.radians(az)) * rho, y, MID[2] + np.cos(np.radians(az)) * rho], -1)

    def out(self, d):
        """Which way the surface faces."""
        e = .03
        a = unit(np.cross(d, np.where(np.abs(d[..., 1:2]) < .9, [0, 1., 0], [1., 0, 0]))); b = np.cross(a, d)
        return unit(np.cross(self.surface(unit(d + e * b)) - self.surface(unit(d - e * b)), self.surface(unit(d + e * a)) - self.surface(unit(d - e * a))))

    def __call__(self, d, lift=0.):
        return self.surface(d) + (self.out(d) * np.broadcast_to(lift, d.shape[:-1])[..., None] if np.any(lift) else 0)


def noise(rng, shape, waves=3):
    """Smooth along the last axis, about -1 to 1."""
    t, out = np.linspace(0, 1, shape[-1]), 0
    for k in range(1, waves + 1):
        out = out + rng.normal(0, .6 / k ** .5, (*shape[:-1], 1)) * np.sin(2 * np.pi * (k * .6 * t + rng.random((*shape[:-1], 1))))
    return out


def locks(rng, p, n, w, h, strands=4, rings=24, low=3, roll=0., grooves=(.25, .6), tips=(.003, .012), point=.012, uneven=.6, arch=.55, left=(.66, .38, .17, .05, 0)):
    """Sweeps a lock of clay along each guide p (count, many, 3) that faces n: round `strands` side by side with
    grooves between them, each cut off at its own length. Returns grids (count, rings, sides, 3)."""
    count, many = p.shape[:2]
    w, h = np.broadcast_to(w, (count, many)), np.broadcast_to(h, (count, many))
    along = unit(np.gradient(p, axis=1))
    b = unit(np.cross(n, along)); n = np.cross(along, b)
    roll = np.broadcast_to(roll, (count, many))[..., None]
    b, n = b * np.cos(roll) + n * np.sin(roll), n * np.cos(roll) - b * np.sin(roll)
    size = rng.uniform(1 - uneven, 1 + uneven, (count, strands)); size /= size.sum(1, keepdims=True)
    edge = np.concatenate([np.zeros((count, 1)), np.cumsum(size, 1)], 1) * 2 - 1
    # Across a strand: the groove on its left and three points on its back. One more groove closes the lock.
    mid, back = (edge[:, :-1] + edge[:, 1:]) / 2, np.array([-1, -.62, 0, .62])
    of = np.r_[np.repeat(np.arange(strands), 4), strands - 1]  # the strand of each column
    x = mid[:, of] + size[:, of] * np.r_[np.tile(back, strands), 1]
    deep = np.zeros((count, strands + 1)); deep[:, 1:-1] = rng.uniform(*grooves, (count, strands - 1)) * rng.choice([1, 1, .45], (count, strands - 1))
    dig = np.zeros_like(x); dig[:, ::4] = deep
    dig[:, 1::4], dig[:, 3::4] = deep[:, :-1] * .25, deep[:, 1:] * .25
    pace = np.linalg.norm(np.diff(p, axis=1), axis=-1)
    length = pace.sum(1)[:, None]
    cut = (.55 * np.abs(mid) ** 1.5 + .45 * rng.uniform(0, 1, (count, strands))) * tips[1]  # longest in the middle, like a brush
    short = cut[:, of]
    short[:, 4:-1:4] = np.maximum(cut[:, 1:], cut[:, :-1]) + rng.uniform(.4, 1, (count, strands - 1)) * tips[0]
    short[:, 0], short[:, -1] = cut[:, 0] + tips[0], cut[:, -1] + tips[0]
    xl = np.broadcast_to(np.cos(np.linspace(0, np.pi, low + 2))[1:-1], (count, low))
    short = np.concatenate([short, np.stack([np.interp(q, a, c) for q, a, c in zip(xl, x, short)])], 1)
    end, point = 1 - short / length, np.minimum(point, .4 * length)
    left = np.r_[1, left]  # of the point of each strand, ring by ring
    body = rings + 1 - len(left)
    # Rings are closer where the lock bends, most of all on the outer turn of a curl; the first two close the root.
    bend = np.arccos(np.clip(np.sum(along[:, 1:] * along[:, :-1], -1), -1, 1)) * np.sqrt(pace * many / length) + .6 / many
    bend = np.concatenate([np.zeros((count, 1)), np.cumsum(gaussian_filter1d(bend, 4, axis=1), 1)], 1)
    even = np.stack([np.interp(np.linspace(0, q[-1], body - 1), q, np.linspace(0, 1, many)) for q in bend])
    even = np.concatenate([even[:, :1], even[:, :1] + .001 / length, even[:, 1:]], 1)
    t = np.concatenate([even[:, :, None] * (end - point / length)[:, None], end[:, None] - (point / length)[:, None] * left[None, 1:, None]], 1)
    fade = np.r_[np.ones(body), left[1:]]
    flat, slim = np.sqrt(1 - (1 - fade) ** 2.5), .25 + .75 * np.sqrt(1 - (1 - fade) ** 2)
    flat[0] = slim[0] = 0  # closed at the root
    wander = np.repeat(noise(rng, (count, strands + 1, rings)), 4, 1)[:, :x.shape[1]].transpose(0, 2, 1)
    side = x[:, None] + .035 * wander * (np.abs(x) < .99)[:, None]
    side = mid[:, None, of] * (slim[None, :, None] > 0) + (side - mid[:, None, of]) * slim[None, :, None]
    up = np.clip(1 - x ** 2, 0, 1)[:, None] ** arch * (1 - dig[:, None] * np.clip(.8 + .5 * wander, .1, 1.3))
    side = np.concatenate([side, xl[:, None] * (slim[None, :, None] > 0)], 2)
    high = np.concatenate([up, np.broadcast_to(-.35 * (1 - xl[:, None] ** 2) ** .5, (count, rings, low))], 2) * flat[None, :, None]
    i = np.clip(t * (many - 1), 0, many - 1.001); k = i.astype(int); i -= k
    which = np.arange(count)[:, None, None]
    at = lambda q: q[which, k] * (1 - i[(...,) + (None,) * (q.ndim - 2)]) + q[which, k + 1] * i[(...,) + (None,) * (q.ndim - 2)]
    return at(p) + at(b) * (at(w) * side)[..., None] + at(n) * (at(h) * high)[..., None]


def quads(grid, start=0):
    """Two triangles for each square of (n, rings, sides) grids that are closed around."""
    n, r, s = grid
    i = np.arange(n * r * s).reshape(grid) + start
    a, b, c, d = i[:, :-1], np.roll(i, -1, 2)[:, :-1], i[:, 1:], np.roll(i, -1, 2)[:, 1:]
    return np.stack([a, c, b, b, c, d], -1).reshape(-1, 3)  # both of a square one after the other


def scene(v, f):
    m = mi.Mesh("m", len(v), len(f))
    p = mi.traverse(m)
    p["vertex_positions"], p["faces"] = np.asarray(v, np.float32).ravel(), np.asarray(f, np.uint32).ravel()
    p.update()
    return mi.load_dict({"type": "scene", "m": m})


def light(v, n, sc, reach, rays=192, away=3e-4, seed=0):
    """How much of the sky each point sees, for each `reach`: things nearer than that block it, near ones most.
    The last number is the share of rays that get out at all."""
    rng = np.random.default_rng(seed)
    got, total = np.zeros((len(reach) + 1, len(v))), np.zeros(len(v))
    a = unit(np.cross(n, np.where(np.abs(n[:, :1]) < .7, [[1., 0, 0]], [[0, 1., 0]]))); b = np.cross(n, a)
    for k in range(rays):
        u, phi = (k + rng.random(len(v))) / rays, rng.random(len(v)) * 2 * np.pi
        r = np.sqrt(u)
        d = a * (r * np.cos(phi))[:, None] + b * (r * np.sin(phi))[:, None] + n * np.sqrt(1 - u)[:, None]
        hit = sc.ray_intersect_preliminary(mi.Ray3f(mi.Point3f((v + n * away).T.astype(np.float32)), mi.Vector3f(d.T.astype(np.float32))))
        t = np.nan_to_num(np.array(hit.t), posinf=1e9)
        w = .45 + .55 * d[:, 1]
        for i, far in enumerate(reach):
            got[i] += w * np.clip(t / far, 0, 1) ** .7
        got[-1] += w * (t > .25)
        total += w
    return got / total


def normals(v, f):
    fn = np.cross(v[f[:, 1]] - v[f[:, 0]], v[f[:, 2]] - v[f[:, 0]])
    n = np.zeros_like(v)
    for i in range(3):
        np.add.at(n, f[:, i], fn)
    return unit(n)


def nodes(head, v, far=.05, apart=.009):
    """Skin points, about evenly spread, that the hair will follow when the head changes its shape. None of them are on
    the ears: there is room for the biggest ones under the hair, and following them would give it lumps."""
    d = cKDTree(v).query(head.v)[0]
    left, picked = (d < far) & ~head.ear, []
    order = np.argsort(d)
    for i in order:
        if left[i]:
            picked.append(i)
            left &= np.linalg.norm(head.v - head.v[i], axis=1) > apart * (1 + d[i] / .02)
    return np.array(picked)


def anchors(head, v):
    """The skin triangle below each point: its three points and their shares."""
    skin = trimesh.Trimesh(head.v, head.f, process=False)
    to, _, i = trimesh.proximity.closest_point(skin, v)
    share = np.clip(trimesh.triangles.points_to_barycentric(head.v[head.f[i]], to), 0, 1)
    return head.f[i], share / share.sum(1, keepdims=True)


def pack(name, head, grids, face):
    """Shades the grids and packs them, as differences along each lock, which leaves small numbers. What lies on the
    `face` moves with it, so its points are tied to the triangles below them; hair follows a few points of the skin."""
    v = np.concatenate([g.reshape(-1, 3) for g in grids])
    start = np.cumsum([0] + [g[..., 0].size for g in grids])
    f = np.concatenate([quads(g.shape[:3], s) for g, s in zip(grids, start)])
    n = normals(v, f)
    both = scene(np.concatenate([v, head.v]), np.concatenate([f, head.f + len(v)]))
    wide, close, free = light(v, n, both, (.05, .006))
    shade = np.clip(1.15 * wide * np.maximum(close, 0) ** .6 * ease(free, 0, .06), 0, 1)
    shade = np.concatenate([gaussian_filter1d(shade[a:a + g[..., 0].size].reshape(g.shape[:3]), .7, axis=1, mode="nearest").ravel() for g, a in zip(grids, start)])
    shade[free == 0], square = 0, f.reshape(-1, 6)
    shade = np.round(shade * 255) / 255  # as the page will read it, which leaves out squares with four zeros
    if face:
        shade = np.maximum(shade, .01)
    else:  # The cap is what one sees between the locks; its edge must not be a black line.
        k = shade[:start[1]].reshape(grids[0].shape[1:3])
        k[:] = np.maximum(.5 * k, .01)  # and never left out: a square with hidden corners can still be seen
        k[-3:] = np.maximum(k[-3:], .30)
        lost = square[~np.any(shade[square] > 0, 1)]  # of these a few can be seen in the middle although no corner can
        a, c, b, d = v[lost[:, [0, 1, 2, 5]]].transpose(1, 0, 2)
        flat = np.cross(d - a, b - c)
        middle = light((a + b + c + d) / 4, unit(flat), both, (.05,), 96)[-1]
        shade[lost[(middle > 0) & (np.linalg.norm(flat, axis=1) > 1e-9), 0]] = .004
    skin = np.maximum(light(head.v, head.vn, scene(v, f), (.08,))[0], .35)
    for _ in range(3):  # its points are far apart: without this the shadow has teeth
        skin = .3 * skin + .7 * head.around(skin)
    used = np.zeros(len(v), bool)
    seen = square[np.any(shade[square] > 0, 1)]
    used[seen] = True
    steps, dark = [], []
    for g, s in zip(grids, start):
        q = np.round((g - MID) / UNIT).astype(np.int64)
        # Points that no visible triangle needs repeat their neighbours, which costs nothing.
        need = used[s:s + g[..., 0].size].reshape(g.shape[:3])
        first = np.where(need.any(1), need.argmax(1), 0)
        for r in range(g.shape[1]):
            q[:, r] = np.where((need[:, r] | (r == 0))[..., None], q[:, r], q[:, r - 1])
        lead = np.arange(g.shape[1])[None, :, None] < first[:, None]
        q = np.where(lead[..., None], np.take_along_axis(q, first[:, None, :, None], 1), q)
        d = q.copy()
        d[:, 0, 1:] -= q[:, 0, :-1]
        d[:, 1] -= q[:, 0]
        d[:, 2:] -= 2 * q[:, 1:-1] - q[:, :-2]
        steps.append(d.reshape(-1, 3))
        k = np.round(shade[s:s + g[..., 0].size] * 255).astype(np.int64).reshape(g.shape[:3])
        dark.append(np.diff(k, axis=1, prepend=0).ravel())
    steps = np.concatenate(steps)
    if face:
        below, share = anchors(head, v)
        at, below = np.unique(below, return_inverse=True)
        ties = np.concatenate([below.reshape(-1, 3).T.ravel(), np.round(share * 1000).T.ravel()])
    else:
        at, ties = nodes(head, v[used]), []
    assert np.abs(steps).max() < 32768
    sizes = [len(grids), len(at), int(face), *(k for g in grids for k in g.shape[:3])]
    shorts = np.concatenate([sizes, at, np.round((head.v[at] - MID) / UNIT).ravel(), ties, steps.T.ravel()])
    data = np.asarray(shorts, np.int64).astype("<i2").tobytes() + np.concatenate(dark).astype(np.uint8).tobytes() + np.round(skin * 255).astype(np.uint8).tobytes()
    zipped = gzip.compress(data, 9, mtime=0)
    print(f"{name}: {2 * len(seen)} of {len(f)} triangles seen, {len(at)} nodes, {len(zipped) / 1024:.0f} KB")
    return zipped


MANY = 80  # points of a guide
T = np.linspace(0, 1, MANY)


def slerp(a, b, bow=0.):
    """Guides (n, MANY, 3) along the great circles from a (n, 3) to b (n, 3); `bow` bends them sideways, in degrees."""
    w = np.arccos(np.clip(np.sum(a * b, -1), -1, 1))[:, None]
    d = (np.sin((1 - T) * w)[..., None] * a[:, None] + np.sin(T * w)[..., None] * b[:, None]) / np.sin(w)[..., None]
    side = unit(np.cross(a, b))[:, None] * np.sin(np.pi * T)[:, None]
    return unit(d + side * np.radians(np.broadcast_to(bow, len(a)))[:, None, None])


def spread(p, over=.62, least=.002, most=.03):
    """Half widths that let neighbours overlap; `p` is in order around the head."""
    gap = np.linalg.norm(np.diff(p, axis=0), axis=-1)
    both = np.stack([np.concatenate([gap[:1], gap]), np.concatenate([gap, gap[-1:]])])
    return gaussian_filter1d(np.clip(over * both.mean(0), least, most), 2, axis=1, mode="nearest")


def taper(root=1., tip=1., a=.1, b=.7):
    """Along a lock: `root` at its start, 1 from a to b, `tip` at its end."""
    return (root + (1 - root) * ease(T, 0, a)) * (1 - (1 - tip) * ease(T, b, 1))


def dip(by, a):
    """Sinks the start of a lock."""
    return by * (ease(T, 0, a) - 1)


def cap(body, depth, rings=26, sides=120, edge=.0009):
    """What the locks lie on: a shell `depth` below the body that ends in a clean edge on the hairline."""
    skull, az = body.head.skull, np.linspace(-180, 180, 1441)
    s = np.r_[0, np.cumsum(np.linalg.norm(np.diff(skull(toward(az, hairline(az))), axis=0), axis=1))]
    az = np.interp(np.arange(sides) / sides * s[-1], s, az)
    t = np.r_[np.linspace(0, 1, rings - 2) ** .8, 1, 1][:, None]
    d = toward(np.broadcast_to(az, (rings, sides)), 90 + (hairline(az) - 90) * t)
    base = skull(d)
    away = np.linalg.norm(base - base[-1], axis=-1)
    a, e = np.meshgrid(np.arange(-180, 180, 2), np.arange(-74, 90, 1), indexing="ij")
    full = np.maximum(cKDTree(body.surface(toward(a, e)).reshape(-1, 3)).query(base)[0] - depth, edge)
    lift = edge + (full - edge) * ease(away, 0, .014)
    lift[-3:] = np.array([[edge * 1.3], [edge], [-.0025]])
    return skull(d, lift)[None]


class Style:
    """Locks of clay on a body."""

    def __init__(self, body, seed, depth=.007):
        self.body, self.rng, self.grids = body, np.random.default_rng(seed), [cap(body, depth)]

    def scatter(self, apart, where=None, inset=2.):
        """Directions of points about `apart` metres from each other, inside the hairline."""
        d = unit(self.rng.normal(size=(9000, 3)))
        az, el = angles(d)
        d = d[(el > hairline(az) + inset) & (True if where is None else where(az, el))]
        p, picked = self.body(d), [0]
        far = np.linalg.norm(p - p[0], axis=1)
        while far.max() > apart:
            picked.append(int(far.argmax()))
            far = np.minimum(far, np.linalg.norm(p - p[picked[-1]], axis=1))
        return d[picked]

    def rows(self, levels, apart, where):
        """Directions of points in rows around the head at these elevations, each row shifted against the last."""
        out = []
        for k, el in enumerate(levels):
            n = int(2 * np.pi * .085 * np.cos(np.radians(el)) / apart)
            az = (np.arange(n) + .5 * (k % 2) + self.rng.normal(0, .12, n)) / n * 360 - 180
            e = el + self.rng.normal(0, 1.2, n)
            ok = (e > hairline(az) + 1) & where(az, e)
            out.append(toward(az[ok], e[ok]))
        return np.concatenate(out)

    def trim(self, d, over=3., least=.012):
        """Cuts the guides `over` degrees past the hairline; what is too short then is left out."""
        az, el = angles(d)
        out = el < hairline(az) - over
        stop = np.where(out.any(1), out.argmax(1), MANY - 1)
        at = T * stop[:, None]
        k = np.minimum(at.astype(int), MANY - 2)
        n = np.arange(len(d))[:, None]
        d = unit(d[n, k] + (d[n, k + 1] - d[n, k]) * (at - k)[..., None])
        return d[np.linalg.norm(np.diff(self.body(d), axis=1), axis=-1).sum(1) > least]

    def comb(self, d, flow, length, stiff=.8, wild=0., before=0.):
        """Guides from d (n, 3) that follow the field `flow(d)` over the body for `length` metres; the share `before`
        of it lies upstream of d."""
        if before:
            d = self.comb(d, lambda d: -flow(d), before * np.asarray(length), stiff)[:, -1]
        step, out, heading = np.broadcast_to(length, len(d)) / (MANY - 1), [d], None
        swirl, phase = self.rng.normal(0, 7, (3, 3)), self.rng.random(3) * 6
        for _ in range(MANY - 1):
            v = flow(d)
            v = unit(v - d * np.sum(v * d, -1, keepdims=True))
            v = v + np.cross(d, v) * (wild * np.sin(d @ swirl.T + phase).sum(1) / 1.7)[:, None]
            heading = unit(v) if heading is None else unit(stiff * heading + (1 - stiff) * unit(v))
            d = unit(d + heading * (step / np.linalg.norm(self.body.surface(d) - MID, axis=-1))[:, None])
            out.append(d)
        return np.stack(out, 1)

    def lay(self, d, lift, w, h, strands, rings, wave=0., least=.0016, **shape):
        """Lays locks along the guides d; `lift` is their height over the body, but they come at `least` that far out of
        the skin; `wave` (n, MANY) moves them sideways."""
        n = self.body.out(d)
        p = self.body(d, np.broadcast_to(lift, d.shape[:2]))
        p = p + np.cross(n, unit(np.gradient(p, axis=1))) * np.broadcast_to(wave, d.shape[:2])[..., None]
        p = self.body.head.clear(p, least - (.001 + least) * np.interp(T, [0, .05], [1, 0]))
        if callable(w):
            w = w(p)
        g = locks(self.rng, p, n, w, np.minimum(h, w * .75), strands, rings, **shape)
        low = g[..., 1] < .2  # what lies on neck and shoulders is pressed flat below
        g[low] = self.body.head.clear(g[low], .0003)
        self.grids.append(g)


def around(az):
    """1 on the left and -1 on the right, and how far back: 0 at the temples, 1 behind."""
    az = az % 360
    return np.where(az < 180, 1, -1), np.clip((180 - np.abs(az - 180) - 50) / 130, 0, 1)


def evenly(r, n):
    """Places from 0 to 1, but made by hand."""
    return np.clip(np.linspace(0, 1, n) + r.normal(0, .012, n), 0, 1)


def down(back, fore=0.):
    """A flow down the head, behind the ears also back and in front of them forwards."""
    def flow(d):
        az = np.abs(angles(d)[0])
        return np.stack([0 * az, -np.ones(len(d)), fore * ease(az, 88, 70) - back * ease(az, 165, 110)], 1)
    return flow


def whorl(at, turn=.5):
    """Away from the crown in a spiral, then forwards on top and down at the back and the sides."""
    at = toward(*at)
    def flow(d):
        v = d - at
        near = np.exp(-np.sum(v * v, 1) / .10)[:, None]
        fall = -.7 * ease(d[:, 1], .75, -.1) - ease(d[:, 2], .1, -.5)
        ahead = np.stack([.25 * d[:, 0], fall, ease(d[:, 2], -.45, .1) * ease(d[:, 1], -.1, .45)], 1)
        return near * (unit(v) + turn * np.cross(at, unit(v))) + (1 - near) * ahead
    return flow


def sideburns(s, tall=.0045, up=0., size=1.):
    """One lock beside the other in front of the ears."""
    for sign in (1, -1):
        for n, low, w in ((4, -.004, .74), (3, -.0012, .7)):
            q = np.linspace(0, 1, n)
            az = 65.5 + 13.5 * q
            end = (np.minimum(hairline(az), -9 - 15 * q) - 2) * size + s.rng.normal(0, 1, n)
            d = slerp(toward(sign * (az - 2), 21 - 10 * q), toward(sign * (az + 2 * (q == 0)), end))
            s.lay(d, up + low + dip(.004, .3), lambda p: spread(p, w, most=.009) * taper(tip=.6, b=.6), tall, 3, 15, tips=(.002, .006), point=.011)


def short_sides(s, top, half=.0115, tall=.0045, back=1.):
    """Short hair at the sides and in the neck up to elevation `top`: calm rows, combed back and down."""
    for up, shift in ((-.007, 0), (-.0045, 6.5)):
        d = s.rows(np.arange(-52, top + 1, 13) + shift, half * 1.75, lambda az, el: (np.abs(az) > 82) | (el > 8))
        d = s.trim(s.comb(d, down(back), .045 * s.rng.uniform(.85, 1.15), wild=.10))
        w = half * s.rng.uniform(.8, 1.2, (len(d), 1)) * taper(.5, .65, .2, .6)
        s.lay(d, up + .0045 * T, w, tall * taper(.4, a=.2), 4, 13, tips=(.002, .007), point=.012, grooves=(.2, .5))
    sideburns(s, tall)


def side_part(head):
    # Full on top, highest over the forehead, short at the sides and in the neck.
    s = Style(Body(head, lambda az, el: 6 + 10 * ease(el, 18, 48) + 9 * np.exp(-(az / 55) ** 2 - ((el - 54) / 20) ** 2) - 2 * ease(el, -25, -50)), 5)
    r = s.rng
    short_sides(s, 26)
    # The part runs from the hairline to the crown, a little left of the middle.
    part = lambda q, off: unit(np.stack([.38 - .18 * q + off, .64 + .36 * np.sin(q * np.pi / 2), .66 - 1.09 * q], 1))
    for n, up, half, tall in [(12, -.006, .72, .007), (11, -.001, .64, .009)]:
        q = evenly(r, n)
        d = slerp(part(q, .03), toward(-56 - 128 * q, 25 - 8 * q + r.normal(0, 2, n)), 4 - 6 * q)
        s.lay(d, up + dip(.010, .16), lambda p: spread(p, half, most=.02) * taper(tip=.6, b=.75), tall, 4, 24, roll=-.15, tips=(.004, .016), point=.016)
        q = evenly(r, n - 3)
        d = slerp(part(q, -.03), toward(58 + 112 * q, 16 - 2 * q + r.normal(0, 2, n - 3)), -3)
        s.lay(d, up + dip(.010, .2), lambda p: spread(p, half, most=.018) * taper(tip=.6), tall * .8, 4, 18, roll=.12, tips=(.004, .012), point=.014)
    return s


def quiff(head):
    # Swept up from the forehead and back over the top, tight at the sides.
    lift = lambda az, el: 5 + 9 * ease(el, 20, 48) + 17 * np.exp(-(az / 48) ** 2 - ((el - 57) / 17) ** 2) - 1.5 * ease(el, -25, -50)
    s = Style(Body(head, lift, rise=13), 7)
    r = s.rng
    short_sides(s, 26, half=.0105, tall=.004, back=1.3)
    for n, up, root, half, tall in [(10, -.0045, -1.2, .74, .007), (11, -.001, 2.3, .66, .010)]:
        x = np.linspace(-1, 1, n) + r.normal(0, .015, n)
        start = toward(53 * x, hairline(53 * x) + root + r.uniform(-.5, .5, n))
        d, x = slerp(start, toward(180 - 72 * x, 12 + r.normal(0, 3, n)), 4 * x), x[:, None]
        s.lay(d, up + dip(.003, .1), lambda p: spread(p, half, most=.026) * taper(.6, .55, b=.75), tall * taper(.35, a=.12) * (1 - .3 * T), 4, 28,
              .003 * np.sin(2 * np.pi * (T * 1.2 + .1 * x)), roll=.12 * x, tips=(.004, .022), point=.018)
    return s


def crop(head):
    # Short and choppy, combed forwards into a little fringe.
    lift = lambda az, el: 5.5 + 7 * ease(el, 15, 45) + 3 * np.exp(-(az / 60) ** 2 - ((el - 50) / 18) ** 2) - 1.5 * ease(el, -25, -50)
    s = Style(Body(head, lift, rise=10), 11, .005)
    r, flow = s.rng, whorl((172, 64))
    short_sides(s, 22, back=.15)
    for apart, up, strands in [(.0205, -.010, 2), (.021, -.0065, 3)]:
        d = s.scatter(apart, lambda az, el: (el > 24) & ((np.abs(az) > 60) | (el > 48)))
        d = s.comb(d, flow, .056 * r.uniform(.8, 1.2), wild=.3, before=.4)
        n = len(d)
        s.lay(d, up + .009 * ease(T, 0, .7), .0125 * r.uniform(.75, 1.2, (n, 1)) * taper(.6, .55, .3, .55), .0065, strands, 12, low=2,
              tips=(.004, .010), point=.014, roll=r.normal(0, .15, (n, 1)), left=(.6, .25, 0))
    for n, up, half, low in [(12, -.003, .74, 30), (10, .001, .66, 33)]:
        x = np.linspace(-1, 1, n) + r.normal(0, .02, n)
        end = toward(x * 55 + r.normal(0, 3, n), low - 5 * np.abs(x) ** 3 + r.normal(0, 1.5, n))
        d = slerp(toward(x * 62, 60 + 0 * x), end, r.normal(0, 4, n))
        s.lay(d, up + dip(.006, .3) + .003 * ease(T, .5, 1), lambda p: spread(p, half) * taper(tip=.5, b=.5), .0065, 3, 16,
              tips=(.004, .008), point=.014, roll=r.normal(0, .15, (n, 1)))
    return s


def buzz(head):
    # A few millimetres all over: fine strokes of the tool around the crown.
    s = Style(Body(head, lambda az, el: 4.2 + 1.2 * ease(el, 0, 50) - 1.2 * ease(el, -25, -50), rise=6), 13, .0014)
    d = s.comb(s.scatter(.0092, inset=.5), whorl((172, 62), .8), .027, wild=.10, before=.4)
    d = s.trim(d, .5, .010)
    w = .0074 * s.rng.uniform(.8, 1.2, (len(d), 1)) * taper(tip=.45, b=.3)
    s.lay(d, .0022 * ease(T, 0, .5) - .0030, w, .0019, 2, 8, low=1, tips=(.001, .003), point=.011, grooves=(.3, .6))
    return s


def curl(s, d, radius, turns, half, tall, rise, rings, strands, lift):
    """Snails of clay on the body at directions d: from outside and below to the middle and up."""
    n, r = len(d), s.rng
    c, out = s.body(d, np.full(n, lift)), s.body.out(d)
    e = unit(np.cross(out, unit(r.normal(size=(n, 3))))); g = np.cross(out, e)
    a = r.choice([-1, 1], (n, 1)) * 2 * np.pi * turns[:, None] * T ** .8
    way = e[:, None] * np.cos(a)[..., None] + g[:, None] * np.sin(a)[..., None]
    high = rise[:, None] * (T ** .8 - .45)
    p = c[:, None] + way * (radius[:, None] * (1 - .78 * T ** 1.1))[..., None] + out[:, None] * high[..., None]
    face = unit(out[:, None] + .55 * way * (1 - T)[:, None])
    s.grids.append(locks(r, p, face, half[:, None] * taper(.7, .55, .2, .5), tall, strands, rings, tips=(.001, .001), point=.005, low=1, left=(.4, 0)))


def off_ears(az, el):
    """A curl that hangs over an ear has nothing behind it."""
    return el > hairline(az) + 7 * np.exp(-((np.abs(az) - 95) / 18) ** 2)


def curls(head):
    # Loose snails like on a Roman bust, a layer of small ones under big ones.
    s = Style(Body(head, lambda az, el: 10 + 8 * ease(el, 5, 50) - 4 * ease(el, -20, -50), rise=9), 17)
    for apart, up, size, strands, rings in [(.0200, -.004, .0115, 1, 12), (.0225, .002, .0145, 2, 22)]:
        d = s.scatter(apart, off_ears)
        q = s.rng.uniform(.8, 1.2, len(d))
        curl(s, d, size * q, s.rng.uniform(1.2, 1.6, len(d)), .0056 * q, .0065, .012 * q, rings, strands, up)
    return s


def afro(head):
    # A round cloud of knobs, with a few more behind the edge at the ears.
    s = Style(Body(head, lambda az, el: 34 + 16 * ease(el, -10, 40) - 14 * ease(el, -15, -50), rise=26), 19, .0045)
    for up, where in [(-.007, lambda az, el: (np.abs(np.abs(az) - 88) < 28) & (el < hairline(az) + 20)), (0, off_ears)]:
        d = s.scatter(.0192, where)
        q = s.rng.uniform(.8, 1.2, len(d))
        curl(s, d, .0128 * q, s.rng.uniform(1.1, 1.4, len(d)), .0064 * q, .0085, .014 * q, 20, 1, up)
    return s


def pixie(head):
    # Short layers from a low part on the left, the fringe swept across the forehead, wisps at ears and neck.
    s = Style(Body(head, lambda az, el: 6 + 11 * ease(el, 5, 48) - 2 * ease(el, -25, -50), rise=12), 23)
    r = s.rng
    for levels, up in [((-44, -26, -8, 10), -.0085), ((-35, -17, 1, 19), -.005)]:
        d = s.rows(levels, .021, lambda az, el: np.abs(az) > 58)
        d = s.trim(s.comb(d, down(.55, .5), .056 * r.uniform(.85, 1.2), wild=.18), 7., .02)
        w = .0125 * r.uniform(.75, 1.2, (len(d), 1)) * taper(.6, .45, .3, .45)
        s.lay(d, up + .006 * T, w, .006, 3, 15, tips=(.004, .012), point=.018)
    part = lambda q, off: unit(np.stack([.46 - .34 * q + off, .80 + .2 * np.sin(q * np.pi / 2), .84 - 1.24 * q ** .8], 1))
    for n, up, half, tall in [(12, -.006, .74, .007), (11, 0., .64, .0095)]:
        q = evenly(r, n)
        d = slerp(part(q, .03), toward(-70 - 112 * q, -2 - 6 * q + r.normal(0, 1.5 + 2.5 * q, n)), 11 * (1 - q) - 4 * q)
        s.lay(d, up + dip(.009, .14) - .005 * ease(T, .6, 1), lambda p: spread(p, half, most=.02) * taper(tip=.45, b=.6), tall, 4, 26,
              roll=-.12, tips=(.005, .022), point=.022)
        q = evenly(r, n - 3)
        d = slerp(part(q, -.03), toward(66 + 106 * q, -1 - 7 * q + r.normal(0, 5, n - 3)), -4)
        s.lay(d, up + dip(.009, .2) - .005 * ease(T, .6, 1), lambda p: spread(p, half, most=.018) * taper(tip=.5, b=.6), tall * .85, 4, 20,
              roll=.12, tips=(.005, .018), point=.02)
    return s


def bob(head):
    # Straight down to the chin all around, with a fringe.
    s = Style(Body(head, lambda az, el: 15 + 0 * az, {
        0: (118, 117, 116, 113, 110, 107, 103, 100), 45: (100, 101, 102, 103, 102, 99, 92, 82), 62: (93, 93, 94, 94, 93, 89, 82, 72),
        90: (92, 95, 98, 99, 98, 95, 88, 76), 135: (96, 100, 102, 102, 101, 97, 89, 76), 180: (99, 103, 104, 103, 100, 94, 85, 72)}), 3, .009)
    r = s.rng
    for n, up, y, half, tall, rings in [(20, -.008, .204, .72, .006, 26), (19, -.003, .209, .64, .0085, 30)]:
        az = np.linspace(57, 303, n) + r.normal(0, 1.5, n)
        side, back = around(az)
        start = unit(np.stack([side * -.015, np.ones(n), .115 - .575 * back], 1))
        d = slerp(start, toward(az, s.body.low(az, y - .010 * ease(back, .54, .04) + r.normal(0, .003, n))))
        side, w = side[:, None] * ease(T, .1, .4), r.uniform(.85, 1.15, (n, 1))
        s.lay(d, up + dip(.008, .13), lambda p: spread(p, half) * taper(tip=.58, b=.8), tall * w, 4, rings,
              .004 * np.sin(2 * np.pi * (T * 1.1 + .1)) * side, roll=.12 * side, tips=(.004, .014))
    for n, up, y, half, strands in [(9, -.007, .333, .74, 3), (6, -.0035, .336, .66, 4)]:  # the fringe
        x = np.linspace(-1, 1, n) + r.normal(0, .03, n)
        el = np.degrees(np.arctan2(y - .31, .118)) - 7 * np.abs(x) ** 3 + r.normal(0, .8, n)
        d = slerp(unit(np.stack([.05 * x, np.ones(n), .11 + 0 * x], 1)), toward(x * 50, el))
        s.lay(d, up + dip(.006, .2), lambda p: spread(p, half) * taper(tip=.65), .0065, strands, 22, tips=(.004, .008))
    return s


def hanging(s, layers, part, waves, tips=(.003, .016)):
    """Long hair, from the part to its ends, all around the head: `layers`, the lower one first, have how many locks,
    height over the body, the ends (azimuth -> height, azimuth), overlap, thickness and rings. `waves` is their size
    in metres and how many of them; they run in step, as if set together."""
    r, (size, count) = s.rng, waves
    for upper, (n, up, end, half, tall, rings) in enumerate(layers):
        first = 54 if upper else 56.5  # the lower layer must not look out beside the face, but it closes the gap to the skin
        az = np.linspace(first, 360 - first, n) + r.normal(0, 60 / n, n) * (np.arange(n) % (n - 1) > 0)
        side, back = around(az)
        y, to = end(az)
        to = az + (to - az + 180) % 360 - 180
        el = s.body.low(to, y + r.normal(0, .004, n))
        # The first part lies on the head, the rest hangs, straight down at first.
        top = slerp(part(side, back), toward(az, 0 * az + 4))[:, np.linspace(0, MANY - 1, 36).astype(int)]
        rest = toward(az[:, None] + (to - az)[:, None] * ease(T, .25, 1), 4 + (el - 4)[:, None] * T)[:, np.linspace(0, MANY - 1, 45).astype(int)[1:]]
        d = np.pad(np.concatenate([top, rest], 1), ((0, 0), (24, 24), (0, 0)), "reflect", reflect_type="odd")  # so that the ends stay
        d = unit(gaussian_filter1d(d, 6, axis=1)[:, 24:-24])
        turn = 2 * np.pi * (count * T + .35 * np.sin(np.radians(az) * 2)[:, None] + r.normal(0, .03, (n, 1)))
        side, swing = side[:, None], size * ease(T, .15, .5)
        front, loose = 1 - ease(back, .02, .2)[:, None], (.35 + .65 * ease(back, 0, .15))[:, None]  # beside the face it leans on it
        s.lay(d, up + .5 * swing * np.cos(turn) + dip(.0035, .10) - (.003 if upper else .009) * front * ease(T, .06, .2),
              lambda p: spread(p, half) * taper(tip=.72, b=.8), tall * r.uniform(.85, 1.15, (n, 1)), 4, rings,
              swing * np.sin(turn) * side * loose, .0016 + .003 * ease(T, .5, .8),
              roll=side * (.12 * ease(T, .1, .4) + .45 * front * ease(T, 0, .1)) + 18 * size * np.cos(turn) * ease(T, .2, .5), tips=tips, point=.014)


def middle(side, back):
    return unit(np.stack([side * -.025, np.ones(len(side)), 1.12 - 1.6 * back ** .8], 1))


def lob(head):
    # Almost to the shoulders in soft waves, parted in the middle, a little shorter behind.
    s = Style(Body(head, lambda az, el: 13 + 0 * az, {
        45: (98, 100, 101, 102, 101, 98, 96, 94, 92, 86, 80), 62: (92, 93, 95, 97, 97, 95, 94, 93, 92, 88, 82),
        90: (91, 95, 101, 104, 104, 102, 101, 101, 101, 98, 95), 135: (96, 101, 105, 106, 105, 102, 101, 102, 103, 105, 120),
        180: (99, 104, 107, 107, 104, 100, 98, 98, 99, 101, 106)}), 29, .010)
    end = lambda y: lambda az: (y + .024 * around(az)[1], az)
    hanging(s, [(23, -.009, end(.161), .74, .007, 30), (22, -.002, end(.169), .66, .010, 34)], middle, (.0055, 2.2))
    return s


# Long hair parts at the shoulders: in front it falls on the chest, behind on the back, down to where the bust ends.
LONG = {45: (98, 100, 101, 102, 101, 97, 92, 88, 83, 78, 74, 74, 82, 92), 62: (92, 93, 94, 95, 94, 91, 89, 87, 85, 82, 80, 82, 92, 102),
        90: (91, 95, 99, 100, 99, 97, 95, 94, 94, 97, 108, 120), 135: (96, 101, 103, 103, 102, 99, 98, 99, 102, 111, 131, 147, 152),
        180: (99, 104, 105, 104, 101, 97, 95, 95, 98, 103, 109, 114, 119, 122)}


def ends(front, behind):
    def end(az):
        side, back = around(az)
        a, back = 50 + 130 * back, (1 - back) * 130 / 83
        fore = a < 97
        return np.where(fore, front + .018 * ease(a, 70, 97), behind + .040 * back), side * np.where(fore, 38 + (a - 54) * .52, 180 - 37 * back)
    return end


def long_straight(head):
    s = Style(Body(head, lambda az, el: 13 + 0 * az, LONG), 31, .010)
    hanging(s, [(25, -.009, ends(.086, .098), .76, .007, 32), (24, -.002, ends(.094, .106), .66, .010, 36)], middle, (.0012, 1.5), (.003, .020))
    return s


def long_waves(head):
    # Parted on the left, big waves.
    lift = lambda az, el: 16 + 4 * np.exp(-(az / 60) ** 2 - ((el - 55) / 20) ** 2)
    s = Style(Body(head, lift, {az: np.add(row, 4) for az, row in LONG.items()}), 37, .012)
    part = lambda side, back: unit(np.stack([.34 * (1 - back) - side * .03, np.ones(len(side)), 1.05 - 1.5 * back ** .8], 1))
    hanging(s, [(23, -.010, ends(.088, .100), .78, .008, 36), (21, -.002, ends(.096, .108), .70, .012, 40)], part, (.0095, 2.6), (.003, .020))
    return s


def curve(points):
    """A smooth line (MANY, 3) through these points."""
    points = np.asarray(points, float)
    at = np.r_[0, np.cumsum(np.linalg.norm(np.diff(points, axis=0), axis=1))]
    fine = CubicSpline(at, points)(np.linspace(0, at[-1], 400))
    s = np.r_[0, np.cumsum(np.linalg.norm(np.diff(fine, axis=0), axis=1))]
    return np.stack([np.interp(T * s[-1], s, q) for q in fine.T], 1)


def frame(c, v):
    """Two directions across a line that turn as little as possible; the second starts as v."""
    along, vs = unit(np.gradient(c, axis=0)), []
    for t in along:
        v = unit(v - t * (v @ t)); vs.append(v)
    vs = np.array(vs)
    return np.cross(vs, along), vs


def bundle(s, c, v, n, radius, turn=.8, strands=3, rings=22, tall=.0075, first=0., **shape):
    """Locks around the line c, at `radius` (MANY,) from it, that turn slowly around it."""
    u, v = frame(c, v)
    a = first + 2 * np.pi * (np.arange(n)[:, None] + s.rng.normal(0, .1, (n, 1))) / n + turn * T
    way = np.cos(a)[..., None] * u + np.sin(a)[..., None] * v
    w = np.maximum(.78 * 2 * np.pi / n * radius, .0025) * s.rng.uniform(.85, 1.15, (n, 1))
    s.grids.append(locks(s.rng, c + way * radius[:, None], way, w, np.minimum(tall, w * .8), strands, rings, **shape))


def ring(s, middle, axis, radius, thick, sides=10, rings=26):
    """A band around what is gathered."""
    u = unit(np.cross(axis, [1., .1, .2])); v = np.cross(axis, u)
    a, b = np.linspace(0, 2 * np.pi, rings), 2 * np.pi * np.arange(sides) / sides
    way = np.cos(a)[:, None] * u + np.sin(a)[:, None] * v
    s.grids.append((middle + way[:, None] * (radius + thick * np.cos(b))[None, :, None] + axis * (1.3 * thick * np.sin(b))[None, :, None])[None])


def gather(s, to, wide=.075, climb=.010):
    """Combs the hair from the hairline all around to one place, over the ears."""
    a = np.linspace(-180, 180, 1441)
    e = np.maximum(hairline(a), np.interp(np.abs(a), [60, 66, 88, 92], [-90, 6, 3, -90]))  # above the sideburns
    line = np.r_[0, np.cumsum(np.linalg.norm(np.diff(s.body.head.skull(toward(a, e)), axis=0), axis=1))]
    u = unit(np.cross(to, [1., 0, 0])); g = np.cross(u, to)
    for k, (n, up, half, tall, strands, rings) in enumerate([(34, -.004, .74, .005, 3, 24), (32, -.0005, .66, .0065, 4, 28)]):
        az = np.sort(np.interp((np.arange(n) + .5 * k + s.rng.normal(0, .1, n)) / n % 1 * line[-1], line, a))
        start = toward(az, np.interp(az, a, e) + s.rng.uniform(-.6, 1.2, n))
        way = unit(np.stack([start @ u, start @ g], 1))
        d = slerp(start, unit(to + wide * (way[:, :1] * u + way[:, 1:] * g)), 8 * np.sign(az) * np.exp(-((np.abs(az) - 72) / 16) ** 2))
        closed = lambda p: spread(np.concatenate([p[-1:], p, p[:1]]), half, .0016, .015)[1:-1]  # the last lock is beside the first
        s.lay(d, up + dip(.0045, .16) + climb * ease(T, .86, 1), lambda p: np.maximum(closed(p), .0016) * taper(.55), tall * taper(.6, a=.12),
              strands, rings, tips=(.001, .002), point=.004)
    sideburns(s, .004, -.001, .55)


def ponytail(head):
    # Combed back smoothly and tied high, the tail falls in one big S.
    s = Style(Body(head, lambda az, el: 6.5 + 4 * ease(el, 10, 60), rise=14), 41, .0055)
    to = toward(180., 36.)
    gather(s, to)
    at, axis = s.body(to[None])[0], s.body.out(to[None])[0]
    ring(s, at + axis * .009, axis, .0125, .0052)
    c = curve([at + axis * .004, at + axis * .030 + [0, .004, 0], [.002, .338, -.150], [.008, .265, -.150], [-.004, .195, -.122], [.004, .128, -.108]])
    size = .009 + .017 * ease(T, .04, .34) - .010 * ease(T, .5, .95)
    bundle(s, c, np.array([0, 0, 1.]), 6, size * .5, first=.4, tips=(.006, .03), point=.022)
    bundle(s, c, np.array([0, 0, 1.]), 10, size * taper(tip=.65, b=.8), strands=4, rings=34, tall=.010, tips=(.006, .045), point=.024)
    return s


def bun(head):
    # Everything combed up into a coil on top, a few strands got away.
    s = Style(Body(head, lambda az, el: 6 + 3.5 * ease(el, 10, 60), rise=14), 43, .0055)
    r, to = s.rng, toward(180., 70.)
    gather(s, to, .17, .004)
    at, axis = s.body(to[None])[0], s.body.out(to[None])[0]
    u = unit(np.cross(axis, [1., 0, 0])); v = np.cross(axis, u)
    middle = at + axis * .022
    def ball(a, b, k=1.):  # around the axis, from the axis down
        q = np.stack([np.cos(a) * np.sin(b), np.sin(a) * np.sin(b), np.cos(b)], -1) * [.034, .034, .027] * k
        return middle + q[..., :1] * u + q[..., 1:2] * v + q[..., 2:] * axis
    a, b = np.meshgrid(2 * np.pi * np.arange(24) / 24, np.linspace(.02, 2.4, 12))
    s.grids.append(ball(a, b, .93)[None])
    a = 2 * np.pi * (np.arange(8)[:, None] + r.normal(0, .06, (8, 1))) / 8 + 3.7 * T ** .9
    b = np.broadcast_to(2.25 - 2.21 * T, a.shape)
    p, w = ball(a, b), np.clip(.72 * 2 * np.pi / 8 * .034 * np.sin(b), .003, .016)
    s.grids.append(locks(r, p, unit(p - middle), w, np.minimum(.010, w * .85), 4, 34, tips=(.001, .002), point=.004))
    ring(s, at + axis * .003, axis, .0245, .0045)
    for sign in (1, -1):  # a loose strand at each temple
        x = np.array([sign, 1, 1])
        root = s.body(toward(np.array([sign * 61.]), np.array([20.])), -.002)[0]
        c = curve([root, x * [.0770, .318, .066], x * [.0800, .292, .064], x * [.0765, .266, .061], x * [.0730, .244, .060], x * [.0745, .222, .064]])
        out = np.broadcast_to(unit(np.array([sign * 1., 0, .6])), (1, MANY, 3))
        s.grids.append(locks(r, head.clear(c, .003)[None], out, .0068 * taper(.6, .5, .3, 0), .0050, 3, 24, tips=(.004, .010), point=.020))
    return s


def braids(head):
    # Parted from the forehead to the neck, two plaits over the shoulders.
    s = Style(Body(head, lambda az, el: 7 + 4 * ease(el, 10, 60), rise=14), 47, .0055)
    r = s.rng
    sideburns(s, .004, -.001, .55)
    for sign in (1, -1):
        to = toward(sign * 122., -36.)
        for n, up, half, tall, strands, rings in [(19, -.004, .76, .0055, 3, 24), (18, 0., .66, .0075, 4, 28)]:
            q = np.linspace(-68, 186, n) + r.normal(0, 1.5, n)  # below 0 along the hairline, above along the part
            edge = toward(sign * -np.minimum(q, 0), np.maximum(hairline(np.minimum(q, 0)), 6) + 1)
            f = np.radians(np.maximum(q, 0) + 41)
            start = np.where((q > 0)[:, None], np.stack([sign * -.012 * ease(q, 0, 8), np.sin(f), np.cos(f)], 1), edge)
            g = np.cross(unit(np.cross(to, [0, 1., 0])), to)
            d = slerp(unit(start), unit(to + .06 * np.linspace(-1, 1, n)[:, None] * g), sign * 17 * ease(-q, -80, 0))
            s.lay(d, up + dip(.007, .14) + .006 * ease(T, .85, 1), lambda p: spread(p, half, .002, .016) * taper(.35, a=.12), tall * taper(.6, a=.12),
                  strands, rings, tips=(.001, .002), point=.004)
        at, axis = s.body(to[None])[0], s.body.out(to[None])[0]
        x = np.array([sign, 1, 1])
        c = curve([at + axis * .004, x * [.072, .208, -.012], x * [.080, .178, .002], x * [.083, .152, .026], x * [.077, .126, .056], x * [.069, .104, .076],
                   x * [.066, .087, .086]])
        c = gaussian_filter1d(head.clear(c, .0125), 3, axis=0, mode="nearest")
        t = np.linspace(0, .84, 240)
        cc, uu, vv = (np.stack([np.interp(t, T, k) for k in q.T], 1) for q in (c, *frame(c, axis)))
        thin = 1 - .35 * t
        turn = 2 * np.pi * (t * np.linalg.norm(np.diff(c, axis=0), axis=1).sum() / .037 + np.arange(3)[:, None] / 3)
        p = cc + uu * (.0088 * thin * np.sin(turn))[..., None] + vv * (.0046 * thin * np.sin(2 * turn))[..., None]
        out = unit(vv + .55 * uu * np.sin(turn)[..., None])
        s.grids.append(locks(r, p, out, .0074 * thin, .0078 * thin, 3, 84, low=4, tips=(.0005, .001), point=.004, grooves=(.25, .45)))
        ring(s, cc[-1], unit(cc[-1] - cc[-4]), .0074, .0034, 8, 18)
        rest = c[int(.83 * MANY):]
        tuft = curve([rest[0], rest[len(rest) // 2], rest[-1] + (rest[-1] - rest[0]) * .25])
        bundle(s, tuft, axis, 6, .0045 + .0055 * ease(T, 0, .5) - .005 * ease(T, .6, 1), .5, 2, 14, tips=(.003, .008), point=.014)
    return s


STYLES = {"side_part": side_part, "quiff": quiff, "crop": crop, "buzz": buzz, "curls": curls, "afro": afro, "pixie": pixie, "bob": bob, "lob": lob,
          "long_straight": long_straight, "long_waves": long_waves, "ponytail": ponytail, "bun": bun, "braids": braids}

# The strokes of a brow: from and to, along it (0 at the nose, 1 at the temple) and across it (-1 to 1). A fan stands
# up at the nose, the others lie along the bone like leaves, the lower ones first.
STROKES = np.array([(.20, -.60, .56, -.05), (.38, -.55, .74, -.05), (.56, -.45, .90, -.05), (.12, -.62, .40, .15), (.00, -.70, .20, .42),
                    (.30, .50, .66, .32), (.48, .42, .84, .10), (.66, .30, 1.0, -.02), (.02, -.05, .28, .62), (.14, .30, .50, .55)])

# The line of a brow from the nose outwards, x and y in mm, and its half width along it.
BROWS = {
    "soft": dict(line=[(12.5, 320.5), (27, 323), (42, 323.8), (58.5, 317.5)], half=[2.6, 3.0, 2.3, .8], tall=.0017),
    "arched": dict(line=[(12.5, 319.8), (28, 323.8), (45, 327), (60, 317.5)], half=[2.4, 2.7, 2.0, .6], tall=.0017),
    "straight": dict(line=[(12.5, 321.5), (29, 322.6), (45, 322.2), (60, 318.5)], half=[3.2, 3.5, 3.0, 1.2], tall=.0021),
    "full": dict(line=[(10.5, 320.8), (27, 323.5), (45, 324.5), (62, 316.8)], half=[4.2, 4.8, 4.0, 1.4], tall=.0027, strands=3),
}


def brows(head, line, half, tall, strands=2):
    """A strip of overlapping strokes over each eye."""
    r, grids, sc = np.random.default_rng(1), [], scene(head.v, head.f)
    line = curve(np.array([(x, y, 0) for x, y in line]) / 1000)
    half = PchipInterpolator(np.linspace(0, 1, len(half)), half)(T) / 1000
    up = unit(np.stack([-np.gradient(line[:, 1]), np.gradient(line[:, 0]), 0 * T], 1))

    def on_skin(sign, u, m, lift):
        """Points of the skin at u along the strip and m across it, `lift` above it, and which way it faces."""
        at = lambda q: np.interp(u, T, q)
        x, y = (at(line[:, i]) + m * at(half) * at(up[:, i]) for i in (0, 1))
        q = np.stack([sign * x, y, .3 + 0 * u], -1).reshape(-1, 3)
        hit = sc.ray_intersect_preliminary(mi.Ray3f(mi.Point3f(q.T.astype(np.float32)), mi.Vector3f(0, 0, -1)))
        q[:, 2] -= np.array(hit.t)
        out = unit(gaussian_filter1d(head.near(q)[1].reshape(*u.shape, 3), 5, axis=-2, mode="nearest"))
        return q.reshape(*u.shape, 3) + out * np.broadcast_to(lift, u.shape)[..., None], out

    for sign in (1, -1):
        p, out = on_skin(sign, .03 + .93 * T[None], 0 * T[None], -.0003)  # what the strokes lie on
        grids.append(locks(r, p, out, .74 * half * ease(T, -.1, .06), np.minimum(.6 * tall, half * .6), 2, 16, low=1, tips=(.0005, .001), point=.006, left=(.5, 0)))
        u0, m0, u1, m1 = (STROKES + r.normal(0, .02, STROKES.shape)).T[..., None]
        u, m = np.clip(u0 + (u1 - u0) * T, 0, 1), m0 + (m1 - m0) * T ** .8
        p, out = on_skin(sign, u, m, .0001 + .0005 * T + .00006 * np.arange(len(STROKES))[:, None])
        w = np.interp(u, T, half) * .56 * taper(.5, .4, .3, .4)
        grids.append(locks(r, p, out, w, np.minimum(tall, w * .9), strands, 13, low=1, tips=(.0006, .0015), point=.0045, left=(.55, .2, 0), grooves=(.3, .6)))
    return grids


def check(path, grids):
    """Reads a file like the page does. Every point that can be seen must be where it was modelled, no lock may be
    inside out, and it must not get too heavy."""
    data = gzip.decompress(path.read_bytes())
    shorts = np.frombuffer(data[:len(data) // 2 * 2], "<i2").astype(int)
    n, (groups, count, face) = sum(g[..., 0].size for g in grids), shorts[:3]
    at, start = 3 + 3 * groups + 4 * count + 6 * n * face, 0
    steps, shade = shorts[at:at + 3 * n].reshape(3, n).T, np.frombuffer(data[2 * (at + 3 * n):], np.uint8)
    assert len(shade) == n + 12466 and shade[n:].min() >= .3 * 255
    for g in grids:
        size = g[..., 0].size
        q = steps[start:start + size].reshape(g.shape).copy()
        q[:, 0], q[:, 1:] = np.cumsum(q[:, 0], 1), np.cumsum(q[:, 1:], 1)
        seen = np.cumsum(shade[start:start + size].reshape(g.shape[:3]), 1, dtype=np.uint8) > 0
        assert np.abs(np.cumsum(q, 1) * UNIT + MID - g)[seen].max(initial=0) < UNIT, "points moved"
        v, f = (g - g.mean((1, 2), keepdims=True)).reshape(len(g), -1, 3), quads((1, *g.shape[1:3]))
        assert (np.einsum("nfx,nfx->n", v[:, f[:, 0]], np.cross(v[:, f[:, 1]], v[:, f[:, 2]])) > 0).all(), "inside out"
        start += size
    assert path.stat().st_size < 150 * 1024, "too big"


def pictures(port):
    """Every style on the clay head, from web/look.html. Needs the page's dev server, and Chrome."""
    import base64
    from io import BytesIO

    from PIL import Image
    from playwright.sync_api import sync_playwright
    with sync_playwright() as p:
        page = p.chromium.launch(channel="chrome", args=["--use-angle=metal", "--enable-gpu"]).new_page(viewport={"width": 640, "height": 640})
        page.goto(f"http://localhost:{port}/look.html")
        page.wait_for_function("window.look", timeout=60000)
        for prefix, styles, view in ("hair", ["none", *STYLES], [-35, 6, .70, .307]), ("brows", ["none", *BROWS], [0, 0, .33, .312]):
            for style in styles:
                data = page.evaluate("async ([wears, view]) => { await look.set(wears); return look.shot(...view); }", [{prefix: style}, view])
                image = Image.open(BytesIO(base64.b64decode(data.split(",")[1]))).resize((160, 160), Image.LANCZOS)
                path = OUT / f"{'brows-' if prefix == 'brows' else ''}{style}.webp"
                image.save(path, quality=85)
                assert path.stat().st_size < 10_000, f"{path} is too big"


if __name__ == "__main__":
    if sys.argv[1:2] == ["--pictures"]:
        sys.exit(pictures(sys.argv[2]))
    head = Head()
    OUT.mkdir(parents=True, exist_ok=True)
    for name in sys.argv[1:] or [*STYLES, *("brows-" + b for b in BROWS)]:
        brow, path = name.removeprefix("brows-"), OUT / f"{name}.bin"
        grids = brows(head, **BROWS[brow]) if brow != name else STYLES[name](head).grids
        path.write_bytes(pack(name, head, grids, brow != name))
        check(path, grids)
