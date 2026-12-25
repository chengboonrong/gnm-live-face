"""Bake the head shapes to choose from, and the sliders on top of them: web/public/faces.{json,bin}.

    python tools/bake_faces.py [folder]     # bake, check, and print what every slider does
    uv run --with playwright python tools/bake_faces.py --thumbs 5202     # then draw web/public/faces/<id>.webp;
                                                     # the page's dev server has to listen on that port

Shapes come from GNM's own statistics of real heads. GNM v3 and v4 share one mesh and one template,
so the v3 sampler (female, male) works for our v4 head. Offsets are 16-bit, in the vertex order of
web/public/gnm_head.glb; web/src/shape.ts reads them.

A slider is the most probable change of a real face that moves one measure (the width of the nose)
and holds the others, blended out around its region. Where faces hardly differ on their own (size,
width and tilt of the eyes, plain stretches) it is a smooth warp. A base head is a sampled person,
with the traits of its kind made stronger and a few sliders on top.
"""
import base64
import json
import sys
from functools import partial
from pathlib import Path

import numpy as np
from gnm.shape import gnm_landmarks, gnm_numpy, semantic_sampler
from scipy import sparse
from scipy.interpolate import LinearNDInterpolator
from scipy.spatial import cKDTree
from scipy.spatial.distance import cdist

SCALE = 2e-6  # metres per unit: up to 65 mm, in steps no eye can see
V = gnm_numpy.GNMMajorVersion
head = gnm_numpy.GNM.from_remote(version=V.V4, variant=gnm_numpy.GNMVariant.OPENXR_HEAD)
v3 = gnm_numpy.GNM.from_remote(version=V.V3, variant=gnm_numpy.GNMVariant.HEAD)
assert np.array_equal(head.quads, v3.quads) and np.allclose(head.template_vertex_positions, v3.template_vertex_positions, atol=1e-5)
ORDER = np.concatenate([head.vertex_group_indices(c) for c in head.mesh_component_names])
REST = head.template_vertex_positions.astype(float)
MM = REST * 1e3
FLIP, MIRROR = np.array([-1, 1, 1]), head.mirror_indices
symmetric = lambda d: (d + d[..., MIRROR, :] * FLIP) / 2
MORPH = dict(zip(head.expression_names, head.expression_basis.astype(float)))

# 4000 people, 500 of each kind the sampler knows: four female, four male. Only the numbers that shape the
# skin are used; those of the eyes and teeth stay 0, so eyeballs are only ever moved.
DIM = sum(n.startswith("head_") for n in v3.identity_names)
BASIS = symmetric(v3.vertex_identity_basis[:DIM].astype(float))
FLAT = BASIS.reshape(DIM, -1)
_rng, _sampler = np.random.default_rng(1), semantic_sampler.IdentitySampler.from_local(V.V3)
KINDS = np.stack([_sampler.sample_identity(sex, e, 500, _rng)[:, :DIM] for sex in semantic_sampler.Gender for e in semantic_sampler.Ethnicity]).astype(float)
PEOPLE = KINDS.reshape(-1, DIM)

# ---- places. Points are millimetres on the clay head, on the character's left (x > 0).
group = head.vertex_group_indices
both = lambda name: group("left_" + name, "right_" + name)
SKIN, INSIDE, BALLS = group("skin_exterior"), group(*head.mesh_component_names[3:]), [group("left_eye"), group("right_eye")]
CENTRE = head.template_joint_positions[2].astype(float)  # of the left eye
_tree = cKDTree(MM[SKIN])
_marks = gnm_landmarks.load_landmarks(gnm_landmarks.GNMLandmarksType.HEAD_SPARSE_68)
MARK = _marks.indices[np.arange(68), _marks.weights.argmax(1)]  # the usual 68; 42-47 is the character's left eye
EDGES = np.unique(np.sort(np.concatenate([head.quads[:, [i, (i + 1) % 4]] for i in range(4)]), 1), axis=0)
_n = sparse.coo_matrix((np.ones(2 * len(EDGES)), (EDGES.ravel(), EDGES[:, ::-1].ravel())), (len(REST),) * 2).tocsr()
LINK = sparse.diags(1 / np.maximum(np.asarray(_n.sum(1)).ravel(), 1)) @ _n  # the mean of the neighbours
_mask = lambda ids: np.isin(np.arange(len(REST)), ids)
_corners = np.flatnonzero(LINK @ (LINK @ _mask(MARK[[36, 39, 42, 45]])))
LIDS, LIPS = np.r_[group("eye_sockets", "eyes"), _corners], group("upper_lip", "lower_lip", "mouth_sock")


def box(x=(0, 999), y=(-999, 999), z=(-999, 999)):
    p = np.c_[np.abs(MM[SKIN, 0]), MM[SKIN, 1:]]
    return SKIN[np.all([(p[:, i] >= r[0]) & (p[:, i] <= r[1]) for i, r in enumerate((x, y, z))], 0)]


