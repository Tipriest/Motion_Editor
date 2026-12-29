import { BufferGeometry, Float32BufferAttribute, Matrix4, Uint16BufferAttribute, Vector3 } from 'three';
import type { Rig } from './BvhAvatar';
import { decodeNumpyStringVector, parseNpzFile } from './NumpyIO';

function basis(hips: any, head: any, left: any, right: any) {
  const across = left.clone().sub(right).normalize();
  const forward = new Vector3().crossVectors(across, head.clone().sub(hips)).normalize();
  if (!forward.lengthSq()) throw new Error('Degenerate avatar basis.');
  return new Matrix4().makeBasis(across, new Vector3().crossVectors(forward, across), forward);
}

// xGMR's prepared Noitom cache stores Z-up bind pivots and dense FBX weights.
// Fit once in unscaled BVH coordinates; Three handles the animated transforms.
export async function fitNoitom(file: File, rig: Rig) {
  const archive = await parseNpzFile(file);
  const [names, bind, parents, vertices, weights, faces, colors, materials] = await Promise.all(
    ['names', 'bind', 'parents', 'vertices', 'weights', 'faces', 'colors', 'face_material']
      .map(key => archive.readNpy(`${key}.npy`)),
  );
  const n = names.shape[0], count = vertices.shape[0], triangles = faces.shape[0];
  const check = (array: typeof bind, ...dims: number[]) => {
    if (array.fortranOrder || array.shape.join() !== dims.join()) throw new Error('Invalid avatar layout.');
    const values = array.toNumberArray();
    if (!values.every(Number.isFinite)) throw new Error('Invalid avatar values.');
    return values;
  };
  const keys = decodeNumpyStringVector(names.dataView, names.descr, names.shape, n)
    .map(name => name.toLowerCase().replace(/_/g, ''));
  const pivots = check(bind, n, 3), parent = check(parents, n);
  const xyz = check(vertices, count, 3), dense = check(weights, count, n);
  const indices = check(faces, triangles, 3), palette = check(colors, colors.shape[0], 4);
  const ids = check(materials, triangles);
  const valid = (i: number, max: number) => Number.isInteger(i) && i >= 0 && i < max;
  if (!count || !triangles || !indices.every(i => valid(i, count)) || !ids.every(i => valid(i, colors.shape[0]))) {
    throw new Error('Invalid avatar indices.');
  }
  const rest = keys.map((_, j) => new Vector3().fromArray(pivots, 3 * j));
  const landmarks = ['hips', 'head', 'leftarm', 'rightarm'];
  const [hips, head, left, right] = landmarks.map(name => rest[keys.indexOf(name)]);
  const [a, b, c, d] = landmarks.map(name => rig.points.get(name));
  const rotation = basis(a, b, c, d).multiply(basis(hips, head, left, right).transpose());
  const scale = a.distanceTo(b) / hips.distanceTo(head);
  // Duplicate SM helpers have misleading names. Follow the actual parent,
  // also collapsing fingers and other bones absent from the target skeleton.
  const drivers = keys.map((_, i) => {
    let j = i;
    for (let steps = 0; steps < n && valid(j, n); steps++, j = parent[j]) {
      if (keys.indexOf(keys[j]) === j && rig.indices.has(keys[j])) return j;
    }
    throw new Error('Unmapped avatar joint.');
  });
  const mapping = drivers.map(j => {
    const name = keys[j], target = rig.points.get(name);
    const child = keys.findIndex((k, i) => parent[i] === j && drivers[i] === i && k !== name);
    const axis = new Vector3();
    let stretch = 0;
    if (child >= 0) {
      axis.subVectors(rest[child], rest[j]).applyMatrix4(rotation);
      const length = axis.length();
      const targetLength = rig.points.get(keys[child]).distanceTo(target);
      if (length > 1e-7 && targetLength > 0) stretch = targetLength / length - scale;
      axis.normalize();
    }
    return { index: rig.indices.get(name)!, pivot: rest[j], target, axis, stretch };
  });
  const positions = new Float32Array(count * 3), rgb = new Float32Array(count * 3);
  const joints = new Uint16Array(count * 4), influences = new Float32Array(count * 4);
  const delta = new Vector3(), point = new Vector3();
  for (let i = 0; i < count; i++) {
    point.set(0, 0, 0);
    const merged = new Map<number, number>();
    let total = 0;
    for (let j = 0; j < n; j++) {
      const w = dense[i * n + j];
      if (w <= 0) continue;
      const { index, pivot, target, axis, stretch } = mapping[j];
      delta.fromArray(xyz, 3 * i).sub(pivot).applyMatrix4(rotation);
      const along = delta.dot(axis);
      delta.multiplyScalar(scale).addScaledVector(axis, along * stretch);
      point.addScaledVector(delta.add(target), w);
      total += w;
      merged.set(index, (merged.get(index) ?? 0) + w);
    }
    if (!total) throw new Error('Unweighted avatar vertex.');
    point.divideScalar(total).toArray(positions, 3 * i);
    const top = [...merged].sort((a, b) => b[1] - a[1]).slice(0, 4);
    const sum = top.reduce((value, pair) => value + pair[1], 0);
    top.forEach(([index, w], k) => {
      joints[4 * i + k] = index;
      influences[4 * i + k] = w / sum;
    });
  }
  indices.forEach((vertex, i) => {
    const offset = 4 * ids[Math.floor(i / 3)];
    rgb.set(palette.subarray(offset, offset + 3), vertex * 3);
  });
  const geometry = new BufferGeometry();
  geometry.setIndex(Array.from(indices));
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new Float32BufferAttribute(rgb, 3));
  geometry.setAttribute('skinIndex', new Uint16BufferAttribute(joints, 4));
  geometry.setAttribute('skinWeight', new Float32BufferAttribute(influences, 4));
  return geometry;
}
