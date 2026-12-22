"""Bake GNM Head v4 (OpenXR variant) into a browser-ready skinned .glb.

Output: one mesh "gnm_head" with one primitive per component (skin, eyes,
teeth, tongue), 68 morph targets named after GNM's expression_names (stored in
mesh.extras.targetNames, which three.js reads into morphTargetDictionary), and
a 4-joint skin: neck -> head -> left_eye / right_eye. Units are meters, Y up,
face looking down +Z (GNM's own frame already matches glTF).

Run:  source .envrc && python tools/bake_glb.py [out.glb]
"""

import sys

import numpy as np
import pygltflib as gl
from gnm.shape import gnm_numpy

POS_EPS = 1e-6  # meters; deltas below this are treated as zero
NRM_EPS = 1e-4
# ponytail: GNM's pose correctives (neck/head rotation -> vertex fixes) are
# not baked; glTF has no slot for them. Fine for small head motion; bake a few
# corrective morphs if large neck turns look pinched.


def vertex_normals(v, tris):
  n = np.zeros_like(v)
  fn = np.cross(v[tris[:, 1]] - v[tris[:, 0]], v[tris[:, 2]] - v[tris[:, 0]])
  for i in range(3):
    np.add.at(n, tris[:, i], fn)
  n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)
  return n.astype(np.float32)


class Builder:
  """Packs numpy arrays into one glb buffer."""

  def __init__(self):
    self.blob = bytearray()
    self.g = gl.GLTF2(asset=gl.Asset(generator="gnm-live-face bake_glb.py"))
    self.g.buffers.append(gl.Buffer())

  def view(self, arr, target=None):
    while len(self.blob) % 4:
      self.blob.append(0)
    data = np.ascontiguousarray(arr).tobytes()
    self.g.bufferViews.append(
        gl.BufferView(buffer=0, byteOffset=len(self.blob), byteLength=len(data), target=target))
    self.blob.extend(data)
    return len(self.g.bufferViews) - 1

  def accessor(self, arr, kind, target=gl.ARRAY_BUFFER, minmax=False):
    comp = {np.float32: gl.FLOAT, np.uint16: gl.UNSIGNED_SHORT,
            np.uint8: gl.UNSIGNED_BYTE, np.uint32: gl.UNSIGNED_INT}[arr.dtype.type]
    count = arr.shape[0] if kind != gl.SCALAR else arr.size
    a = gl.Accessor(bufferView=self.view(arr, target), componentType=comp, count=count, type=kind)
    if minmax:
      a.min, a.max = arr.min(0).tolist(), arr.max(0).tolist()
    self.g.accessors.append(a)
    return len(self.g.accessors) - 1

  def sparse_vec3(self, delta, mask, count, minmax):
    """Morph-target accessor: zeros except rows where mask is True."""
    idx = np.nonzero(mask)[0].astype(np.uint32 if count > 65535 else np.uint16)
    a = gl.Accessor(componentType=gl.FLOAT, count=count, type=gl.VEC3, byteOffset=None)
    if len(idx):
      vals = delta[idx].astype(np.float32)
      a.sparse = gl.Sparse(
          count=len(idx),
          indices=gl.AccessorSparseIndices(bufferView=self.view(idx),
                             componentType=gl.UNSIGNED_SHORT if idx.dtype == np.uint16 else gl.UNSIGNED_INT),
          values=gl.AccessorSparseValues(bufferView=self.view(vals)))
    if minmax:  # required for POSITION; must match the decoded values exactly
      full = np.where(mask[:, None], delta, 0).astype(np.float32)
      a.min, a.max = full.min(0).tolist(), full.max(0).tolist()
    self.g.accessors.append(a)
    return len(self.g.accessors) - 1


