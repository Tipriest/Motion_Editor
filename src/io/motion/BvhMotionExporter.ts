import { Euler, MathUtils, Quaternion } from 'three';
import { writeStoredZip } from '../ZipWriter';

export interface BvhExportSource {
  file: File;
  frameCount: number;
  frameTime: number;
}

export interface BvhExportRange {
  start: number;
  end: number;
  fps?: number;
}

// Use the same clock convention as the group player, independently of preview speed.
export function exportClock(sources: BvhExportSource[]) {
  const step = Math.min(...sources.map(s => s.frameTime));
  const duration = Math.max(...sources.map(s => (s.frameCount - 1) * s.frameTime));
  if (!sources.length || !(step > 0) || !Number.isFinite(duration)) throw new Error('没有可导出的 BVH 动作。');
  return { step, duration, count: 1 + Math.round(duration / step) };
}

function makeInterpolator(hierarchy: string) {
  const rotations: { indices: number[]; order: string }[] = [];
  let width = 0;
  for (const match of hierarchy.matchAll(/\bCHANNELS\s+(\d+)[ \t]+([^\r\n]+)/gi)) {
    const channels = match[2].trim().split(/\s+/);
    if (channels.length !== Number(match[1]) || channels.some(c => !/^[XYZ](rotation|position)$/i.test(c))) {
      throw new Error('无效的 BVH 通道定义。');
    }
    const indices: number[] = [];
    let order = '';
    channels.forEach((name, i) => {
      if (/rotation$/i.test(name)) {
        order += name[0].toUpperCase();
        indices.push(width + i);
      }
    });
    if (indices.length) rotations.push({ indices, order });
    width += channels.length;
  }

  const euler = new Euler();
  const from = new Quaternion();
  const to = new Quaternion();
  return (left: string, right: string, alpha: number) => {
    const a = left.trim().split(/\s+/).map(Number);
    const b = right.trim().split(/\s+/).map(Number);
    if (!width || a.length !== width || b.length !== width || !a.every(Number.isFinite) || !b.every(Number.isFinite)) {
      throw new Error('BVH 动作数据与通道数不匹配。');
    }
    const values = a.map((value, i) => MathUtils.lerp(value, b[i], alpha));
    for (const { indices, order } of rotations) {
      if (order.length !== 3 || new Set(order).size !== 3) {
        throw new Error('重采样需要每个旋转关节有三个不同的旋转轴。请保留原始帧率。');
      }
      const angles = (row: number[]) => {
        euler.set(0, 0, 0, order);
        indices.forEach((index, i) => { euler[order[i].toLowerCase()] = MathUtils.degToRad(row[index]); });
        return euler;
      };
      from.setFromEuler(angles(a));
      to.setFromEuler(angles(b));
      euler.setFromQuaternion(from.slerp(to, alpha), order);
      indices.forEach((index, i) => { values[index] = MathUtils.radToDeg(euler[order[i].toLowerCase()]); });
    }
    return values.map(v => Number(v.toFixed(8))).join(' ');
  };
}

async function renderBvh(source: BvhExportSource, start: number, end: number, fps?: number) {
  const { file, frameTime, frameCount } = source;
  // The viewer recenters tracks and separates overlapping actors. Only the source
  // retains the original world positions, offset units and channel order.
  if (!fps && start === 0 && end >= (frameCount - 1) * frameTime) return new Uint8Array(await file.arrayBuffer());
  const text = await file.text();
  const header = /^\s*MOTION\s+Frames:\s*\d+\s+Frame\s+Time:\s*\S+[^\S\n]*\n/im.exec(text);
  if (!header) throw new Error(`无法解析 ${file.name} 的 MOTION 段。`);
  const hierarchy = text.slice(0, header.index).trimEnd();
  const rows = text.slice(header.index + header[0].length).trim().split(/\r?\n/).filter(row => row.trim());
  if (rows.length !== frameCount) throw new Error(`${file.name} 的帧数与文件头不一致。`);
  const interpolate = makeInterpolator(hierarchy);
  const step = fps ? 1 / fps : frameTime;
  const last = Math.max(start, Math.min(end, (frameCount - 1) * frameTime));
  const count = 1 + Math.round((last - start) / step);
  if (!Number.isSafeInteger(count) || !Number.isFinite(step)) throw new Error('请检查导出帧率和范围。');
  const output = [hierarchy, 'MOTION', 'Frames: ' + count, 'Frame Time: ' + step];
  for (let i = 0; i < count; i++) {
    const t = Math.min(last, start + i * step);
    const index = Math.min(frameCount - 1, t / frameTime);
    const lower = Math.floor(index);
    output.push(Math.abs(index - Math.round(index)) < 1e-8
      ? rows[Math.round(index)]
      : interpolate(rows[lower], rows[lower + 1], index - lower));
  }
  return new TextEncoder().encode(output.join('\n') + '\n');
}

export async function exportBvh(sources: BvhExportSource[], { start, end, fps }: BvhExportRange) {
  const clock = exportClock(sources);
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start || end > clock.count) {
    throw new Error(`请选择 1 到 ${clock.count} 之间的有效帧范围。`);
  }
  if (fps !== undefined && (!Number.isFinite(fps) || fps <= 0 || fps > 1000)) {
    throw new Error('导出 FPS 必须大于 0 且不超过 1000。');
  }
  const startTime = Math.min(clock.duration, (start - 1) * clock.step);
  const endTime = end === clock.count ? clock.duration : (end - 1) * clock.step;
  const entries = [];
  const used = new Set<string>();
  for (const source of sources) {
    const base = source.file.name.split(/[\\/]/).pop()!.replace(/\.bvh$/i, '') || 'motion';
    let name = base + '.bvh';
    for (let i = 2; used.has(name.toLowerCase()); i++) name = base + '_' + i + '.bvh';
    used.add(name.toLowerCase());
    const data = await renderBvh(source, startTime, endTime, fps);
    entries.push({ name, data });
  }
  return entries.length === 1 ? entries[0] : { name: 'bvh_characters.zip', data: writeStoredZip(entries) };
}