def ramp(x, low, high):
    t = np.clip((x - low) / (high - low), 0, 1)
    return t * t * (3 - 2 * t)


def near(core, fall):
    """1 on these vertices, smoothly down to 0 `fall` mm away."""
    t = 1 - ramp(cKDTree(MM[core]).query(MM)[0], 0, fall)
    for _ in range(10):
        t = (t + LINK @ t) / 2
    return t


EYES_OFF, LIPS_OFF = 1 - near(LIDS, 9), 1 - near(LIPS, 9)


# ---- measures: (row * offsets).sum() is how much more of it a head has, in metres
def _axis(k, *where):
    r = np.zeros_like(REST)
    for v in where:
        r[MARK[v] if isinstance(v, int) else SKIN[_tree.query(v)[1]], k] += 1 / len(where)
    return r


def _mean(k, vertices):
    r = np.zeros_like(REST)
    r[vertices, k] = 1 / len(vertices)
    return r


def _corner(a, b, c):
    """How far b sticks out of the line from a to c, seen from the front."""
    a, b, c = MARK[[a, b, c]]
    u, w, r = (REST[a] - REST[c])[:2], (REST[b] - REST[c])[:2], np.zeros_like(REST)
    along, n = w @ u / (u @ u), np.array([u[1], -u[0]]) / np.linalg.norm(u)
    r[b, :2], r[a, :2], r[c, :2] = n, -along * n, (along - 1) * n
    return r


X, Y, Z = (partial(_axis, k) for k in range(3))
BALL_X, BALL_Y, BALL_Z = (_mean(k, BALLS[0]) for k in range(3))


def measures(y, z):
    """name -> row; y and z are where heights and depths are measured from."""
    rows = {
        "face_width": X(15, 16, (71, 300, 62)),
        "face_length": Y(27) - Y(8),
        "jaw_width": X(12, 13),
        "jaw_angle": _corner(15, 13, 11),
        "chin_length": y - Y(8),
        "chin_width": X(9, (25, 200, 113)),
        "chin_forward": Z((0, 203, 129)) - z,
        "cheekbones": X((56, 276, 100)) + Z((48, 276, 108)) - z,
        "cheeks": X((52, 238, 95)) + Z((44, 238, 104)) - z,
        "forehead_height": Y((0, 378, 90)) - y,
        "forehead_slope": Z((0, 350, 117), (25, 350, 112)) - Z((0, 322, 125)),
        "temples": X((70, 318, 70), (66, 318, 80)),
        "neck_width": X((56, 165, 20), (52, 150, 30)),
        "brow_height": Y(23, 24, 25) - y,
        "brow_ridge": Z(22, 23, 24) - Z((10, 335, 124), (25, 335, 120)),
        "brow_tilt": Y(22) - Y(26),
        "eye_width": X(45) - X(42),
        "eye_spacing": BALL_X,
        "eye_height": BALL_Y - y,
        "eye_tilt": Y(45) - Y(42),
        "eye_depth": BALL_Z - z,
        "eye_open": Y(43, 44) - Y(46, 47),
        "eye_fold": Z((30, 313, 118), (38, 312, 115)) - Y((30, 313, 118), (38, 312, 115)) - BALL_Z + BALL_Y,
        "nose_length": Y(27) - Y(33),
        "nose_width": X((21.5, 262, 122), 35),
        "bridge_width": X((8, 290, 125), (9, 283, 126)),
        "bridge_height": Z(27, 28) - z,
        "nose_tip": Y(30) - Y(33),
        "tip_size": X((9, 266, 141), (9, 270, 139)),
        "nose_forward": Z(30) - z,
        "mouth_width": X(54),
        "mouth_height": Y(62, 66) - y,
        "upper_lip": Y(51, 52) - Y(62, 63),
        "lower_lip": Y(66, 65) - Y(57, 56),
        "mouth_forward": Z(51, 57) - z,
        "mouth_corners": Y(54) - Y(62, 66),
        "ear_size": Y((78, 300, 20)) - Y((76, 244, 25)),
        "ear_out": X((88, 290, 8)) - X((76, 285, 32)),
    }
    return {k: (r + r[MIRROR] * FLIP) / 2 for k, r in rows.items()}


MEASURE = measures(*(_mean(k, group("hockey_mask")) for k in (1, 2)))  # people: from the middle of the face
PLAIN = measures(0, 0)  # sliders: how far the place itself goes
SPREAD = {k: (PEOPLE @ (FLAT @ r.ravel())).std() for k, r in MEASURE.items()}  # standard deviation among the 4000

