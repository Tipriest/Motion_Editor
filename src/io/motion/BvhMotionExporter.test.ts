import { describe, expect, it } from 'vitest';
import { BVHLoader } from 'three/examples/jsm/loaders/BVHLoader.js';
import { exportBvh, exportClock } from './BvhMotionExporter';

const fixture = (frameTime = 0.5, name = '舞者.bvh') => {
  const text = `HIERARCHY
ROOT Hips
{
  OFFSET 1 2 3
  CHANNELS 6 Xposition Yposition Zposition Yrotation Xrotation Zrotation
  JOINT Hand
  {
    OFFSET 0 10 0
    CHANNELS 3 Zrotation Xrotation Yrotation
    End Site
    {
      OFFSET 0 5 0
    }
  }
}
MOTION
Frames: 3
Frame Time: ${frameTime}
50 80 -5 170 0 0 40 20 -10
60 81 -6 -170 0 0 65 -10 95
70 82 -7 -165 0 0 70 25 10
`.replace(/\n/g, '\r\n');
  return { file: new File([text], name), frameTime, frameCount: 3 };
};

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
function unzip(data: Uint8Array) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const entries = new Map<string, string>();
  for (let i = 0; view.getUint32(i, true) === 0x04034b50;) {
    const start = i + 30 + view.getUint16(i + 26, true);
    const end = start + view.getUint32(i + 18, true);
    entries.set(decode(data.subarray(i + 30, start)), decode(data.subarray(start, end)));
    i = end;
  }
  return entries;
}

describe('BVH export', () => {
  it('keeps untouched source bytes and crops inclusive rows without recentering', async () => {
    const source = fixture();
    const all = await exportBvh([source], { start: 1, end: 3 });
    expect(all.name).toBe(source.file.name);
    expect(decode(all.data)).toBe(await source.file.text());
    const cropped = await exportBvh([source], { start: 2, end: 3 });
    const { clip } = new BVHLoader().parse(decode(cropped.data));
    expect(Array.from(clip.tracks[0].values)).toEqual([61, 83, -3, 71, 84, -4]);
    const one = await exportBvh([source], { start: 3, end: 3 });
    expect(decode(one.data)).toContain('Frames: 1\nFrame Time: 0.5\n70 82 -7');
  });

  it('interpolates across the angle wrap and respects per-joint rotations', async () => {
    const source = fixture();
    const result = await exportBvh([source], { start: 1, end: 3, fps: 4 });
    const loader = new BVHLoader();
    const input = loader.parse(await source.file.text()).clip;
    const output = loader.parse(decode(result.data)).clip;
    expect(output.duration).toBe(input.duration);
    expect(output.tracks[0].times.length).toBe(5);
    for (const [i, track] of input.tracks.entries()) {
      const actual = output.tracks[i].createInterpolant().evaluate(0.25);
      const expected = track.createInterpolant().evaluate(0.25);
      if (track.name.endsWith('quaternion')) {
        const dot = actual.reduce((sum: number, v: number, j: number) => sum + v * expected[j], 0);
        expect(Math.abs(dot)).toBeCloseTo(1, 6);
      } else expect(actual).toEqual(expected);
    }
  });

  it('uses common time, unique ZIP names, and holds an exhausted actor at its last frame', async () => {
    const sources = [fixture(), fixture(0.25)];
    expect(exportClock(sources).count).toBe(5);
    const { name, data } = await exportBvh(sources, { start: 4, end: 4 });
    expect(name).toMatch(/\.zip$/);
    const entries = unzip(data);
    expect([...entries.keys()]).toEqual(['舞者.bvh', '舞者_2.bvh']);
    expect(entries.get('舞者.bvh')).toContain('65 81.5 -6.5');
    expect(entries.get('舞者_2.bvh')).toContain('70 82 -7');
  });

  it('rejects invalid frames and FPS', async () => {
    await expect(exportBvh([fixture()], { start: 3, end: 2 })).rejects.toThrow('帧范围');
    await expect(exportBvh([fixture()], { start: 1, end: 3, fps: 0 })).rejects.toThrow('FPS');
  });
});
