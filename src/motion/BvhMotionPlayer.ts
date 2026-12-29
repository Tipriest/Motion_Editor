import { AnimationMixer } from 'three';

import type { MotionFrameSnapshot } from './G1MotionPlayer';

type RequestFrameFn = (callback: FrameRequestCallback) => number;
type CancelFrameFn = (requestId: number) => void;

interface ClipTiming {
  frameCount: number;
  fps: number;
  times?: ArrayLike<number>;
}

interface BvhMotionPlayerOptions {
  now?: () => number;
  requestAnimationFrame?: RequestFrameFn;
  cancelAnimationFrame?: CancelFrameFn;
}

function defaultNow(): number {
  if (typeof globalThis.performance !== 'undefined') {
    return globalThis.performance.now();
  }
  return Date.now();
}

function defaultRequestFrame(callback: FrameRequestCallback, now: () => number): number {
  if (typeof globalThis.requestAnimationFrame === 'function') {
    return globalThis.requestAnimationFrame(callback);
  }
  return setTimeout(() => callback(now()), 16) as unknown as number;
}

function defaultCancelFrame(requestId: number): void {
  if (typeof globalThis.cancelAnimationFrame === 'function') {
    globalThis.cancelAnimationFrame(requestId);
    return;
  }
  clearTimeout(requestId as unknown as ReturnType<typeof setTimeout>);
}

function inferTiming(clip: any): ClipTiming {
  let sampleTimes: ArrayLike<number> | null = null;

  for (const track of clip.tracks) {
    if (!track.times || track.times.length === 0) {
      continue;
    }
    if (!sampleTimes || track.times.length > sampleTimes.length) {
      sampleTimes = track.times;
    }
  }

  if (sampleTimes && sampleTimes.length > 1) {
    const rawStep = sampleTimes[1] - sampleTimes[0];
    const safeStep = Number.isFinite(rawStep) && rawStep > 1e-6 ? rawStep : 1 / 30;
    const fps = 1 / safeStep;
    const frameCount = sampleTimes.length;
    return {
      frameCount,
      fps,
      times: sampleTimes,
    };
  }

  const fallbackFps = 30;
  if (Number.isFinite(clip.duration) && clip.duration > 0) {
    const frameCount = Math.max(1, Math.round(clip.duration * fallbackFps) + 1);
    return {
      frameCount,
      fps: fallbackFps,
    };
  }

  return {
    frameCount: 1,
    fps: fallbackFps,
  };
}

export class BvhMotionPlayer {
  public onFrameChanged: ((snapshot: MotionFrameSnapshot) => void) | null = null;
  public onPlaybackStateChanged: ((isPlaying: boolean) => void) | null = null;
  public onWarning: ((warning: string) => void) | null = null;

  private readonly now: () => number;
  private readonly requestFrame: RequestFrameFn;
  private readonly cancelFrame: CancelFrameFn;
  private bindings: { mixer: any; action: any; target: any; timing: ClipTiming; fps: number }[] = [];
  private frameCount = 0;
  private fps = 30;
  private currentFrame = 0;
  private isPlaying = false;
  private rafId: number | null = null;
  private playbackStartTimeMs = 0;

  constructor(options: BvhMotionPlayerOptions = {}) {
    this.now = options.now ?? defaultNow;
    this.requestFrame =
      options.requestAnimationFrame ??
      ((callback: FrameRequestCallback) => defaultRequestFrame(callback, this.now));
    this.cancelFrame = options.cancelAnimationFrame ?? defaultCancelFrame;
  }

  load(target: any, clip: any): void {
    this.loadGroup(target && clip ? [{ playbackTarget: target, clip }] : []);
  }

  loadGroup(items: readonly { playbackTarget: any; clip: any; fps?: number }[], seconds = 0): void {
    this.pause();
    this.disposeMixer();
    this.frameCount = 0;
    this.currentFrame = 0;
    if (!items.length) return;
    for (const { playbackTarget: target, clip, fps } of items) {
      const mixer = new AnimationMixer(target);
      const action = mixer.clipAction(clip).play();
      // Sample explicitly, including the last key (LoopRepeat would wrap it to zero).
      action.paused = true;
      const timing = inferTiming(clip);
      this.bindings.push({ mixer, action, target, timing, fps: fps ?? timing.fps });
    }
    this.updateTimeline();
    this.applyFrame(Math.round(seconds * this.fps));
  }

