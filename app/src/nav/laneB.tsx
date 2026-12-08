import { CheckSquare } from 'lucide-react';
import type { RailLink } from './types';

export const laneBNav: RailLink[] = [
  { to: '/issues?assignee=me', label: '내 할 일', Icon: CheckSquare },
];
export const boardTab: { to: string; enabled: boolean } = { to: '/issues', enabled: true };
