import { createContext, useContext, type ReactNode } from 'react';

export type TreeBadge = (kind: 'build' | 'category' | 'item' | 'document', id: number) => ReactNode;
const TreeBadges = createContext<TreeBadge>(() => null);

export function TreeBadgeProvider({ render, children }: { render?: TreeBadge; children: ReactNode }) {
  return <TreeBadges.Provider value={render ?? (() => null)}>{children}</TreeBadges.Provider>;
}

export function TreeBadgeSlot({ kind, id }: { kind: Parameters<TreeBadge>[0]; id: number }) {
  return useContext(TreeBadges)(kind, id);
}