def bake(out_path):
  m = gnm_numpy.GNM.from_remote(version=gnm_numpy.GNMMajorVersion.V4,
                                variant=gnm_numpy.GNMVariant.OPENXR_HEAD)
  names = list(m.expression_names)
  v0 = m.template_vertex_positions.astype(np.float32)
  basis = m.expression_basis.astype(np.float32)  # (68, V, 3) per unit weight
  tris_all = m.triangles
  n0 = vertex_normals(v0, tris_all)
  # Normal deltas at weight 1 (linear approximation, good enough for blending).
  dn = np.stack([vertex_normals(v0 + basis[k], tris_all) - n0 for k in range(len(names))])

  joints = m.template_joint_positions.astype(np.float32)
  parents = np.asarray(m.joint_parent_indices)
  weights = m.skinning_weights.T.astype(np.float32)  # (V, 4)

  b = Builder()
  g = b.g

  # Skeleton: world-aligned joints, so local translation = offset from parent.
  for j, jn in enumerate(m.joint_names):
    t = joints[j] - (joints[parents[j]] if parents[j] >= 0 else 0)
    g.nodes.append(gl.Node(name=jn, translation=t.tolist()))
  for j in range(len(joints)):
    g.nodes[j].children = [int(c) for c in np.nonzero(parents == j)[0]] or None
  ibm = np.tile(np.eye(4, dtype=np.float32), (len(joints), 1, 1))
  ibm[:, 3, :3] = -joints  # column-major translate(-joint)
  g.skins.append(gl.Skin(joints=list(range(len(joints))), skeleton=0,
                         inverseBindMatrices=b.accessor(ibm.reshape(-1, 16), gl.MAT4, target=None)))

  prims = []
  for comp in m.mesh_component_names:
    idx = m.vertex_group_indices(comp)
    remap = np.full(len(v0), -1, np.int64)
    remap[idx] = np.arange(len(idx))
    tris = remap[m.triangles_group(comp)]
    assert (tris >= 0).all(), comp
    j4 = np.tile(np.arange(4, dtype=np.uint8), (len(idx), 1))
    j4[weights[idx] == 0] = 0  # glTF: zero-weight slots must point at joint 0
    attrs = gl.Attributes(
        POSITION=b.accessor(v0[idx], gl.VEC3, minmax=True),
        NORMAL=b.accessor(n0[idx], gl.VEC3),
        # ponytail: per-vertex UVs smear across ~600 seam vertices; split verts by
        # triangle_uvs_udim if textures are ever added (stylized look needs none).
        TEXCOORD_0=b.accessor(m.vertex_uvs[idx].astype(np.float32), gl.VEC2),
        JOINTS_0=b.accessor(j4, gl.VEC4),
        WEIGHTS_0=b.accessor(weights[idx], gl.VEC4))
    targets = []
    for k in range(len(names)):
      d, n = basis[k, idx], dn[k, idx]
      pm = np.linalg.norm(d, axis=1) > POS_EPS
      nm = pm | (np.linalg.norm(n, axis=1) > NRM_EPS)
      targets.append({"POSITION": b.sparse_vec3(d, pm, len(idx), True),
                      "NORMAL": b.sparse_vec3(n, nm, len(idx), False)})
    g.materials.append(gl.Material(name=comp))
    prims.append(gl.Primitive(
        attributes=attrs, targets=targets, material=len(g.materials) - 1,
        indices=b.accessor(tris.astype(np.uint32 if len(idx) > 65535 else np.uint16).ravel(),
                           gl.SCALAR, target=gl.ELEMENT_ARRAY_BUFFER)))

  g.meshes.append(gl.Mesh(name="gnm_head", primitives=prims, weights=[0.0] * len(names),
                          extras={"targetNames": names}))
  g.nodes.append(gl.Node(name="gnm_head", mesh=0, skin=0))
  g.scenes.append(gl.Scene(nodes=[0, len(g.nodes) - 1]))
  g.scene = 0
  g.buffers[0].byteLength = len(b.blob)
  g.set_binary_blob(bytes(b.blob))
  g.save_binary(out_path)
  return m, names