# What a slider is meant to take along; nothing else should change.
ALONG = {
    "face_width": ("temples", "jaw_width", "jaw_angle", "cheeks", "cheekbones"),
    "face_length": ("forehead_height", "eye_height", "chin_length", "nose_length", "mouth_height", "nose_tip", "brow_height", "brow_tilt", "ear_size", "upper_lip", "lower_lip"),
    "jaw_width": ("jaw_angle", "cheeks", "chin_width"),
    "jaw_angle": ("jaw_width",),
    "chin_length": ("face_length", "jaw_angle"),
    "chin_width": ("jaw_angle",),
    "cheeks": ("jaw_width", "jaw_angle", "face_width"),
    "brow_tilt": ("brow_height", "brow_ridge", "forehead_height"),
    "eye_size": ("eye_width", "eye_open", "eye_depth"),
    "eye_fold": ("eye_open", "brow_height", "brow_ridge"),
    "eye_lid": ("eye_open", "eye_fold"),
    "nose_length": ("face_length",),
}


def likely(measure, region, reach, hold=100):
    """The most probable change of a face that moves this measure by `reach` standard deviations, with the other
    measures and the skin outside the region held in place; both softly, for the change to stay natural. (The
    big shapes of the jaw get dents when the others are held as tightly as `hold` 100.)"""
    out, part = np.zeros(len(REST)), FLAT * np.repeat(region, 3)
    out[SKIN] = (1 - region[SKIN]) / len(SKIN)
    cost = np.eye(DIM) + 3e8 * (FLAT * np.repeat(out, 3)) @ FLAT.T
    rows = {k: part @ r.ravel() for k, r in MEASURE.items()}
    for k, j in rows.items():
        if k != measure and k not in ALONG.get(measure, ()):
            cost += hold * np.outer(j, j) / SPREAD[k] ** 2
    d = (np.linalg.solve(cost, rows[measure]) @ part).reshape(-1, 3)
    return d * reach * SPREAD[measure] / (d * MEASURE[measure]).sum()


# ---- what has to hold for every shape
_left = REST[:, 0] > 0
mirrored = lambda d: d[MIRROR] * FLIP
pair = lambda d: np.where(REST[:, :1] >= 0, d, mirrored(d))  # what the left half does, the right one mirrors
_rim = _mask(group("eye_sockets", "&skin_exterior")) & _left
FRONT_LID = _mask(SKIN) & ~_mask(group("eye_sockets")) & _left
_lid = _rim | (FRONT_LID & (LINK @ _rim > 0))
_above = MM[:, 1] > np.interp(MM[:, 0], MM[MARK[[42, 45]], 0], MM[MARK[[42, 45]], 1])  # the line from corner to corner
_among = lambda m: EDGES[m[EDGES].all(1)]
LID_EDGES = _among(_lid & _above), _among(_lid & ~_above)  # of the left eye; the right one is looked at in the mirror
LIP_EDGES = _among(_mask(group("upper_lip"))), _among(_mask(group("lower_lip")))


def gap(p, edges, inset):
    """How far the upper edge is above the lower one at 25 places across, in mm. Under 0 they overlap."""
    ends = np.array([[p[e, 0].min(), p[e, 0].max()] for e in edges])
    x, y = np.linspace(ends[:, 0].max() + inset, ends[:, 1].min() - inset, 25)[:, None], []
    for e, pick in zip(edges, (np.nanmin, np.nanmax)):
        a, b = p[e[:, 0]], p[e[:, 1]]
        t = (x - a[:, 0]) / np.where(a[:, 0] == b[:, 0], 1, b[:, 0] - a[:, 0])
        y.append(pick(np.where((t >= 0) & (t <= 1), a[:, 1] + t * (b[:, 1] - a[:, 1]), np.nan), 1))
    return (y[0] - y[1]) * 1e3


open_eye = lambda p: gap(p, LID_EDGES, 0.002)


def lids(d):
    """How much further the lids have to go to shut the left and the right eye as far as the clay head's, as a share of its way."""
    return [(open_eye(p + turn(d)).mean() - open_eye(p).mean()) / (open_eye(p).mean() - open_eye(p + turn(MORPH[k])).mean())
            for k, turn, p in (("eyes_closed_l", np.asarray, REST), ("eyes_closed_r", mirrored, mirrored(REST)))]


# The skin over the left eyeball, seen from its middle: the edge of the lids where it is, the rest as it lies when the eye is shut.
_ball, _socket = REST[BALLS[0]] - CENTRE, _mask(group("eye_sockets")) & _left
_front = REST[group("eye_exteriors", "&left_eye")] - CENTRE
_front = _front[_front[:, 2] > 0.002]
_radius = LinearNDInterpolator(_front[:, :2] / np.linalg.norm(_front, axis=1, keepdims=True), np.linalg.norm(_front, axis=1))
SHUT = MORPH["eyes_closed_l"] * ~_socket[:, None]
OVER = REST + SHUT - CENTRE
OUT = OVER / np.linalg.norm(OVER, axis=1, keepdims=True)
HOLD = 1 - ramp(np.nan_to_num(np.linalg.norm(OVER, axis=1) - _radius(OUT[:, :2]), nan=1), 0.0015, 0.006)
HOLD[~(_socket | FRONT_LID) | (OVER[:, 2] < 0.002)] = 0

