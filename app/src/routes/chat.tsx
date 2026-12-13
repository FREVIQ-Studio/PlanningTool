import type { RouteObject } from 'react-router';
import '../styles/chat/chat.css';
import '../styles/chat/voice-chat.css';
import '../styles/chat/pins.css';
import { ChatPage } from '../chat/ChatPage';
import { MessageLinkPage } from '../chat/MessageLinkPage';

// 메신저 경로 (설계 9.1)
export const chatRoutes: RouteObject[] = [
  { path: 'chat', element: <ChatPage mode="home" /> },
  { path: 'chat/c/:id', element: <ChatPage mode="channel" /> },
  { path: 'chat/m/:id', element: <MessageLinkPage /> },
  { path: 'chat/threads', element: <ChatPage mode="threads" /> },
  { path: 'chat/saved', element: <ChatPage mode="saved" /> },
  { path: 'chat/mentions', element: <ChatPage mode="mentions" /> },
  { path: 'chat/search', element: <ChatPage mode="search" /> },
];
