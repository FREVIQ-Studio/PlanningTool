import { CalendarDays, ClipboardCheck } from 'lucide-react';
import type { RailLink } from './types';

export const v3Nav: RailLink[] = [
  { to: '/my-tasks', label: '내 할 일', Icon: ClipboardCheck },
  { to: '/calendar', label: '캘린더', Icon: CalendarDays },
];