_up, _low, _even = group("upper_lip"), group("lower_lip"), symmetric(REST)
_far, _to = cKDTree(_even[_low]).query(_even[_up])
_back = cKDTree(_even[_up]).query(_even[_low])[1]
_pair = (_far < 0.0012) & (_back[_to] == np.arange(len(_up)))
UPPER, LOWER = _up[_pair], _low[_to[_pair]]  # where the lips touch: a vertex of the upper one and its partner

AROUND = box((0, 85), (175, 280), (20, 150))  # the skin that teeth, gums and tongue go along with
FOLLOW = np.exp(-cdist(_even[INSIDE], _even[AROUND], "sqeuclidean") / (2 * 0.008 ** 2))
FOLLOW /= FOLLOW.sum(1, keepdims=True)


def moved(ball, was):
    """An eyeball's growth and the shift of its middle, from where its vertices were (from the middle) and how they move."""
    a, b = was - was.mean(0), ball - ball.mean(0)
    k = (a * b).sum() / (a * a).sum()
    return k, ball.mean(0) - k * was.mean(0)


def settle(d, base=False):
    """Symmetric, with skin that keeps its distance to the eyeballs, lips that still touch, and teeth, gums and
    tongue that go along with the skin around them. (A base head's lids may be thicker, and its teeth come from the statistics.)"""
    d = symmetric(d)
    k, shift = moved(d[BALLS[0]], _ball)
    off = ((d + lids(d)[0] * SHUT - shift - k * OVER) * OUT).sum(1)
    if base:
        off = np.where(_socket, off, np.minimum(off - 0.0003, 0))  # a little room for sliders to add up
    d = pair(d - (HOLD * off)[:, None] * OUT)
    apart, fix = d[UPPER] - d[LOWER], np.zeros_like(d)
    for _ in range(40):
        fix = LINK @ fix
        fix[UPPER], fix[LOWER] = -apart / 2, apart / 2
    d = d + symmetric(fix)
    if not base:
        d[INSIDE] = FOLLOW @ d[AROUND]
    return symmetric(d)


eyes = lambda d, fall: pair(d * near(LIDS, fall)[:, None])


def carried(measure, region, reach):
    """As `likely`, but each eyeball takes its lids along in one piece."""
    d, hold = likely(measure, region, reach), near(LIDS, 10)[:, None]
    return hold * np.where(REST[:, :1] >= 0, 1, FLIP) * d[BALLS[0]].mean(0) + (1 - hold) * d


upwards = lambda y: np.stack([0 * y, y, 0 * y], 1)


