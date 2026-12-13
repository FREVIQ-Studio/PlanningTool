import type { RouteObject } from 'react-router';
import '../styles/laneB/laneB.css';
import '../canvas/registerLaneBSlots';
import { IssuesBoardPage } from '../issues/IssuesBoardPage';
import { SideBySidePage } from '../docs/SideBySidePage';

export const laneBRoutes: RouteObject[] = [
  { path: 'docs/side', element: <SideBySidePage /> },
  { path: 'issues', element: <IssuesBoardPage /> },
  { path: 'issues/:id', element: <IssuesBoardPage /> },
  { path: 'builds/:id/board', element: <IssuesBoardPage routeBuildMode /> },
];