  private updateTimeline(): void {
    this.fps = Math.max(...this.bindings.map(b => b.fps));
    const duration = Math.max(...this.bindings.map(b => (b.timing.frameCount - 1) / b.fps));
    this.frameCount = 1 + Math.round(duration * this.fps);
  }

  play(): void {
    if (this.isPlaying || this.frameCount <= 1) {
      return;
    }

    const lastFrame = this.frameCount - 1;
    if (this.currentFrame >= lastFrame) {
      this.applyFrame(0);
    }

    this.isPlaying = true;
    this.playbackStartTimeMs = this.now() - this.currentFrame * this.getFrameDurationMs();
    this.onPlaybackStateChanged?.(true);
    this.rafId = this.requestFrame(this.handleAnimationFrame);
  }

  pause(): void {
    if (this.rafId !== null) {
      this.cancelFrame(this.rafId);
      this.rafId = null;
    }
    if (!this.isPlaying) {
      return;
    }

    this.isPlaying = false;
    this.onPlaybackStateChanged?.(false);
  }

  seek(frameIndex: number): void {
    if (!this.bindings.length) {
      return;
    }

    const targetFrame = this.clampFrame(frameIndex);
    this.applyFrame(targetFrame);
    if (this.isPlaying) {
      this.playbackStartTimeMs = this.now() - targetFrame * this.getFrameDurationMs();
    }
  }

  setFps(nextFps: number, index = 0): void {
    if (!this.bindings[index] || !Number.isFinite(nextFps) || nextFps <= 0) {
      return;
    }

    const seconds = this.currentFrame / this.fps;
    this.bindings[index].fps = Math.max(0.1, Number(nextFps.toFixed(3)));
    this.updateTimeline();
    this.seek(this.bindings.length === 1 ? this.currentFrame : Math.round(seconds * this.fps));
  }

  reset(): void {
    this.pause();
    if (!this.bindings.length) {
      this.currentFrame = 0;
      return;
    }
    this.applyFrame(0);
  }

  dispose(): void {
    this.pause();
    this.disposeMixer();
    this.frameCount = 0;
    this.onFrameChanged = null;
    this.onPlaybackStateChanged = null;
    this.onWarning = null;
  }

  private readonly handleAnimationFrame = (timestamp: number): void => {
    if (!this.isPlaying || !this.bindings.length) {
      return;
    }

    const elapsedMs = timestamp - this.playbackStartTimeMs;
    const frameCount = this.frameCount;
    const nextFrame = Math.floor(elapsedMs / this.getFrameDurationMs()) % frameCount;

    if (nextFrame !== this.currentFrame) {
      this.applyFrame(nextFrame);
    }

    this.rafId = this.requestFrame(this.handleAnimationFrame);
  };

  private disposeMixer(): void {
    for (const { mixer, target } of this.bindings) {
      mixer.stopAllAction();
      mixer.uncacheRoot(target);
    }
    this.bindings = [];
  }

  private getFrameDurationMs(): number {
    return 1000 / this.fps;
  }

  private clampFrame(frameIndex: number): number {
    const lastFrame = Math.max(this.frameCount - 1, 0);
    return Math.min(lastFrame, Math.max(0, Math.floor(frameIndex)));
  }

  private applyFrame(frameIndex: number): void {
    if (!this.bindings.length) {
      return;
    }

    const frame = this.clampFrame(frameIndex);
    const seconds = frame / this.fps;
    for (const { mixer, action, timing, fps } of this.bindings) {
      const sample = Math.min(timing.frameCount - 1, Math.round(seconds * fps));
      action.time = timing.times?.[sample] ?? sample / timing.fps;
      mixer.update(0);
    }
    this.currentFrame = frame;
    this.onFrameChanged?.({
      frameIndex: frame,
      frameCount: this.frameCount,
      fps: this.fps,
      timeSeconds: seconds,
    });
  }
}
