import type { RouteObject } from 'react-router';
import '../styles/v3/v3.css';
import '../styles/v3/v040.css';
import { CalendarPage } from '../v3/CalendarPage';
import { MyTasksPage } from '../v3/MyTasks';
import { AdminTemplatesPage } from '../v3/AdminTemplatesPage';
import { BuildComparePage } from '../v040/BuildComparePage';
import { DraftsPage } from '../docs/DraftsPage';

export const v3Routes: RouteObject[] = [
  { path: 'calendar', element: <CalendarPage /> },
  { path: 'my-tasks', element: <MyTasksPage /> },
  { path: 'admin/templates', element: <AdminTemplatesPage /> },
  { path: 'drafts', element: <DraftsPage /> },
  { path: 'builds/:id/compare', element: <BuildComparePage /> },
];