def sliders():
    """id, label, group, words for -1 and 1, offsets at 1."""
    p, up = REST - CENTRE, REST[:, 1] - CENTRE[1]
    whole = near(box(y=(205, 999)), 60) * EYES_OFF
    jaw = near(np.r_[both("parotid_region"), box((30, 80), (195, 240), (10, 110))], 34) * LIPS_OFF
    broad = near(box((30, 80), (200, 235), (10, 110)), 45) * LIPS_OFF
    corner = near(box((55, 80), (205, 222), (35, 75)), 40) * LIPS_OFF
    chin = lambda fall: near(group("chin_region"), fall) * LIPS_OFF
    cheeks = near(np.r_[both("cheek_region"), both("parotid_region"), box((35, 80), (200, 262), (30, 115))], 30) * EYES_OFF * LIPS_OFF
    temples = near(np.r_[both("temple_region"), box((55, 90), (305, 335), (45, 95))], 34) * EYES_OFF
    neck = near(np.r_[box(y=(125, 180)), box(y=(125, 215), z=(-99, 30))], 22)
    yield "face_width", "Width", "Face", "Narrow", "Wide", likely("face_width", whole, 3)
    yield "face_length", "Length", "Face", "Short", "Long", upwards(np.where(up < 0, 0.09, 0.06) * up * ramp(MM[:, 1], 120, 190) * EYES_OFF)
    yield "jaw_width", "Jaw width", "Face", "Narrow", "Wide", likely("jaw_width", jaw, 1.2, 10) + 0.05 * broad[:, None] * REST * [1, 0, 0]
    yield "jaw_angle", "Jaw angle", "Face", "Soft", "Square", corner[:, None] * np.where(REST[:, :1] < 0, FLIP, 1) * [0.004, -0.0065, -0.003]
    yield "chin_length", "Chin length", "Face", "Short", "Long", likely("chin_length", chin(30), 2)
    yield "chin_width", "Chin width", "Face", "Pointed", "Broad", likely("chin_width", chin(34), 3, 10)
    yield "chin_forward", "Chin forward", "Face", "Receding", "Prominent", likely("chin_forward", chin(28), 2.75)
    yield "cheekbones", "Cheekbones", "Face", "Flat", "High", likely("cheekbones", near(both("zygomatic_region"), 22) * EYES_OFF, 3)
    yield "cheeks", "Cheeks", "Face", "Hollow", "Full", likely("cheeks", cheeks, 3)
    yield "forehead_height", "Forehead height", "Face", "Low", "High", upwards(0.12 * (REST[:, 1] - 0.325) * ramp(MM[:, 1], 325, 360))
    yield "forehead_slope", "Forehead slope", "Face", "Sloping", "Upright", likely("forehead_slope", near(box((0, 60), (335, 385), (40, 200)), 40) * EYES_OFF, 3)
    yield "temples", "Temples", "Face", "Hollow", "Full", likely("temples", temples, 2.5)
    yield "neck_width", "Neck", "Face", "Slim", "Thick", likely("neck_width", neck, 2.5)

    brows = lambda fall: near(np.r_[both("brow_region"), group("middle_brow_region")], fall) * EYES_OFF
    yield "brow_height", "Height", "Brows", "Low", "High", likely("brow_height", brows(30) * (1 - near(LIDS, 16)), 2.6)
    yield "brow_ridge", "Ridge", "Brows", "Flat", "Heavy", likely("brow_ridge", brows(22), 4.5)
    yield "brow_tilt", "Inner end", "Brows", "Down", "Up", likely("brow_tilt", brows(26), 7)

    orbit = near(np.r_[both("orbital_region"), LIDS], 20)
    loose = ~_mask(group("eyes"))[:, None]  # what slides over the eyeball while that stays
    turn = np.stack([-p[:, 1], p[:, 0], 0 * up], 1) * loose * np.radians(9)
    side = np.arctan2(p[:, 0], np.maximum(p[:, 2], 0.004))  # how far around the eyeball a corner is
    wide = np.stack([p[:, 2], 0 * up, -p[:, 0]], 1) * loose * np.clip(side, -1, 1)[:, None] * 0.24
    blink = symmetric(MORPH["eyes_closed_l"] + MORPH["eyes_closed_r"])
    fold = likely("eye_fold", near(box((12, 58), (308, 319), (95, 140)), 9), 2.2)  # the skin above the lid, that hangs over it or not
    yield "eye_size", "Size", "Eyes", "Small", "Large", eyes(0.15 * (p - [0, 0, 0.011]), 17)
    yield "eye_width", "Width", "Eyes", "Narrow", "Wide", eyes(wide, 14)
    yield "eye_spacing", "Spacing", "Eyes", "Close", "Wide", carried("eye_spacing", orbit, 3.5)
    yield "eye_height", "Height", "Eyes", "Low", "High", carried("eye_height", orbit, 3)
    yield "eye_tilt", "Tilt", "Eyes", "Down", "Up", eyes(turn, 12)
    yield "eye_depth", "Depth", "Eyes", "Deep-set", "Bulging", carried("eye_depth", orbit, 2.5)
    yield "eye_lid", "Upper lid", "Eyes", "Open", "Hooded", (0.2 * blink + fold) * loose

    skin = group("nose_region")
    nose = lambda low, high, fall: near(skin[(MM[skin, 1] >= low) & (MM[skin, 1] <= high)], fall) * EYES_OFF
    yield "nose_length", "Length", "Nose", "Short", "Long", likely("nose_length", nose(0, 999, 12), 2.5)
    yield "nose_width", "Wings", "Nose", "Narrow", "Wide", likely("nose_width", nose(0, 275, 14), 3)
    yield "bridge_width", "Bridge width", "Nose", "Narrow", "Wide", likely("bridge_width", nose(272, 999, 10), 4)
    yield "bridge_height", "Bridge height", "Nose", "Low", "High", likely("bridge_height", nose(275, 999, 14), 3)
    yield "nose_tip", "Tip", "Nose", "Down", "Up", likely("nose_tip", nose(0, 280, 10), 2.75)
    yield "tip_size", "Tip size", "Nose", "Fine", "Round", likely("tip_size", nose(0, 278, 10), 4)
    yield "nose_forward", "Forward", "Nose", "Flat", "Prominent", likely("nose_forward", nose(0, 285, 14), 2.4)

    mouth = lambda fall: near(LIPS, fall) * (1 - near(skin[MM[skin, 1] < 262], 4))
    yield "mouth_width", "Width", "Mouth", "Narrow", "Wide", likely("mouth_width", mouth(24), 3)
    yield "mouth_height", "Height", "Mouth", "Low", "High", likely("mouth_height", mouth(24), 2.1)
    yield "upper_lip", "Upper lip", "Mouth", "Thin", "Full", likely("upper_lip", mouth(14), 3.1)
    yield "lower_lip", "Lower lip", "Mouth", "Thin", "Full", likely("lower_lip", mouth(14), 3.1)
    yield "mouth_forward", "Forward", "Mouth", "Back", "Forward", likely("mouth_forward", mouth(22), 2.5)
    yield "mouth_corners", "Corners", "Mouth", "Down", "Up", likely("mouth_corners", mouth(18), 4)

    ears = near(group("ears"), 14)
    yield "ear_size", "Size", "Ears", "Small", "Large", likely("ear_size", ears, 3)
    yield "ear_out", "Stick out", "Ears", "Flat", "Out", likely("ear_out", ears, 5)


