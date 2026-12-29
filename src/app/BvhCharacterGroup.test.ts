import { describe, expect, it, vi } from 'vitest';
import { BvhMotionService } from '../io/motion/BvhMotionService';
import { BvhMotionPlayer } from '../motion/BvhMotionPlayer';
import { BvhCharacterGroup, loadBvhCharacter } from './BvhCharacterGroup';

function motion(name: string, step: number, count: number, offset = 0, scale = 1) {
  const joint = (key: string, y: number) => `JOINT ${key}
{
OFFSET 0 ${y * scale} 0
CHANNELS 3 Zrotation Xrotation Yrotation
}`;
  return new File([`HIERARCHY
ROOT Hips
{
OFFSET 0 0 0
CHANNELS 6 Xposition Yposition Zposition Zrotation Xrotation Yrotation
${joint('Head', 0.8)}
${joint('LeftFoot', -0.9)}
${joint('RightFoot', -0.9)}
}
MOTION
Frames: ${count}
Frame Time: ${step}
${Array.from({ length: count }, (_, i) =>
    `${(offset + i) * scale} 0 0 0 0 0 0 0 0 0 0 0 0 0 0`).join('\n')}
`], name);
}

const service = new BvhMotionService();
const files = new Map([
  ['slow.bvh', motion('slow.bvh', 0.5, 4, 10)],
  ['fast.bvh', motion('fast.bvh', 0.25, 3, 13, 100)],
  ['copy.bvh', motion('copy.bvh', 0.5, 4, 10)],
]);
const load = (path: string) => loadBvhCharacter(service, files, path, 'auto', 'Skin');

describe('BVH characters', () => {
  it('samples one clock at the highest rate, holds shorter clips, loops and rewinds', async () => {
    const slow = await load('slow.bvh');
    const fast = await load('fast.bvh');
    const positions = () => [slow, fast].map(item => item.sceneObject.userData.rootTrackNode.position.x);
    let tick!: FrameRequestCallback;
    const cancel = vi.fn();
    const player = new BvhMotionPlayer({
      now: () => 0, requestAnimationFrame: callback => { tick = callback; return 1; },
      cancelAnimationFrame: cancel,
    });
    const changed = vi.fn();
    player.onFrameChanged = changed;
    player.loadGroup([fast, slow]);
    expect(changed).toHaveBeenCalledWith({ frameIndex: 0, fps: 4, frameCount: 7, timeSeconds: 0 });
    player.play();
    tick(500);
    expect(positions()).toEqual([1, 200]);
    tick(1500);
    expect(positions()).toEqual([3, 200]);
    tick(1750);
    expect(positions()).toEqual([0, 0]);
    player.pause();
    expect(cancel).toHaveBeenCalledOnce();
    player.seek(4);
    expect(positions()).toEqual([2, 200]);
    player.setFps(1, 0);
    expect(positions()).toEqual([2, 100]);
    player.reset();
    expect(positions()).toEqual([0, 0]);
    player.dispose();
  });

  it('preserves metre offsets, separates coincident starts and replaces only the selected rig', async () => {
    const group = new BvhCharacterGroup();
    const slow = await load('slow.bvh');
    const fast = await load('fast.bvh');
    const copy = await load('copy.bvh');
    group.add([slow, fast]);
    expect(slow.inferred).toBe('m');
    expect(fast.inferred).toBe('cm');
    expect(fast.heightMeters).toBeCloseTo(slow.heightMeters!);
    expect(fast.sceneObject.position.x).toBeCloseTo(3);
    expect(fast.files.size).toBe(1);
    group.add([copy]);
    expect(copy.sceneObject.position.x).toBeGreaterThan(1);
    expect(group.active).toBe(slow);
    group.active = fast;
    fast.visible = false;
    fast.fps = 10;
    const dispose = vi.spyOn(fast.playbackTarget.geometry, 'dispose');
    const replacement = await loadBvhCharacter(service, fast.files, fast.sourcePath, 'mm', fast.mode);
    group.add([replacement], fast);
    expect(dispose).toHaveBeenCalledOnce();
    expect(group.active).toBe(replacement);
    expect(replacement.sceneObject.visible).toBe(false);
    expect(replacement.fps).toBe(10);
    expect(replacement.unitScale).toBe(0.001);
    expect(group.items).toEqual([slow, replacement, copy]);
    group.remove(replacement);
    expect(group.active).toBe(slow);
    expect(group.root.children).toEqual([slow.sceneObject, copy.sceneObject]);
    group.remove(slow);
    group.remove(copy);
    expect(group.active).toBeNull();
    expect(group.root.children).toHaveLength(0);
  });
});
