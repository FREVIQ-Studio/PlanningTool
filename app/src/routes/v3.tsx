import type { RouteObject } from 'react-router';
import '../styles/v3/v3.css';
import { CalendarPage } from '../v3/CalendarPage';
import { MyTasksPage } from '../v3/MyTasks';

export const v3Routes: RouteObject[] = [
  { path: 'calendar', element: <CalendarPage /> },
  { path: 'my-tasks', element: <MyTasksPage /> },
];