def check(path, m, names):
  """Smallest check that fails if the bake is wrong: reload and compare."""
  g = gl.GLTF2.load_binary(path)
  blob = g.binary_blob()

  def read(i, n=None):
    a = g.accessors[i]
    dt = {gl.FLOAT: np.float32, gl.UNSIGNED_SHORT: np.uint16, gl.UNSIGNED_INT: np.uint32,
          gl.UNSIGNED_BYTE: np.uint8}[a.componentType]
    w = {gl.SCALAR: 1, gl.VEC2: 2, gl.VEC3: 3, gl.VEC4: 4, gl.MAT4: 16}[a.type]
    out = np.zeros((a.count, w), dt)
    if a.bufferView is not None:
      bv = g.bufferViews[a.bufferView]
      out[:] = np.frombuffer(blob, dt, a.count * w, bv.byteOffset).reshape(-1, w)
    if a.sparse:
      s = a.sparse
      ib, vb = g.bufferViews[s.indices.bufferView], g.bufferViews[s.values.bufferView]
      it = np.uint16 if s.indices.componentType == gl.UNSIGNED_SHORT else np.uint32
      ii = np.frombuffer(blob, it, s.count, ib.byteOffset)
      out[ii] = np.frombuffer(blob, dt, s.count * w, vb.byteOffset).reshape(-1, w)
    return out

  mesh = g.meshes[0]
  assert mesh.extras["targetNames"] == names and len(names) == 68
  assert [g.materials[p.material].name for p in mesh.primitives] == list(m.mesh_component_names)

  # Skeleton: hierarchy, world joint positions, inverse bind matrices.
  skin_def = g.skins[0]
  nj = len(skin_def.joints)
  assert [g.nodes[j].name for j in skin_def.joints] == list(m.joint_names)
  parent = np.full(nj, -1)
  for j in skin_def.joints:
    for c in g.nodes[j].children or []:
      parent[skin_def.joints.index(c)] = skin_def.joints.index(j)
  assert (parent == np.asarray(m.joint_parent_indices)).all(), parent
  world = np.zeros((nj, 3))
  for j in range(nj):  # parents precede children in GNM's joint order
    world[j] = np.asarray(g.nodes[skin_def.joints[j]].translation) + (world[parent[j]] if parent[j] >= 0 else 0)
  assert np.allclose(world, m.template_joint_positions, atol=1e-6)
  ibm = read(skin_def.inverseBindMatrices).reshape(-1, 4, 4).transpose(0, 2, 1)  # column-major -> row
  wm = np.tile(np.eye(4), (nj, 1, 1))
  wm[:, :3, 3] = world
  assert np.allclose(wm @ ibm, np.eye(4), atol=1e-6), "inverse bind matrices"

  v0 = m.template_vertex_positions
  n0 = vertex_normals(v0, m.triangles)
  total = 0
  jaw = names.index("jaw_drop")
  for comp, p in zip(m.mesh_component_names, mesh.primitives):
    idx = m.vertex_group_indices(comp)
    remap = np.full(len(v0), -1, np.int64)
    remap[idx] = np.arange(len(idx))
    assert (read(p.indices).reshape(-1, 3) == remap[m.triangles_group(comp)]).all(), comp
    pos = read(p.attributes.POSITION)
    assert np.allclose(pos, v0[idx], atol=1e-6), comp
    base_n = read(p.attributes.NORMAL)
    assert np.allclose(base_n, n0[idx], atol=1e-5), comp
    full = np.zeros((len(idx), nj))
    rows = np.repeat(np.arange(len(idx)), 4)
    np.add.at(full, (rows, read(p.attributes.JOINTS_0).ravel()), read(p.attributes.WEIGHTS_0).ravel())
    assert np.allclose(full, m.skinning_weights.T[idx], atol=1e-6), comp
    for k in range(68):
      d = read(p.targets[k]["POSITION"])
      assert np.abs(d - m.expression_basis[k, idx]).max() <= POS_EPS * 2, (comp, names[k])
      nn = base_n + read(p.targets[k]["NORMAL"])
      nn /= np.maximum(np.linalg.norm(nn, axis=1, keepdims=True), 1e-12)
      exact = vertex_normals(v0 + m.expression_basis[k], m.triangles)[idx]
      assert (np.sum(nn * exact, axis=1) > np.cos(np.radians(1))).all(), (comp, names[k], "normal")
    total += len(idx)
  assert total == m.num_vertices
  skin = mesh.primitives[0]
  assert np.linalg.norm(read(skin.targets[jaw]["POSITION"]), axis=1).max() > 1e-3, "jaw_drop does not move the skin"


if __name__ == "__main__":
  import gzip, os
  out = sys.argv[1] if len(sys.argv) > 1 else "web/public/gnm_head.glb"
  os.makedirs(os.path.dirname(out) or ".", exist_ok=True)
  model, target_names = bake(out)
  check(out, model, target_names)
  raw = open(out, "rb").read()
  print(f"ok {out}: {len(raw)/1e6:.1f} MB, gzip {len(gzip.compress(raw, 6))/1e6:.1f} MB, "
        f"{model.num_vertices} verts, {len(target_names)} morphs")
