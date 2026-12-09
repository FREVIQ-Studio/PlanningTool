import { ListTodo } from 'lucide-react';
import type { RailLink } from './types';

export const laneBNav: RailLink[] = [
  { to: '/issues?assignee=me', label: '내 이슈', Icon: ListTodo },
];
export const boardTab: { to: string; enabled: boolean } = { to: '/issues', enabled: true };
