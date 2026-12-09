// 저장하지 않은 편집이 열려 있는지 앱 전체에서 알 수 있게 한다(업데이트 설치·재시작 전 경고용).
import { useEffect, useId } from 'react';

const open = new Map<string, string>();

export function unsavedEdits(): string[] { return [...open.values()]; }

// 편집 화면에서 부른다. dirty인 동안만 목록에 올리고, 화면을 떠나면 지운다.
export function useUnsavedGuard(dirty: boolean, label: string) {
  const id = useId();
  useEffect(() => {
    if (!dirty) { open.delete(id); return; }
    open.set(id, label);
    return () => { open.delete(id); };
  }, [id, dirty, label]);
}
