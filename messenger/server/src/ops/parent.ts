// 0단계 결과 4: WinSW 감싸개가 강제 종료되면 Node 자식이 고아로 남는다. serve --exit-with-parent가 이것으로 멈춘다.
/** 부모 프로세스가 사라지면 부른다. Windows에서는 PID 재사용이 있으므로 ppid 변화도 함께 본다 */
export function watchParent(ppid: number, onGone: () => void, everyMs = 5000, alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}): NodeJS.Timeout {
  const t = setInterval(() => {
    if (process.ppid !== ppid || !alive(ppid)) {
      clearInterval(t);
      onGone();
    }
  }, everyMs);
  t.unref();
  return t;
}
