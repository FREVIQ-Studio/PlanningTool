import { useEffect, useState } from 'react';

export type BlockModule = typeof import('./blockModule');

let pending: Promise<BlockModule> | null = null;
export function loadBlockModule(): Promise<BlockModule> {
  pending ??= import('./blockModule').catch((e) => { pending = null; throw e; });
  return pending;
}

// null: 불러오는 중, 'failed': 실패(마크다운 편집으로 대신한다)
export function useBlockModule(): BlockModule | 'failed' | null {
  const [mod, setMod] = useState<BlockModule | 'failed' | null>(null);
  useEffect(() => {
    let alive = true;
    loadBlockModule().then((m) => { if (alive) setMod(m); }, () => { if (alive) setMod('failed'); });
    return () => { alive = false; };
  }, []);
  return mod;
}
