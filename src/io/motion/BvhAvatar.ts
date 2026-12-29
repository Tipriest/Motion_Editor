import {
  BufferGeometry, Color, DoubleSide, Float32BufferAttribute, Group, MeshStandardMaterial,
  SkinnedMesh, Uint16BufferAttribute, Vector3,
} from 'three';
import { fitNoitom } from './NoitomAvatar';

export const NOITOM_FILE = 'noitom-stickman-v1.npz';

async function defaultAvatar() {
  if (typeof document === 'undefined') return undefined;
  const url = new URL(`${import.meta.env.BASE_URL}assets/avatars/${NOITOM_FILE}`, document.baseURI);
  const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
  if (!response.ok || response.headers.get('content-type')?.includes('text/html')) return undefined;
  return new File([await response.blob()], NOITOM_FILE);
}

export type BvhRenderMode = 'Skin' | 'Skeleton' | 'Overlay';
export interface BvhAvatar {
  source: 'Built-in' | 'Noitom';
  setMode(mode: BvhRenderMode): void;
}

export interface Rig {
  points: Map<string, any>;
  indices: Map<string, number>;
}

function restRig(bones: any[]): Rig {
  const points = new Map<string, any>();
  const indices = new Map<string, number>();
  const names: string[] = bones.map(b => b.name.split(':').pop().replace(/^Skeleton7_/, '').replace(/_/g, '').toLowerCase());
  const xsens = names.includes('lefthip') && !names.includes('leftupleg');
  const aliases: Record<string, string> = {
    pelvis: 'hips', hip: 'upleg', knee: 'leg', ankle: 'foot', toebase: 'toe',
    elbow: 'forearm', wrist: 'hand', upperarm: 'arm', lowerarm: 'forearm',
    ...(xsens ? { shoulder: 'arm', collar: 'shoulder' } : {}),
  };
  names.forEach((name, index) => {
    const key = name.replace(/^(left|right)?(.+)$/, (_: string, side: string, part: string) =>
      (side ?? '') + (aliases[part] ?? part));
    if (indices.has(key)) return;
    points.set(key, bones[index].getWorldPosition(new Vector3()));
    indices.set(key, index);
  });
  return { points, indices };
}

