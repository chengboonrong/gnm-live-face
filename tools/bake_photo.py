"""Bake what the photo solver knows, for web/src/photo/: how people differ (person.json and web/public/person.bin), which
vertices the landmark model finds (points.json), and how it errs (shift.json).

    python tools/bake_photo.py
    uv run --with playwright python tools/bake_photo.py --shift 5173   # after it; the dev server in web/ has to listen on that port

People: the 4000 that tools/bake_faces.py draws from GNM's statistics, as their average and the directions in which they
differ most, each as long as one standard deviation. Offsets are as those of a base head in faces.bin.

Shift: the model does not put a point exactly on its vertex, and errs in the same way with everybody. Here it looks at clay
heads of made-up people, of which everything is known.
"""
import json
import sys
from pathlib import Path
from urllib.request import urlopen

import numpy as np
from bake_faces import BASIS, LIMITS, MORPH, ORDER, PEOPLE, REST, SCALE, SKIN, group, head, look, moves, settle

MODES = 25  # with 40, heads solved from pictures come only 0.02 mm nearer to the true ones
SHARE = 0.6  # of the shift: real pictures want less of it than clay ones
WEB = Path(__file__).resolve().parent.parent / "web"
# What Google says about the model that web/src/photo/worker.ts loads.
ABOUT = "https://huggingface.co/google/glr-v4/resolve/e7139c988ea7c1c6f0fc481fc0a5d7198f0f217a/v4_0/tflite/glr_head_small/metadata.json"


def people():
    # How much a place counts: the face most, then the rest of the skin that turns with the head.
    weight = np.full(len(ORDER), .05)
    weight[SKIN[head.skinning_weights[1, SKIN] > .99]] = .3
    weight[group("hockey_mask")] = 1
    rows = (BASIS * np.sqrt(weight)[:, None]).reshape(len(BASIS), -1)
    spread = np.linalg.cholesky(np.cov(PEOPLE.T) + 1e-9 * np.eye(len(BASIS)))
    size, way = np.linalg.eigh(spread.T @ (rows @ rows.T) @ spread)
    ways = (way[:, ::-1].T @ spread.T)[:MODES]
    parts = [settle(np.tensordot(PEOPLE.mean(0), BASIS, 1), base=True), *(settle(np.tensordot(w, BASIS, 1)) for w in ways)]
    packed, extra = np.round(np.stack(parts)[:, ORDER] / SCALE), [moves(d) for d in parts]
    assert np.abs(packed).max() < 2 ** 15, "out of the range of 16 bits"
    (WEB / "public/person.bin").write_bytes(packed.astype("<i2").tobytes())
    (WEB / "src/photo/person.json").write_text(json.dumps(extra, separators=(",", ":")))
    print(f"{MODES} directions hold {size[::-1][:MODES].sum() / size.sum():.1%} of the differences, {packed.size * 2 / 1e6:.1f} MB")

    # What must hold for every shape, on 60 people who are as unusual as real ones.
    some = np.c_[np.ones(60), np.random.default_rng(3).standard_normal((60, MODES))]
    lids, joints = (some @ [e[k] for e in extra] for k in ("lids", "joints"))
    worst = np.max([look(np.tensordot(w, parts, 1), a, b.reshape(-1, 3)) for w, a, b in zip(some, lids, joints)], 0)
    for (rule, limit), v in zip(LIMITS.items(), worst):
        print(f"  {rule:33s} {v:6.2f}  <{limit:6.2f}")
    assert all(v <= limit for limit, v in zip(LIMITS.values(), worst))


def points():
    with urlopen(ABOUT) as about:
        marks = json.load(about)["signatures"][0]["tasks"][0]["landmarks"]["landmark_indices"]
    # Their numbers in the order of the .glb.
    (WEB / "src/photo/points.json").write_text(json.dumps({"rows": np.argsort(ORDER)[marks].tolist()}, separators=(",", ":")))


WIDTH, HEIGHT = 384, 480
DRAW = """async ({ person, views, grey, width, height, catalog }) => {
  const { face, shaper, stage: { camera, renderer, scene } } = window.look, still = Object.fromEntries(face.names.map(name => [name, 0]));
  await shaper.set('person', {}, person);
  renderer.setPixelRatio(1);
  renderer.setSize(width, height, false);
  camera.aspect = width / height;
  const photos = [];
  for (const { rotation: r, translation: t, focal, expression } of views) {
    camera.fov = 2 * Math.atan(height / 2 / focal) * 180 / Math.PI;
    camera.updateProjectionMatrix();
    // The solver's camera looks along +z with y down, the one of three.js along -z with y up.
    camera.matrix.set(r[0], r[1], r[2], t[0], -r[3], -r[4], -r[5], -t[1], -r[6], -r[7], -r[8], -t[2], 0, 0, 0, 1)
      .invert().decompose(camera.position, camera.quaternion, camera.scale);
    face.setWeights({ ...still, ...expression });
    renderer.render(scene, camera);
    const canvas = new OffscreenCanvas(width, height), pen = canvas.getContext('2d');
    pen.fillStyle = grey;
    pen.fillRect(0, 0, width, height);
    pen.drawImage(renderer.domElement, 0, 0);
    photos.push(await canvas.convertToBlob());
  }
  window.workers ??= views.map(() => new Worker('/src/photo/worker.ts?worker_file&type=module', { type: 'module' }));
  return Promise.all(photos.map((photo, i) => new Promise((resolve, reject) => {
    window.workers[i].onmessage = ({ data: { failed, shots } }) => {
      if (failed) reject(new Error('The worker could not look at a picture'));
      if (shots) resolve(shots[0].points && [[...shots[0].points], [...shots[0].sigma]]);
    };
    window.workers[i].postMessage({ photos: [photo], ...catalog });
  })));
}"""


