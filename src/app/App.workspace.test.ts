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
