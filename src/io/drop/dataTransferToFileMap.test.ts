import { expect, it } from 'vitest';
import { dataTransferToFileMap } from './dataTransferToFileMap';

it('captures every drag entry before the browser revokes access', async () => {
  let readable = true;
  const names = ['one.pkl', 'two.npz', 'three.csv'];
  const items = names.map(name => ({
    webkitGetAsEntry: () => readable ? {
      name, fullPath: name, isFile: true, isDirectory: false,
      file: (resolve: (file: File) => void) => queueMicrotask(() => resolve(new File([], name))),
    } : null,
  }));
  const pending = dataTransferToFileMap({ items } as unknown as DataTransfer);
  readable = false;
  expect([...(await pending).keys()]).toEqual(names);
});
