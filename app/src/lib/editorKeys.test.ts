import { expect, it } from 'vitest';
import { editorSaveKey } from './editorKeys';

const k = (key: string, m: Partial<Record<'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey', boolean>> = {}) =>
  ({ key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...m });

it('Ctrl+S는 저장, Ctrl+Shift+S는 저장 후 확정 (v0.3.4)', () => {
  expect(editorSaveKey(k('s', { ctrlKey: true }))).toBe('save');
  expect(editorSaveKey(k('S', { ctrlKey: true, shiftKey: true }))).toBe('publish');
  expect(editorSaveKey(k('ㄴ', { ctrlKey: true }))).toBeNull();
  expect(editorSaveKey(k('s', { ctrlKey: true, altKey: true }))).toBeNull();
  expect(editorSaveKey(k('s'))).toBeNull();
});
