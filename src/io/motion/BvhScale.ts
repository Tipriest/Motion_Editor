export const BVH_LINEAR_UNITS = ['auto', 'm', 'dm', 'cm', 'mm', 'inch', 'feet'] as const;
export type BvhLinearUnit = (typeof BVH_LINEAR_UNITS)[number];
type Unit = Exclude<BvhLinearUnit, 'auto'>;
const scales: Record<Unit, number> = {
  m: 1, dm: 0.1, cm: 0.01, mm: 0.001, inch: 0.0254, feet: 0.3048,
};

interface Bone {
  name: string;
  position: { x: number; y: number; z: number };
  parent: Bone | null;
  children: Bone[];
}
interface Track { name: string; values: Float32Array }
type Point = [number, number, number];

function firstPosition(bone: Bone, values: Float32Array): Point {
  const { x, y, z } = bone.position;
  // Some six-channel files store rest lengths only in the first motion row.
  // Supply those local bind positions before creating a skinned mesh.
  if (bone.parent && x === 0 && y === 0 && z === 0) {
    [bone.position.x, bone.position.y, bone.position.z] = [values[0], values[1], values[2]];
  }
  // Three adds OFFSET to every position. Some exporters already include it
  // in the position channels; ordinary delta tracks start near zero instead.
  const error = Math.hypot(values[0] - 2*x, values[1] - 2*y, values[2] - 2*z);
  if (error < 0.25 * Math.hypot(x, y, z)) {
    for (let i = 0; i < values.length; i += 3) {
      values[i] -= x;
      values[i + 1] -= y;
      values[i + 2] -= z;
    }
  }
  return [values[0], values[1], values[2]];
}

function boneName(bone: Bone): string {
  return bone.name.split(':').pop()!.toLowerCase().replace(/^skeleton7_|_/g, '');
}

function measureChain(positions: Map<Bone, Point>) {
  const named = new Map<string, Bone>();
  for (const bone of positions.keys()) {
    const name = boneName(bone);
    if (named.has(name)) return null;
    named.set(name, bone);
  }
  function path(name: string): Bone[] {
    const result: Bone[] = [];
    let bone: Bone | null = named.get(name) ?? named.get(name.replace('foot', 'ankle')) ?? null;
    while (bone) {
      result.push(bone);
      bone = bone.parent;
    }
    return result.reverse();
  }
  const left = path('leftfoot');
  const right = path('rightfoot');
  const head = path('head');
  let shared = 0;
  while (shared < left.length && left[shared] === right[shared]) shared++;
  if (!shared || !left[shared] || !right[shared] || head[shared - 1] !== left[shared - 1]) return null;

  const length = (chain: Bone[]) => chain.reduce((sum, bone) =>
    sum + Math.hypot(...positions.get(bone)!), 0);
  const torso = length(head.slice(shared));
  const l = positions.get(left[shared])!;
  const r = positions.get(right[shared])!;
  // Measure the hip midpoint, not the lateral separation of the two legs.
  const pelvis = Math.hypot(l[0] + r[0], l[1] + r[1], l[2] + r[2]) / 2;
  const legs = (length(left.slice(shared + 1)) + length(right.slice(shared + 1))) / 2;
  const height = torso + pelvis + legs;
  if (!(torso > 0 && pelvis + legs > 0 && Number.isFinite(height))) return null;
  return { height, head: head[head.length - 1], feet: [left[left.length - 1], right[right.length - 1]] };
}

function compensatedHeight(chain: NonNullable<ReturnType<typeof measureChain>>, scale: number) {
  // Leo uses local Y offsets, excluding forward toe reach and pose rotation.
  const crown = chain.head.children.find(b => boneName(b) === 'endsite')
    ?? chain.head.children.find(b => boneName(b) === 'headend');
  const crownY = (crown?.position.y ?? 0) * scale;
  const drops = chain.feet.map(foot => {
    const tip = foot.children.find(b => boneName(b) === 'endsite')
      ?? foot.children.find(b => /^(left|right)toebase$/.test(boneName(b)))
      ?? foot.children.find(b => /^(left|right)toe$/.test(boneName(b)));
    return tip ? -tip.position.y * scale : null;
  });
  const soleY = drops[0] != null && drops[1] != null ? (drops[0] + drops[1]) / 2 : 0;
  const chainMeters = chain.height * scale;
  // Median endpoint/chain ratios from xGMR leo_calibration's 18 reference templates.
  const head = crownY >= 0.04 && crownY <= 0.30 ? crownY : chainMeters * 0.1124972594;
  const foot = soleY >= 0.015 && soleY <= 0.18 ? soleY : chainMeters * 0.0508552624;
  return chainMeters + head + foot;
}

export function resolveBvhScale(bones: Bone[], tracks: Track[], mode: BvhLinearUnit) {
  const byName = new Map(tracks.map(track => [track.name, track.values]));
  const positions = new Map<Bone, Point>();
  for (const bone of bones) {
    const values = byName.get(`${bone.name}.position`);
    if (values?.length) positions.set(bone, firstPosition(bone, values));
  }
  const chain = measureChain(positions);
  let inferred: Unit | null = null;
  let best = Infinity;
  if (chain) {
    for (const unit of Object.keys(scales) as Unit[]) {
      const metres = chain.height * scales[unit];
      // Rank plausible human scales; never normalize the subject's actual height.
      const score = Math.abs(Math.log(metres / 1.65));
      if (metres >= 0.75 && metres <= 2.5 && score < best) {
        inferred = unit;
        best = score;
      }
    }
  }
  const linearUnit = mode === 'auto' ? inferred ?? 'm' : mode;
  const unitScale = scales[linearUnit];
  return {
    linearUnit, unitScale, inferred,
    chainMeters: chain ? chain.height * unitScale : null,
    heightMeters: chain ? compensatedHeight(chain, unitScale) : null,
  };
}
