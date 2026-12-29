import { existsSync, readFileSync } from 'node:fs';
import { Box3, Vector3 } from 'three';
import { describe, expect, it, vi } from 'vitest';

import { BvhMotionPlayer } from '../../motion/BvhMotionPlayer';
import type { DroppedFileMap } from '../../types/viewer';
import { BvhMotionService } from './BvhMotionService';

const SIMPLE_BVH = `HIERARCHY
ROOT Hips
{
  OFFSET 0.0 0.0 0.0
  CHANNELS 6 Xposition Yposition Zposition Zrotation Xrotation Yrotation
  JOINT Chest
  {
    OFFSET 0.0 10.0 0.0
    CHANNELS 3 Zrotation Xrotation Yrotation
    End Site
    {
      OFFSET 0.0 5.0 0.0
    }
  }
}
MOTION
Frames: 2
Frame Time: 0.0333333
0 0 0 0 0 0 0 0 0
1 2 3 10 20 30 5 0 -5
`;

const OFFSET_ROOT_BVH = `HIERARCHY
ROOT Hips
{
  OFFSET 0.0 0.0 0.0
  CHANNELS 6 Xposition Yposition Zposition Zrotation Xrotation Yrotation
  End Site
  {
    OFFSET 0.0 5.0 0.0
  }
}
MOTION
Frames: 2
Frame Time: 0.0333333
10 0 -4 0 0 0
12 0 -1 0 0 0
`;

function buildFileMap(entries: Record<string, string>): DroppedFileMap {
  const fileMap: DroppedFileMap = new Map();
  for (const [path, content] of Object.entries(entries)) {
    fileMap.set(path, new File([content], path.split('/').pop() ?? 'motion.bvh'));
  }
  return fileMap;
}

function humanoid() {
  let count = 0;
  function joint(name: string, x: number, y: number, children = '') {
    count++;
    return `JOINT ${name}
{
OFFSET ${x} ${y} 0
CHANNELS 3 Zrotation Xrotation Yrotation
${children}
}`;
  }
  const limbs = ['Left', 'Right'].map((side, i) => {
    const sign = i === 0 ? 1 : -1;
    return [
      joint(side + 'Arm', sign * 20, 45, joint(side + 'ForeArm', sign * 26, 0, joint(side + 'Hand', sign * 22, 0))),
      joint(side + 'UpLeg', sign * 10, -3, joint(side + 'Leg', 0, -40, joint(side + 'Foot', 0, -38))),
    ].join('\n');
  });
  const neck = joint('Neck', 0, 50, joint('Head', 0, 10));
  const row = Array(count * 3).fill(0);
  const bent = [...row];
  bent[6] = 90;
  return `HIERARCHY
ROOT Hips
{
OFFSET 0 0 0
CHANNELS 6 Xposition Yposition Zposition Zrotation Xrotation Yrotation
${neck}
${limbs.join('\n')}
}
MOTION
Frames: 3
Frame Time: 0.0333333
0 90 0 0 0 0 ${row.join(' ')}
0 90 0 0 0 0 ${bent.join(' ')}
0 90 0 0 0 0 ${row.join(' ')}
`;
}

