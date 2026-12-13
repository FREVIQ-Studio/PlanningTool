import type { RouteObject } from 'react-router';
import '../styles/chat/chat.css';
import { ChatPage } from '../chat/ChatPage';

// 메신저 경로 (설계 9.1)
export const chatRoutes: RouteObject[] = [
  { path: 'chat', element: <ChatPage mode="home" /> },
  { path: 'chat/c/:id', element: <ChatPage mode="channel" /> },
  { path: 'chat/threads', element: <ChatPage mode="threads" /> },
  { path: 'chat/mentions', element: <ChatPage mode="mentions" /> },
  { path: 'chat/search', element: <ChatPage mode="search" /> },
];
