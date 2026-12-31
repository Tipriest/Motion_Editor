import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { afterEach, expect, it, vi } from 'vitest';
import { AppController } from './App';

vi.mock('../viewer/SceneController');

const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
let app: AppController | undefined;
let dom: JSDOM;

function start(narrow = false) {
  dom = new JSDOM(html, { url: 'http://localhost/' });
  vi.stubGlobal('window', dom.window);
  vi.stubGlobal('document', dom.window.document);
  dom.window.HTMLDialogElement.prototype.close = vi.fn();
  vi.stubGlobal('fetch', () => new Promise(() => {}));
  dom.window.matchMedia = vi.fn().mockReturnValue({ matches: narrow });
  app = new AppController();
  return app;
}

afterEach(() => {
  app?.dispose();
  dom.window.close();
  vi.unstubAllGlobals();
});

it('opens only one tool at a time and keeps playback outside the inspector', () => {
  const controller = start() as unknown as { setEditingToolsEnabled(enabled: boolean): void };
  const tool = (name: string) => document.querySelector<HTMLButtonElement>(`[data-tool="${name}"]`)!;
  const visible = () => Array.from(document.querySelectorAll('.tool-page:not([hidden])'), node => node.id);
  expect(visible()).toEqual(['scene-tools']);
  expect(tool('joints').disabled).toBe(true);
  controller.setEditingToolsEnabled(true);
  for (const name of ['joints', 'pose', 'info']) {
    tool(name).click();
    expect(visible()).toEqual([tool(name).getAttribute('aria-controls')]);
    expect(document.querySelectorAll('#tool-rail [aria-expanded="true"]')).toHaveLength(1);
  }
  tool('info').click();
  expect(document.getElementById('inspector')!.hidden).toBe(true);
  expect(document.querySelector('#inspector #motion-play-btn')).toBeNull();
  expect(document.querySelector('#stage #viewer-canvas')).not.toBeNull();
  tool('pose').click();
  controller.setEditingToolsEnabled(false);
  expect(visible()).toEqual(['scene-tools']);
});

it('starts collapsed on small screens and can be closed with Escape', () => {
  start(true);
  const panel = document.getElementById('inspector')!;
  expect(panel.hidden).toBe(true);
  document.querySelector<HTMLButtonElement>('[data-tool="scene"]')!.click();
  expect(panel.hidden).toBe(false);
  panel.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  expect(panel.hidden).toBe(true);
});

it('enables BVH export and excludes hidden characters from the visible selection', async () => {
  const controller = start() as unknown as {
    currentMotionKind: string;
    bvhCharacters: { active: unknown; items: unknown[] };
    syncMotionControls(): void;
  };
  const button = document.querySelector<HTMLButtonElement>('#export-motion-btn')!;
  expect(button.disabled).toBe(true);
  const actor = (name: string, visible: boolean) => ({
    name, sourcePath: name, files: new Map([[name, new File([name], name)]]),
    sourceFrameTime: 0.5, frameCount: 3, fps: 2, visible, jointCount: 1, warnings: [],
  });
  const first = actor('first.bvh', true);
  controller.currentMotionKind = 'bvh';
  controller.bvhCharacters.active = first;
  controller.bvhCharacters.items.push(first, actor('hidden.bvh', false), actor('last.bvh', true));
  controller.syncMotionControls();
  expect(button.disabled).toBe(false);
  const dialog = document.querySelector<HTMLDialogElement>('#bvh-export-dialog')!;
  dialog.showModal = vi.fn();
  button.click();
  expect(dialog.showModal).toHaveBeenCalled();
  const scope = dialog.querySelector('select')!;
  expect(scope.value).toBe('active');
  scope.value = 'visible';
  scope.dispatchEvent(new dom.window.Event('change'));
  expect(dialog.querySelector('[role=status]')!.textContent).toContain('ZIP · 2 个 BVH');
  const download = vi.spyOn(dom.window.HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  dialog.querySelector('form')!.requestSubmit();
  await vi.waitFor(() => expect(download).toHaveBeenCalledOnce());
  expect(download.mock.contexts[0]).toMatchObject({ download: 'bvh_characters.zip' });
});
