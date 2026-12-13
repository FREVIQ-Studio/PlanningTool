import { createRoot } from 'react-dom/client';
import { createHashRouter, RouterProvider } from 'react-router';
import '../app/src/styles/tokens.css';
import { Studio } from '../app/src/ai-studio/core';
import './trial.css';
const router = createHashRouter([
  { path: '/studio-window/:panel', element: <Studio detached /> },
  { path: '*', element: <Studio /> },
]);
createRoot(document.getElementById('root')!).render(<RouterProvider router={router} />);
