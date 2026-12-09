// 편집 화면 저장 단축키 (v0.3.4): Ctrl+S 저장, Ctrl+Shift+S 저장 후 확정.
// 이전에는 Ctrl+Shift+S도 그냥 저장이었다.
export type EditorKeyAction = 'save' | 'publish';

export function editorSaveKey(e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>): EditorKeyAction | null {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || e.key.toLowerCase() !== 's') return null;
  return e.shiftKey ? 'publish' : 'save';
}
