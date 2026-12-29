import { G1MotionPlayer } from '../motion/G1MotionPlayer';
import type { MotionClip, UrdfRobotLike } from '../types/viewer';
import type { SceneController } from '../viewer/SceneController';
import type { UrdfMotionKind } from './MotionFormatModes';

export interface CharacterMotion {
  clip: MotionClip;
  kind: UrdfMotionKind;
  path: string;
  warnings: string[];
  keyframes: Set<number>;
  visible: boolean;
}

export function frameAtTime(clip: MotionClip, seconds: number): number {
  return Math.max(0, Math.min(clip.frameCount - 1, Math.round(seconds * clip.fps)));
}

type CharacterScene = Pick<SceneController,
  'addCharacterCopy' | 'removeCharacterCopy' | 'setCharacterVisible' | 'resetCharacterPose'>;

// The editor keeps its original URDF and player. Only the other roles need copies.
export class CharacterGroup {
  readonly items: CharacterMotion[] = [];
  active: CharacterMotion | null = null;
  private readonly followers = new Map<CharacterMotion, {
    robot: UrdfRobotLike;
    player: G1MotionPlayer;
  }>();

  constructor(private readonly scene: CharacterScene) {}

  select(item: CharacterMotion, robot: UrdfRobotLike): void {
    this.active = item;
    this.detach(item);
    this.scene.setCharacterVisible(robot, item.visible);
    for (const other of this.items) {
      if (other === item || this.followers.has(other)) continue;
      const copy = this.scene.addCharacterCopy();
      this.scene.resetCharacterPose(copy);
      this.scene.setCharacterVisible(copy, other.visible);
      const player = new G1MotionPlayer();
      player.attachRobot(copy);
      player.loadClip(other.clip);
      this.followers.set(other, { robot: copy, player });
    }
  }

  toggle(item: CharacterMotion, robot: UrdfRobotLike): void {
    item.visible = !item.visible;
    this.scene.setCharacterVisible(this.followers.get(item)?.robot ?? robot, item.visible);
  }

  seek(seconds: number): void {
    for (const [item, { player }] of this.followers) {
      const frame = frameAtTime(item.clip, seconds);
      if (frame !== player.getCurrentFrame()) player.seek(frame);
    }
  }

  private detach(item: CharacterMotion): void {
    const follower = this.followers.get(item);
    if (!follower) return;
    follower.player.dispose();
    this.scene.removeCharacterCopy(follower.robot);
    this.followers.delete(item);
  }

  remove(item: CharacterMotion): void {
    this.detach(item);
    const index = this.items.indexOf(item);
    if (index !== -1) this.items.splice(index, 1);
    if (this.active === item) this.active = null;
  }

  clear(): void {
    for (const item of this.followers.keys()) this.detach(item);
    this.items.length = 0;
    this.active = null;
  }
}
