import { useEffect, useRef, type MouseEvent as ReactMouseEvent } from 'react';

/** 한 번 누르기(크게 보기)를 두 번 누르기(전체화면)와 가르는 시간 */
export const CLICK_MS = 250;

/** 한 번 누르기와 두 번 누르기를 가른다. 누르자마자 크기가 바뀌면 두 번째 누름이 다른 칸에 떨어져 전체화면이 되지 않는다 */
export function useClickOrDouble(onClick: (() => void) | undefined, onDouble: () => void) {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return {
    onClick: (e: ReactMouseEvent) => {
      clearTimeout(timer.current);
      if (e.detail > 1) return;
      // 키보드로 누른 것(detail 0)은 기다리지 않는다
      if (e.detail === 0) onClick?.();
      else timer.current = setTimeout(() => onClick?.(), CLICK_MS);
    },
    onDoubleClick: () => { clearTimeout(timer.current); onDouble(); },
  };
}