# ---- the base heads
# Bald heads have to say what they are: these sliders go on every female and every male one.
KIT = {
    "female": dict(jaw_width=-.3, jaw_angle=-.3, chin_width=-.25, cheekbones=.25, neck_width=-.6, forehead_slope=.3, brow_height=.35, brow_ridge=-.6,
                   eye_size=.7, eye_tilt=.3, eye_lid=-.25, nose_width=-.4, nose_forward=-.2, nose_tip=.2, upper_lip=.9, lower_lip=.7, mouth_corners=.45),
    "male": dict(jaw_width=.2, jaw_angle=.4, chin_width=.25, chin_forward=.15, neck_width=.35, forehead_slope=-.2, brow_height=-.1, brow_ridge=.4,
                 eye_size=-.05, mouth_corners=.3),
}
# How strong the traits of each of the sampler's four kinds are (1 is what sets their average apart), a person in
# PEOPLE whose own features come on top, how much of those, and more sliders.
HEADS = {
    "f1": ((1.3, 0, 1.3, 0), 1106, .8, {}),
    "f2": ((0, 2.6, 0, 0), 608, .9, {}),
    "f3": ((0, 0, 0, 2.6), 1610, .9, dict(upper_lip=-.4, lower_lip=-.2)),
    "f4": ((2.8, 0, 0, 0), 108, .9, dict(bridge_height=.3)),
    "f5": ((0, 0, 2.7, 0), 1104, .9, {}),
    "f6": ((.3, 1.3, 0, 1.3), 1613, .9, dict(cheeks=.3)),
    "m1": ((1.2, 0, 1.4, 0), 3105, .9, {}),
    "m2": ((0, 2.6, 0, 0), 2602, .9, {}),
    "m3": ((0, 0, 0, 2.6), 3607, .9, {}),
    "m4": ((2.8, 0, 0, 0), 2102, .9, {}),
    "m5": ((0, 0, 2.8, 0), 3106, .9, dict(brow_ridge=-.6, brow_height=.5)),
    "m6": ((0, 1.3, 0, 1.5), 2105, .9, {}),
}


def bases(slider):
    """id, label, sex, offsets. `slider` holds the offsets of each slider at 1."""
    yield "clay", "Clay", "any", np.zeros_like(REST)
    apart = KINDS[4:].mean((0, 1)) - KINDS[:4].mean((0, 1))  # the average male less the average female
    own = np.interp(np.arange(DIM), [0, 30, 90, DIM], [1.3, 1.2, .7, .3])  # more of the build, less of the finest detail, which is mostly noise
    bags = near(box((14, 48), (285, 295), (85, 130)), 8) * (1 - near(group("eye_sockets"), 4)) * _mask(SKIN)
    for id, (traits, person, much, more) in HEADS.items():
        sex, n = ("male", 4) if id[0] == "m" else ("female", 0)
        kinds, one = KINDS[n:n + 4].mean(1), PEOPLE[person] - KINDS[person // 500].mean(0)
        x = kinds.mean(0) + (.6 if n else -.9) * apart + traits @ (kinds - kinds.mean(0)) + much * own * one
        d = np.tensordot(x, BASIS, 1) + sum(w * slider[k] for add in (KIT[sex], more) for k, w in add.items())
        if sex == "female":  # smoother under the eyes
            p = smooth = REST + d
            for _ in range(25):
                smooth = LINK @ smooth
            d += bags[:, None] * (smooth - p)
        yield id, f"{sex.capitalize()} {id[1:]}", sex, d


def moves(d):
    """What else a shape moves: the joints, and how far the lids have to go."""
    joints = head.joint_regressor @ d
    joints[2:4] = moved(d[BALLS[0]], _ball)[1] * [[1, 1, 1], FLIP]
    return {"joints": (np.round(joints, 7) + 0.0).ravel().tolist(), "lids": (np.round(lids(d), 4) + 0.0).tolist()}


def bake(folder):
    blob, catalog, slider = bytearray(), {"vertices": len(ORDER), "scale": SCALE, "bases": [], "sliders": []}, {}

    def add(values, kind):
        at, packed = len(blob), values.astype(kind)
        assert np.array_equal(packed, values), "out of the range of 16 bits"
        blob.extend(packed.tobytes())
        return at

    for id, label, group, low, high, d in sliders():
        slider[id] = d = settle(d)
        q = np.round(d[ORDER] / SCALE)
        used = np.flatnonzero(np.abs(q).max(1) > 5)
        at = add(used, "<u2")
        add(q[used], "<i2")
        catalog["sliders"].append({"id": id, "label": label, "group": group, "low": low, "high": high, "at": at, "count": len(used), **moves(d)})
    for id, label, sex, d in bases(slider):
        d = settle(d, base=True) if d.any() else d
        catalog["bases"].append({"id": id, "label": label, "sex": sex, "at": add(np.round(d[ORDER] / SCALE), "<i2"), **moves(d)})
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "faces.bin").write_bytes(blob)
    (folder / "faces.json").write_text(json.dumps(catalog, separators=(",", ":")))
    print(f"{len(catalog['bases'])} heads, {len(catalog['sliders'])} sliders, {len(blob) / 1e6:.2f} MB")