// Sweep elliptical cross-sections along the rest pose. Neighboring sections
// share weights so knees, elbows and the spine bend with the original BVH.
function mannequin({ points, indices }: Rig, height: number) {
  const vertices: number[] = [], colors: number[] = [], faces: number[] = [];
  const joints: number[] = [], weights: number[] = [];
  const suit = new Color(0x38516b), shell = new Color(0xc6dbe5), trim = new Color(0x2dd4bf);
  const slices = 16;
  const p = (name: string) => points.get(name);
  const across = p('leftarm').clone().sub(p('rightarm')).normalize();
  const up = p('head').clone().sub(p('hips')).normalize();
  const forward = new Vector3().crossVectors(across, up).normalize();
  type Ring = [joint: string, width: number, depth: number, center?: any, accent?: typeof suit];

  function sweep(rings: Ring[], reference: any, color: typeof suit) {
    const centers = rings.map(([name, , , center]) => center ?? p(name));
    const start = vertices.length / 3;
    for (let section = 0; section < rings.length - 1; section++) {
      const [a, width, depth, , accent] = rings[section];
      const [b, nextWidth, nextDepth] = rings[section + 1];
      const axis = centers[section + 1].clone().sub(centers[section]).normalize();
      const v = new Vector3().crossVectors(axis, reference).normalize();
      const u = new Vector3().crossVectors(v, axis).normalize();
      // One interpolated ring on either side of each joint avoids rigid seams.
      for (const t of section === rings.length - 2 ? [0, 0.35, 0.8, 1] : [0, 0.35, 0.8]) {
        const center = centers[section].clone().lerp(centers[section + 1], t);
        const base = vertices.length / 3;
        const blend = t === 1 ? 0.5 : t === 0.8 ? 0.15 : 0;
        const previous = section > 0 && t === 0 ? rings[section - 1][0] : null;
        const w = previous ? 0.5 : blend;
        for (let k = 0; k < slices; k++) {
          const angle = 2 * Math.PI * k / slices;
          const vertex = center.clone()
            .addScaledVector(u, height * (width + (nextWidth - width) * t) * Math.cos(angle))
            .addScaledVector(v, height * (depth + (nextDepth - depth) * t) * Math.sin(angle));
          vertices.push(vertex.x, vertex.y, vertex.z);
          colors.push(...(accent ?? color).toArray());
          joints.push(indices.get(a)!, indices.get(previous ?? b)!, 0, 0);
          weights.push(1 - w, w, 0, 0);
          if (base === start) continue;
          const i = base + k, j = base + (k + 1) % slices;
          faces.push(i - slices, j - slices, i, i, j - slices, j);
        }
      }
    }
  }
  const offset = (name: string, dir: any, fraction: number) =>
    p(name).clone().addScaledVector(dir, height * fraction);
  const neck = p('neck');
  const spine = ['spine', 'spine1', 'spine2', 'spine3'].filter(n => p(n));
  const torso: Ring[] = spine.map((n, i) => [n, 0.067 + i * 0.01, 0.052 + i * 0.003]);
  sweep([
    ['hips', 0, 0, offset('hips', up, -0.066)], ['hips', 0.089, 0.062],
    ...torso, ['neck', 0.038, 0.034, neck, trim], ['head', 0.029, 0.028],
    ['head', 0, 0, offset('head', up, 0.012)],
  ], across, suit);
  sweep([
    ['head', 0, 0, offset('head', up, -0.031)],
    ['head', 0.043, 0.052], ['head', 0.052, 0.061, offset('head', up, 0.038)],
    ['head', 0.039, 0.045, offset('head', up, 0.077)],
    ['head', 0, 0, offset('head', up, 0.094)],
  ], across, shell);
  for (const side of ['left', 'right']) {
    const [arm, elbow, hand, hip, knee, foot, toe] =
      ['arm', 'forearm', 'hand', 'upleg', 'leg', 'foot', 'toe'].map(s => side + s);
    const reach = p(hand).clone().sub(p(elbow)).normalize();
    const shoulder = p(side + 'shoulder') ? side + 'shoulder' : spine[spine.length - 1] ?? 'hips';
    sweep([
      [shoulder, 0, 0, p(arm).clone().lerp(p(shoulder), 0.85)],
      [arm, 0.04, 0.04], [elbow, 0.024, 0.025, undefined, suit],
      [elbow, 0.03, 0.029, p(elbow).clone().lerp(p(hand), 0.26)],
      [hand, 0.018, 0.018, undefined, trim],
      [hand, 0.019, 0.029, offset(hand, reach, 0.044), suit],
      [hand, 0, 0, offset(hand, reach, 0.103)],
    ], forward, shell);
    sweep([
      [hip, 0, 0, offset(hip, up, 0.05)], [hip, 0.051, 0.054],
      [knee, 0.032, 0.034, undefined, suit],
      [knee, 0.037, 0.038, p(knee).clone().lerp(p(foot), 0.29)],
      [foot, 0.022, 0.025, undefined, trim], [foot, 0, 0, offset(foot, up, -0.027)],
    ], across, shell);
    const tip = p(toe) ?? offset(foot, forward, 0.085).addScaledVector(up, -0.04 * height);
    sweep([
      [foot, 0, 0, offset(foot, forward, -0.036)],
      [foot, 0.032, 0.035, offset(foot, up, -0.004)],
      [foot, 0.035, 0.019, tip.clone().addScaledVector(up, 0.019 * height)],
      [p(toe) ? toe : foot, 0, 0, tip.clone().addScaledVector(forward, 0.035 * height)],
    ], across, suit);
  }
  const geometry = new BufferGeometry();
  geometry.setIndex(faces);
  geometry.setAttribute('position', new Float32BufferAttribute(vertices, 3));
  geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));
  geometry.setAttribute('skinIndex', new Uint16BufferAttribute(joints, 4));
  geometry.setAttribute('skinWeight', new Float32BufferAttribute(weights, 4));
  return geometry;
}

export async function createBvhAvatar(helper: any, height: number, file: File | undefined, warnings: Set<string>) {
  const skeleton = helper.skeleton;
  const root = skeleton.bones[0];
  root.updateMatrixWorld(true);
  const rig = restRig(skeleton.bones);
  const required = ['hips', 'head', 'neck', ...['left', 'right'].flatMap(side =>
    ['arm', 'forearm', 'hand', 'upleg', 'leg', 'foot'].map(n => side + n))];
  if (!required.every(key => rig.points.has(key)) ||
      rig.points.get('leftarm').distanceTo(rig.points.get('rightarm')) < height * 0.01) return null;
  let geometry;
  try {
    const asset = file ?? await defaultAvatar();
    if (asset) geometry = await fitNoitom(asset, rig);
  } catch (error) {
    warnings.add(`Noitom skin unavailable; using built-in skin. ${String(error)}`);
  }
  const source = geometry ? 'Noitom' : 'Built-in';
  geometry ??= mannequin(rig, height);
  geometry.computeVertexNormals();
  const mesh = new SkinnedMesh(geometry, new MeshStandardMaterial({
    vertexColors: true, roughness: 0.64, metalness: 0.08, side: DoubleSide,
  }));
  mesh.userData.skipMaterialEnhance = true;
  mesh.frustumCulled = false;
  mesh.bind(skeleton);
  // The scene's global Visual toggle controls the mesh, not this mode group.
  const group = new Group();
  group.add(mesh);
  const avatar: BvhAvatar = {
    source,
    setMode(mode) {
      group.visible = mode !== 'Skeleton';
      helper.visible = mode !== 'Skin';
      helper.material.depthTest = mode !== 'Overlay';
      helper.renderOrder = mode === 'Overlay' ? 10 : 0;
    },
  };
  return { group, avatar };
}
