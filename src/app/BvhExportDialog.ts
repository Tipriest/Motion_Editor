import { exportBvh, exportClock, type BvhExportSource } from '../io/motion/BvhMotionExporter';
import type { BvhCharacter } from './BvhCharacterGroup';

export function showBvhExportDialog(active: BvhCharacter, items: BvhCharacter[]) {
  const dialog = document.querySelector<HTMLDialogElement>('#bvh-export-dialog')!;
  const form = dialog.querySelector('form')!;
  const scope = form.querySelector('select')!;
  const start = form.querySelector<HTMLInputElement>('[name=start]')!;
  const end = form.querySelector<HTMLInputElement>('[name=end]')!;
  const fps = form.querySelector<HTMLInputElement>('[name=fps]')!;
  const submit = form.querySelector<HTMLButtonElement>('[type=submit]')!;
  const cancel = form.querySelector<HTMLButtonElement>('[type=button]')!;
  const summary = form.querySelector<HTMLElement>('[role=status]')!;
  const error = form.querySelector<HTMLElement>('[role=alert]')!;
  const visible = items.filter(item => item.visible);
  let sources: BvhExportSource[] = [];

  form.reset();
  scope.options[0].textContent = '当前角色 · ' + active.name;
  scope.options[1].textContent = `全部可见角色（${visible.length}）`;
  scope.options[1].disabled = !visible.length;

  function showError(reason: unknown) {
    error.textContent = reason instanceof Error ? reason.message : String(reason);
    error.hidden = false;
  }

  function updateScope() {
    error.hidden = true;
    submit.disabled = true;
    const selected = scope.value === 'active' ? [active] : visible;
    try {
      sources = selected.map(item => {
        const file = item.files.get(item.sourcePath);
        if (!file) throw new Error(`找不到源文件 ${item.name}`);
        return { file, frameCount: item.frameCount, frameTime: item.sourceFrameTime };
      });
      const clock = exportClock(sources);
      start.value = '1';
      end.value = start.max = end.max = String(clock.count);
      const format = sources.length > 1 ? `ZIP · ${sources.length} 个 BVH` : 'BVH';
      summary.textContent = `${format} · 原始时间轴 ${clock.count} 帧 · ${Number((1 / clock.step).toFixed(3))} FPS`;
      submit.disabled = false;
    } catch (reason) {
      showError(reason);
    }
  }

  scope.onchange = updateScope;
  cancel.onclick = () => dialog.close();
  form.onsubmit = async event => {
    event.preventDefault();
    if (submit.disabled) return;
    error.hidden = true;
    submit.disabled = scope.disabled = cancel.disabled = true;
    dialog.oncancel = event => event.preventDefault();
    submit.textContent = '正在导出…';
    try {
      const { name, data } = await exportBvh(sources, {
        start: start.valueAsNumber, end: end.valueAsNumber,
        fps: fps.value ? fps.valueAsNumber : undefined,
      });
      const type = sources.length > 1 ? 'application/zip' : 'application/octet-stream';
      const url = URL.createObjectURL(new Blob([data.buffer as ArrayBuffer], { type }));
      const link = document.createElement('a');
      link.href = url;
      link.download = name;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      dialog.close();
    } catch (reason) {
      showError(reason);
    } finally {
      dialog.oncancel = null;
      submit.disabled = scope.disabled = cancel.disabled = false;
      submit.textContent = '导出';
    }
  };
  dialog.onclose = () => {
    // Release the source files and Three.js objects when the dialog closes.
    form.onsubmit = null;
    scope.onchange = null;
    cancel.onclick = null;
    dialog.onclose = null;
  };
  updateScope();
  dialog.showModal();
}