# ---- the check
def read(folder):
    """What web/src/shape.ts gets out of the files: entry and offsets of every head, and of every slider."""
    catalog, data = json.loads((folder / "faces.json").read_text()), (folder / "faces.bin").read_bytes()
    assert catalog["vertices"] == len(REST) and len(data) <= 3e6, len(data)
    out = []
    for s in catalog["bases"] + catalog["sliders"]:
        d, n = np.zeros_like(REST), s.get("count", len(REST))
        which = np.frombuffer(data, "<u2", n, s["at"]) if "count" in s else np.arange(n)
        d[ORDER[which]] = np.frombuffer(data, "<i2", 3 * n, s["at"] + 2 * n * ("count" in s)).reshape(-1, 3) * catalog["scale"]
        out.append((s, d))
    return out[:len(catalog["bases"])], out[len(catalog["bases"]):]


def outermost(vertices, k):
    """Those of the vertices that nothing of the others covers, seen along axis k."""
    side = np.delete(REST[vertices], k, 1) * 1e3
    return vertices[[REST[vertices[i], k].max() < z + 0.002 for i, z in zip(cKDTree(side).query_ball_point(side, 1.5), REST[vertices, k])]]


TEETH, GUMS = outermost(INSIDE, 2), outermost(INSIDE[REST[INSIDE, 0] > 0], 0)
MOUTH = np.intersect1d(SKIN, group("upper_lip_region", "lower_lip_region"))
CHEEK = box((30, 99), (190, 262), (40, 120))
CHEEK = CHEEK[REST[CHEEK, 0] > 0]
_over = FRONT_LID & (HOLD > 0)
SHELL = np.concatenate([head.quads[:, [0, 1, 2]], head.quads[:, [0, 2, 3]]])
SHELL = SHELL[_over[SHELL].all(1)]  # triangles


def through(p, skin, inner, k):
    """How far teeth or gums stand out of the skin along axis k, in mm, where it is worst. Under 0 they are behind it."""
    far, i = cKDTree(np.delete(p[inner], k, 1)).query(np.delete(p[skin], k, 1))
    return (p[inner[i], k] - p[skin, k])[far < 0.001].max() * 1e3


# What must hold for every shape: how it is, in mm, and the most that is allowed.
LIMITS = {
    "not symmetric": 0.005, "eyeball not round": 0.03, "eyeball off its joint": 0.01, "shut lids apart": 0.3, "eyeball through the shut lid": 0,
    "edge of the lids off the eyeball": 1.2, "edge of the lids in the eyeball": 0.1, "lips apart": 0.2, "lips overlap": 1,
    "teeth through the lips": -0.5, "teeth, with the jaw open": -0.5, "gums through the cheek": -1, "gums, with the jaw open": -1,
}


def look(d, lids, joints):
    """How one shape is, in the order of LIMITS."""
    eyes = []
    for side, (p, turn, flip, name) in enumerate(((REST, np.asarray, 1, "eyes_closed_l"), (mirrored(REST), mirrored, FLIP, "eyes_closed_r"))):
        centre = head.template_joint_positions[2 + side] * flip
        q, was = p + turn(d), p[BALLS[0]] - centre
        size, shift = moved(q[BALLS[0]] - p[BALLS[0]], was)
        c, shut = centre + shift, q + (1 + lids[side]) * turn(MORPH[name])
        skin = np.concatenate([shut[SHELL[:, 0]], shut[SHELL].mean(1), *((shut[SHELL[:, i]] + shut[SHELL[:, i - 1]]) / 2 for i in range(3))]) - c
        far = np.linalg.norm(skin, axis=1)
        off = np.linalg.norm(q[_rim] - c, axis=1) - (1 + size) * np.linalg.norm(p[_rim] - centre, axis=1)
        eyes.append([np.linalg.norm(q[BALLS[0]] - c - (1 + size) * was, axis=1).max() * 1e3, np.linalg.norm(joints[2 + side] * flip - shift) * 1e3, open_eye(shut).max(),
                     np.nanmax((1 + size) * _radius(skin[:, :2] / far[:, None]) - far) * 1e3, off.max() * 1e3, -off.min() * 1e3])
    p = REST + d
    jaw = p + 0.7 * MORPH["jaw_drop"]
    return [np.abs(d - symmetric(d)).max() * 1e3, *np.max(eyes, 0), gap(p, LIP_EDGES, 0.0015).max(), (p[LOWER, 1] - p[UPPER, 1]).max() * 1e3,
            *(through(q, skin, inner, k) for skin, inner, k in ((MOUTH, TEETH, 2), (CHEEK, GUMS, 0)) for q in (p, jaw))]