describe('BvhMotionService', () => {
  it('loads the repository Noitom skin from the public URL for a BVH-only drop', async () => {
    const baseURI = 'http://localhost:5173/';
    vi.stubGlobal('document', { baseURI });
    vi.stubGlobal('fetch', async (url: URL) => {
      const asset = new URL(`../../../public${url.pathname}`, import.meta.url);
      return new Response(readFileSync(asset));
    });
    try {
      const r = await new BvhMotionService().loadFromDroppedFiles(buildFileMap({ 'dance.bvh': humanoid() }));
      expect(r.avatar?.source).toBe('Noitom');
      expect(r.warnings).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('requests the xGMR skin automatically and falls back on hosts without the asset', async () => {
    const fetchAvatar = vi.fn().mockResolvedValue(new Response(null, { status: 404 }));
    vi.stubGlobal('document', { baseURI: 'http://localhost:5173/' });
    vi.stubGlobal('fetch', fetchAvatar);
    try {
      const service = new BvhMotionService();
      const r = await service.loadFromDroppedFiles(buildFileMap({ 'dance.bvh': humanoid() }));
      expect(fetchAvatar.mock.calls[0][0].pathname).toBe('/assets/avatars/noitom-stickman-v1.npz');
      expect(r.avatar?.source).toBe('Built-in');
      await service.loadFromDroppedFiles(buildFileMap({
        'dance.bvh': humanoid(), 'noitom-stickman-v1.npz': 'broken',
      }));
      expect(fetchAvatar).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('binds a proportionate skin and switches views without resetting the pose', async () => {
    const r = await new BvhMotionService().loadFromDroppedFiles(buildFileMap({ 'human.bvh': humanoid() }));
    expect(r.avatar?.source).toBe('Built-in');
    const group = r.sceneObject.children[2];
    const mesh = group.children[0];
    expect(mesh.isSkinnedMesh).toBe(true);
    expect(mesh.skeleton).toBe(r.playbackTarget.skeleton);
    expect(r.playbackTarget.visible).toBe(false);
    const player = new BvhMotionPlayer();
    player.load(r.playbackTarget, r.clip);
    function width() {
      r.sceneObject.updateMatrixWorld(true);
      return new Box3().setFromObject(mesh, true).getSize(new Vector3()).x;
    }
    const initial = width();
    expect(initial).toBeGreaterThan(1.5);
    expect(initial).toBeLessThan(2);
    player.seek(1);
    const bent = width();
    expect(bent).toBeLessThan(initial - 0.25);
    r.avatar!.setMode('Overlay');
    expect(group.visible && r.playbackTarget.visible).toBe(true);
    expect(r.playbackTarget.material.depthTest).toBe(false);
    r.avatar!.setMode('Skeleton');
    expect(group.visible).toBe(false);
    expect(r.playbackTarget.visible).toBe(true);
    r.avatar!.setMode('Skin');
    expect(width()).toBeCloseTo(bent);
    player.dispose();
  });

  it('keeps the built-in skin usable if the optional avatar cache is invalid', async () => {
    const r = await new BvhMotionService().loadFromDroppedFiles(buildFileMap({
      'dance.bvh': humanoid(), 'assets/noitom-stickman-v1.npz': 'broken',
    }));
    expect(r.avatar?.source).toBe('Built-in');
    expect(r.warnings.join()).toContain('Noitom skin unavailable');
  });

  it('isolates identical bone names, skin modes and helper-only fallback in one group', async () => {
    const service = new BvhMotionService();
    const files = buildFileMap({
      'a.bvh': humanoid(), 'b.bvh': humanoid().replace('0.0333333', '0.0666666'),
      'c.bvh': SIMPLE_BVH,
    });
    const [a, b, c] = await Promise.all(service.getAvailableBvhPaths(files)
      .map(path => service.loadFromDroppedFiles(files, path)));
    const player = new BvhMotionPlayer();
    player.loadGroup([a, b, c]);
    player.seek(2);
    const hand = (item: typeof a) => item.playbackTarget.skeleton.bones.find((bone: any) => bone.name === 'LeftArm');
    expect(hand(a).quaternion.angleTo(hand(b).quaternion)).toBeCloseTo(Math.PI / 2);
    a.avatar!.setMode('Skeleton');
    expect(a.playbackTarget.visible).toBe(true);
    expect(b.playbackTarget.visible).toBe(false);
    expect(c.avatar).toBeNull();
    expect(c.playbackTarget.visible).toBe(true);
    player.dispose();
  });

  const dance = new URL('../../../public/presets/LAFAN1/bvh/dance1_subject1.bvh', import.meta.url);
  it.skipIf(!existsSync(dance))('scales the bundled LAFAN1 skeleton and root exactly once', async () => {
    const [header, motion] = readFileSync(dance, 'utf8').split(/\bMOTION\b/);
    const sample = `${header}MOTION\nFrames: 2\n${motion.trim().split(/\r?\n/, 4).slice(1).join('\n')}`;
    const result = await new BvhMotionService().loadFromDroppedFiles(buildFileMap({ 'dance.bvh': sample }));
    expect(result.linearUnit).toBe('cm');
    expect(result.chainMeters).toBeCloseTo(1.47, 2);
    expect(result.heightMeters).toBeGreaterThan(1.58);
    expect(result.clip.tracks[0].values[1] * result.unitScale).toBeCloseTo(0.84627, 5);
  });

  it('deterministically lists bvh paths by depth then lexicographic order', () => {
    const service = new BvhMotionService();
    const fileMap = buildFileMap({
      'deep/path/z.bvh': SIMPLE_BVH,
      'a.bvh': SIMPLE_BVH,
      'deep/b.bvh': SIMPLE_BVH,
      'ignore.csv': 'x',
    });

    expect(service.getAvailableBvhPaths(fileMap)).toEqual(['a.bvh', 'deep/b.bvh', 'deep/path/z.bvh']);
  });

  it('loads bvh clip and builds a playable scene object', async () => {
    const service = new BvhMotionService();
    const fileMap = buildFileMap({
      'motions/walk.bvh': SIMPLE_BVH,
    });

    const result = await service.loadFromDroppedFiles(fileMap);

    expect(result.selectedBvhPath).toBe('motions/walk.bvh');
    expect(result.clip.name).toBe('walk.bvh');
    expect(result.frameCount).toBe(2);
    expect(result.fps).toBeCloseTo(30, 3);
    expect(result.jointCount).toBe(2);
    expect(result.linearUnit).toBe('m');
    expect(result.inferred).toBeNull();
    expect(result.heightMeters).toBeNull();
    expect(result.avatar).toBeNull();
    expect(result.playbackTarget.visible).toBe(true);
    expect(result.unitScale).toBeCloseTo(1, 8);
    expect(result.sceneObject.scale.x).toBeCloseTo(1, 8);
    expect(result.sceneObject.children.length).toBe(2);
    expect(result.sceneObject.userData.rootTrackNode).toBe(result.playbackTarget.skeleton.bones[0]);
    expect(result.playbackTarget.skeleton.bones.length).toBeGreaterThan(0);
  });

  it.each([
    ['m', 1], ['dm', 10], ['cm', 100], ['mm', 1000], ['inch', 1 / 0.0254], ['feet', 1 / 0.3048],
  ] as const)('infers %s from bone lengths independently of root motion and manual overrides', async (unit, size) => {
    const joint = (name: string, x: number, y: number) => `JOINT actor:${name}
{
OFFSET ${x * size} ${y * size} 0
CHANNELS 3 Zrotation Xrotation Yrotation
}`;
    const text = `HIERARCHY
ROOT actor:Hips
{
OFFSET 0 0 0
CHANNELS 6 Xposition Yposition Zposition Zrotation Xrotation Yrotation
${joint('Head', 0, 0.8)}
${joint('Left_ankle', -0.1, -0.9)}
${joint('Right_ankle', 0.1, -0.9)}
}
MOTION
Frames: 1
Frame Time: 0.0333333
1000 5000 2000 90 0 0 0 45 0 0 0 0 0 0 0
`;
    const service = new BvhMotionService();
    const files = buildFileMap({ 'actor.bvh': text });
    const manual = await service.loadFromDroppedFiles(files, undefined, 'mm');
    expect(manual.chainMeters).toBeCloseTo(size * 0.0017);
    const result = await service.loadFromDroppedFiles(files);
    expect(result.linearUnit).toBe(unit);
    expect(result.chainMeters).toBeCloseTo(1.7);
    expect(result.heightMeters).toBeCloseTo(1.9777, 4);
    expect(result.sceneObject.scale.x).toBeCloseTo(1 / size);
  });

  it('adds the crown and average sole drop without counting forward toe reach', async () => {
    const foot = (side: string, x: number, drop: number) => `JOINT ${side}Foot
{
OFFSET ${x} -80 0
CHANNELS 3 Zrotation Xrotation Yrotation
JOINT ${side}ToeBase
{
OFFSET 0 ${-drop} 13.1435
CHANNELS 3 Zrotation Xrotation Yrotation
}
}`;
    const text = `HIERARCHY
ROOT Hips
{
OFFSET 0 0 0
CHANNELS 6 Xposition Yposition Zposition Zrotation Xrotation Yrotation
JOINT Head
{
OFFSET 0 50 0
CHANNELS 3 Zrotation Xrotation Yrotation
End Site
{
OFFSET 0 15 0
}
}
${foot('Left', 10, 5)}
${foot('Right', -10, 6.42244)}
}
MOTION
Frames: 1
Frame Time: 0.00833333
${Array(21).fill(0).join(' ')}
`;
    const result = await new BvhMotionService().loadFromDroppedFiles(buildFileMap({ 'dance.bvh': text }));
    expect(result.chainMeters).toBeCloseTo(1.3);
    expect(result.heightMeters).toBeCloseTo(1.5071122, 6);
    expect(result.sceneObject.scale.x).toBe(0.01);
  });

  it.each([[10, 10], [0, 10], [1, 11]])('handles a six-channel joint starting at %s', async (start, expected) => {
    const text = SIMPLE_BVH
      .replace('CHANNELS 3', 'CHANNELS 6 Xposition Yposition Zposition')
      .replace('0 0 0 0 0 0 0 0 0\n1 2 3 10 20 30 5 0 -5',
        `0 0 0 0 0 0 0 ${start} 0 0 0 0\n1 2 3 10 20 30 0 ${start + 2} 0 5 0 -5`);
    const result = await new BvhMotionService().loadFromDroppedFiles(buildFileMap({ 'test.bvh': text }));
    const track = result.clip.tracks.find((t: any) => t.name === 'Chest.position');
    expect(Array.from(track.values)).toEqual([0, expected, 0, 0, expected + 2, 0]);
  });

  it('applies requested unit scaling when requested', async () => {
    const service = new BvhMotionService();
    const fileMap = buildFileMap({
      'motions/walk_units.bvh': SIMPLE_BVH,
    });

    const expectedScales: Array<{ unit: 'dm' | 'cm' | 'inch' | 'feet'; scale: number }> = [
      { unit: 'dm', scale: 0.1 },
      { unit: 'cm', scale: 0.01 },
      { unit: 'inch', scale: 0.0254 },
      { unit: 'feet', scale: 0.3048 },
    ];

    for (const item of expectedScales) {
      const result = await service.loadFromDroppedFiles(fileMap, undefined, item.unit);
      expect(result.linearUnit).toBe(item.unit);
      expect(result.unitScale).toBeCloseTo(item.scale, 8);
      expect(result.sceneObject.scale.x).toBeCloseTo(item.scale, 8);
      expect(result.sceneObject.scale.y).toBeCloseTo(item.scale, 8);
      expect(result.sceneObject.scale.z).toBeCloseTo(item.scale, 8);
    }
  });

  it('recenters root XZ by the first frame position', async () => {
    const service = new BvhMotionService();
    const fileMap = buildFileMap({
      'motions/offset.bvh': OFFSET_ROOT_BVH,
    });

    const result = await service.loadFromDroppedFiles(fileMap);
    const rootTrack = result.clip.tracks.find((track: any) => track.name === 'Hips.position');

    expect(rootTrack).toBeTruthy();
    expect(rootTrack.values[0]).toBeCloseTo(0, 6);
    expect(rootTrack.values[2]).toBeCloseTo(0, 6);
    expect(rootTrack.values[3]).toBeCloseTo(2, 6);
    expect(rootTrack.values[5]).toBeCloseTo(3, 6);
  });
});
