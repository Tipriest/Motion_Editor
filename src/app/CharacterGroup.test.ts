import { Group } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { CharacterGroup, type CharacterMotion } from './CharacterGroup';

function motion(path: string, fps: number, offset: number): CharacterMotion {
  const data = new Float32Array(4 * 8);
  for (let frame = 0; frame < 4; frame++) {
    data.set([offset + frame, -2, 1, 0, 0, 0, 1, frame / 10], frame * 8);
  }
  return {
    path, kind: 'csv', visible: true, warnings: [], keyframes: new Set(),
    clip: {
      name: path, sourcePath: path, fps, frameCount: 4, stride: 8, data,
      schema: { rootJointName: 'root', rootComponentCount: 7, jointNames: ['hip'] },
      csvMode: 'ordered', sourceColumnCount: 8,
    },
  };
}

function robot() {
  return Object.assign(new Group(), { joints: { hip: { setJointValue: vi.fn() } } });
}

describe('CharacterGroup', () => {
  it('uses world coordinates and each follower’s FPS, clamps and rewinds', () => {
    const slow = robot();
    const fast = robot();
    const group = new CharacterGroup({
      addCharacterCopy: vi.fn().mockReturnValueOnce(slow).mockReturnValueOnce(fast),
      removeCharacterCopy: vi.fn(), resetCharacterPose: vi.fn(), setCharacterVisible: vi.fn(),
    });
    const active = motion('main.csv', 50, 0);
    group.items.push(active, motion('slow.csv', 10, -10), motion('fast.csv', 20, 7));
    group.select(active, robot());
    group.seek(0.1);
    expect(slow.position.toArray()).toEqual([-9, -2, 1]);
    expect(fast.position.toArray()).toEqual([9, -2, 1]);
    group.seek(2);
    expect(fast.position.x).toBe(10);
    group.seek(0);
    expect(fast.position.x).toBe(7);
    expect(slow.position.x).toBe(-10);
  });

  it('switches the active role, keeps its edits and releases copies', () => {
    const scene = {
      addCharacterCopy: vi.fn(robot), removeCharacterCopy: vi.fn(),
      resetCharacterPose: vi.fn(), setCharacterVisible: vi.fn(),
    };
    const group = new CharacterGroup(scene);
    const main = robot();
    const first = motion('a.csv', 30, 1);
    const second = motion('b.csv', 30, 2);
    group.items.push(first, second);
    group.select(first, main);
    group.toggle(second, main);
    expect(scene.setCharacterVisible).toHaveBeenLastCalledWith(scene.addCharacterCopy.mock.results[0].value, false);
    first.clip.data[0] = 42;
    group.select(second, main);
    expect(scene.addCharacterCopy.mock.results[1].value.position.x).toBe(42);
    expect(scene.removeCharacterCopy).toHaveBeenCalledTimes(1);
    group.remove(first);
    group.clear();
    expect(scene.removeCharacterCopy).toHaveBeenCalledTimes(2);
    expect(group.items).toHaveLength(0);
    expect(group.active).toBeNull();
  });
});
