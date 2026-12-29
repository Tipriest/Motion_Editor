import { Group } from 'three';
import { NOITOM_FILE, type BvhRenderMode } from '../io/motion/BvhAvatar';
import type { BvhLinearUnit, BvhMotionLoadResult, BvhMotionService } from '../io/motion/BvhMotionService';
import type { DroppedFileMap } from '../types/viewer';
import { disposeObjectTree } from '../viewer/SceneController';

export interface BvhCharacter extends BvhMotionLoadResult {
  name: string;
  sourcePath: string;
  files: DroppedFileMap;
  unit: BvhLinearUnit;
  mode: BvhRenderMode;
  visible: boolean;
}

export async function loadBvhCharacter(
  service: BvhMotionService, files: DroppedFileMap, path: string,
  unit: BvhLinearUnit, mode: BvhRenderMode,
): Promise<BvhCharacter> {
  // Keep only this source and its optional skin for subsequent unit changes.
  const source = new Map([...files].filter(([key, file]) =>
    key === path || file.name.toLowerCase() === NOITOM_FILE));
  const result = await service.loadFromDroppedFiles(source, path, unit);
  result.avatar?.setMode(mode);
  return { ...result, name: result.clip.name, sourcePath: path, files: source, unit, mode, visible: true };
}

export class BvhCharacterGroup {
  readonly root = new Group();
  readonly items: BvhCharacter[] = [];
  active: BvhCharacter | null = null;

  constructor() {
    this.root.userData.bvhGroup = true;
  }

  add(items: BvhCharacter[], replace?: BvhCharacter): void {
    if (replace) {
      const item = items[0];
      item.visible = item.sceneObject.visible = replace.visible;
      item.fps = replace.fps;
      this.items[this.items.indexOf(replace)] = item;
      this.detach(replace);
      this.active = item;
    } else {
      this.items.push(...items);
      this.active ??= items[0];
    }
    for (const item of items) this.root.add(item.sceneObject);
    this.layout();
  }

  remove(item: BvhCharacter): void {
    this.items.splice(this.items.indexOf(item), 1);
    this.detach(item);
    if (this.active === item) this.active = this.items.find(other => other.visible) ?? this.items[0] ?? null;
    this.layout();
  }

  private detach(item: BvhCharacter): void {
    this.root.remove(item.sceneObject);
    disposeObjectTree(item.sceneObject);
  }

  // The scene owns disposal of the entire attached tree on clearRobot().
  clear(): void {
    this.root.clear();
    this.items.length = 0;
    this.active = null;
  }

  private layout(): void {
    if (!this.items.length) return;
    // Restore shared capture coordinates relative to the first actor. Independent
    // clips often start at the same origin; offset only those overlapping starts.
    const [x0, z0] = this.items[0].originXZ;
    const placed: { x: number; z: number; radius: number }[] = [];
    for (const item of this.items) {
      let x = item.originXZ[0] - x0;
      const z = item.originXZ[1] - z0;
      const radius = Math.max(0.3, (item.heightMeters ?? 1.7) * 0.55);
      if (placed.some(p => Math.hypot(x - p.x, z - p.z) < 0.5)) {
        for (const p of placed) {
          if (Math.abs(z - p.z) < radius + p.radius) x = Math.max(x, p.x + p.radius + radius);
        }
      }
      item.sceneObject.position.set(x, 0, z);
      placed.push({ x, z, radius });
    }
  }
}
