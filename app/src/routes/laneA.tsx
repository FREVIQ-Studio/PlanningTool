import type { RouteObject } from 'react-router';
import { NotificationsPage } from '../components/laneA/Notifications';

export const laneARoutes: RouteObject[] = [{ path: 'notifications', element: <NotificationsPage /> }];