def camera(rng):
    """Any view of a head as in a selfie, as fit.ts writes it, with or without a smile and raised brows."""
    a, b = np.radians([rng.uniform(-45, 45) if rng.random() < .6 else rng.uniform(-10, 10), rng.uniform(-14, 14)])
    turn = np.diag([1, -1, -1]) @ [[1, 0, 0], [0, np.cos(b), -np.sin(b)], [0, np.sin(b), np.cos(b)]] @ [[np.cos(a), 0, np.sin(a)], [0, 1, 0], [-np.sin(a), 0, np.cos(a)]]
    focal, doing = rng.uniform(450, 900), {}
    if rng.random() < .6:
        smile = rng.uniform(.2, .9)
        doing = {"lip_corner_puller_l": smile, "lip_corner_puller_r": smile, "cheek_raiser_l": smile / 2, "cheek_raiser_r": smile / 2, "jaw_drop": rng.uniform(0, .3)}
    if rng.random() < .3:
        doing["inner_brow_raiser_l"] = doing["inner_brow_raiser_r"] = rng.uniform(.2, .7)
    middle = [*rng.uniform(-.03, .03, 2), .34 * focal / rng.uniform(300, 400)]
    return {"rotation": turn.ravel().tolist(), "translation": (middle - turn @ [0, .27, .02]).tolist(), "focal": focal, "expression": doing}


def seen(p, view):
    """Where that camera has points of the head, and how each of them moves in the picture when it moves in space."""
    turn = np.reshape(view["rotation"], (3, 3))
    q = p @ turn.T + view["translation"]
    at, far = q[:, :2] / q[:, 2:], q[:, 2, None, None]
    return view["focal"] * at + [WIDTH / 2, HEIGHT / 2], view["focal"] * (turn[:2] - at[..., None] * turn[2]) / far


def shift(port):
    from playwright.sync_api import sync_playwright
    parts = np.fromfile(WEB / "public/person.bin", "<i2").reshape(MODES + 1, -1, 3) * SCALE
    rows = np.array(json.loads((WEB / "src/photo/points.json").read_text())["rows"])
    skin = np.flatnonzero(rows < len(group(head.mesh_component_names[0])))
    rows, rng, cases, blind = rows[skin], np.random.default_rng(1), [], 0
    with sync_playwright() as p:
        page = p.chromium.launch(channel="chrome", args=["--use-angle=metal", "--enable-gpu"]).new_page()
        page.goto(f"http://localhost:{port}/look.html")
        page.wait_for_function("window.look", timeout=60000)
        size = {"width": WIDTH, "height": HEIGHT, "catalog": {"vertices": parts.shape[1], "scale": SCALE}}
        for _ in range(80):
            person, views = rng.standard_normal(MODES), [camera(rng) for _ in range(4)]
            still = REST[ORDER[rows]] + np.tensordot([1, *person], parts[:, rows], 1)
            for view, found in zip(views, page.evaluate(DRAW, {"person": person.tolist(), "views": views, "grey": "#" + 3 * f"{rng.integers(60, 225):02x}", **size})):
                if found:  # the model counts from the middle of the first pixel, the camera from its corner
                    cases.append((view, still + sum(w * MORPH[k][ORDER[rows]] for k, w in view["expression"].items()), np.reshape(found[0], (-1, 2))[skin] + .5, np.array(found[1])[skin]))
                else:
                    blind += 1
    by, off = np.zeros((len(rows), 3)), lambda by: np.mean([np.linalg.norm(found - seen(true + by, view)[0], axis=1).mean() for view, true, found, _ in cases])
    for _ in range(3):  # least squares for each point; what is far off counts little
        left, right = np.tile(np.eye(3) / .002 ** 2, (len(rows), 1, 1)), np.zeros_like(by)
        for view, true, found, sigma in cases:
            at, move = seen(true + by, view)
            miss, move = (found - at) / sigma[:, None], move / sigma[:, None, None]
            trust = (1 + (miss ** 2).sum(1) / 9) ** -2
            left += np.einsum("n,nij,nik->njk", trust, move, move)
            right += np.einsum("n,nij,ni->nj", trust, move, miss + np.einsum("nij,nj->ni", move, by))
        by = np.linalg.solve(left, right[..., None])[..., 0]
    print(f"{len(cases)} pictures, and {blind} without a face; points {off(0 * by):.2f} px off, {off(by):.2f} with the shift, which is {1e3 * np.median(np.linalg.norm(by, axis=1)):.1f} mm")
    every = np.zeros((729, 3))
    every[skin] = SHARE * by
    (WEB / "src/photo/shift.json").write_text(json.dumps(np.round(every / SCALE).astype(int).ravel().tolist(), separators=(",", ":")))


if __name__ == "__main__":
    if sys.argv[1:2] == ["--shift"]:
        shift(int(sys.argv[2]))
    else:
        people()
        points()
