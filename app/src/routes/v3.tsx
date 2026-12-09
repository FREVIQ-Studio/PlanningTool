import type { RouteObject } from 'react-router';
import '../styles/v3/v3.css';
import '../styles/v3/v040.css';
import { CalendarPage } from '../v3/CalendarPage';
import { MyTasksPage } from '../v3/MyTasks';
import { AdminTemplatesPage } from '../v3/AdminTemplatesPage';

export const v3Routes: RouteObject[] = [
  { path: 'calendar', element: <CalendarPage /> },
  { path: 'my-tasks', element: <MyTasksPage /> },
  { path: 'admin/templates', element: <AdminTemplatesPage /> },
];