def check(folder):
    """Fails when a head, alone, with any slider at an end or in one of 25 random mixtures, breaks a rule. With several
    sliders at their very ends, an eyeball or the teeth can still touch the skin."""
    bases, sliders = read(folder)
    clay, same = bases[0]
    assert clay["id"] == "clay" and not (np.any(same) or any(clay["joints"]) or any(clay["lids"])), "clay is the head as it was"
    names, offsets, one = [s["id"] for s, _ in sliders], np.stack([d for _, d in sliders]), np.eye(len(sliders))
    lids, joints = np.array([s["lids"] for s, _ in sliders]), np.array([s["joints"] for s, _ in sliders])
    tries = [("", 0 * one[0])] + [(f" {k}{w:+d}", w * one[i]) for i, k in enumerate(names) for w in (-1, 1)]
    seen, rng = [], np.random.default_rng(7)
    for s, d in bases:
        for what, w in tries + [(" all sliders anywhere", w) for w in rng.uniform(-1, 1, (25, len(names)))]:
            seen.append((s["id"] + what, look(d + np.tensordot(w, offsets, 1), s["lids"] + w @ lids, (s["joints"] + w @ joints).reshape(-1, 3))))
    worst = np.array([r for _, r in seen])
    print(f"\n{len(seen)} shapes: the worst of each rule, in mm, and what is allowed")
    for (rule, limit), i, v in zip(LIMITS.items(), worst.argmax(0), worst.max(0)):
        print(f"  {rule:33s} {v:6.2f}  <{limit:6.2f}   {seen[i][0]}")
    bad = [rule for (rule, limit), v in zip(LIMITS.items(), worst.max(0)) if not v <= limit]  # also what is not a number
    print("\nslider at 1: its own measure, and the others it changes most, in 2.5 standard deviations of real heads")
    for s, d in sliders:
        name, sign = {"eye_size": ("eye_width", 1), "eye_lid": ("eye_open", -1)}.get(s["id"], (s["id"], 1))
        does = {k: (d * r).sum() / (2.5 * SPREAD[k]) for k, r in PLAIN.items()}
        own, other = sign * does.pop(name), sorted(((v, k) for k, v in does.items() if k not in ALONG.get(s["id"], ())), key=lambda t: -abs(t[0]))
        print(f"  {s['id']:16s} {own:4.1f} {own * 2.5 * SPREAD[name] * 1e3:5.1f} mm   " + "  ".join(f"{k} {v:+.2f}" for v, k in other[:3]))
        if own < 0.7 or abs(other[0][0]) > 0.35:
            bad.append(s["id"])
    assert not bad, bad


def thumbs(port, folder):
    """A picture of every head from web/look.html. Needs the page's dev server, and Chrome."""
    from io import BytesIO

    from PIL import Image
    from playwright.sync_api import sync_playwright
    with sync_playwright() as p:
        page = p.chromium.launch(channel="chrome", args=["--use-angle=metal", "--enable-gpu"]).new_page(viewport={"width": 640, "height": 640})
        page.goto(f"http://localhost:{port}/look.html")
        page.wait_for_function("window.look", timeout=60000)
        for s in json.loads((folder / "faces.json").read_text())["bases"]:
            data = page.evaluate("async id => { await look.set({ base: id }); return look.shot(16, 3, 0.56, 0.28); }", s["id"])
            image = Image.open(BytesIO(base64.b64decode(data.split(",")[1]))).resize((160, 160), Image.LANCZOS)
            (folder / "faces").mkdir(exist_ok=True)
            image.save(folder / "faces" / f"{s['id']}.webp", quality=85)


if __name__ == "__main__":
    if sys.argv[1:2] == ["--thumbs"]:
        thumbs(int(sys.argv[2]), Path("web/public"))
    else:
        folder = Path(sys.argv[1] if len(sys.argv) > 1 else "web/public")
        bake(folder)
        check(folder)
