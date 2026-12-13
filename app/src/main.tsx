import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createHashRouter, RouterProvider } from 'react-router';
import { App } from './App';
import { AuthProvider } from './auth/AuthProvider';
import { AskProvider, ToastProvider } from './components/ui';
import { startDeepLinks } from './lib/native';
import './styles.css';
import { initTheme } from './components/ui/index';
import { startAppZoom } from './v054/zoom';
import { backend, ensureRelay } from './lib/backend';
import { initWhatsNew } from './whatsnew/seen';

// 처음 설치인지 업데이트인지는 다른 코드가 저장소에 쓰기 전에 본다(새로운 기능 창)
initWhatsNew();
initTheme();
// 화면 배율(Ctrl+휠, Ctrl+=/-/0)은 로그인 전부터 (v0.5.4)
startAppZoom();

// 딥링크는 로그인 전부터 듣는다 (로그인 뒤 화면이 받아 연다)
startDeepLinks().catch(() => {});

const qc = new QueryClient({
  defaultOptions: { queries: { retry: 1, networkMode: 'always', refetchOnWindowFocus: false, staleTime: 15_000 } },
});

// 데이터 라우터(useBlocker로 저장 안 한 편집을 지킴) 안에서 App이 경로를 나눈다
const router = createHashRouter([{ path: '*', element: <App /> }]);

// 서버 모드: 첫 화면 전에 로컬 중계를 띄운다(실시간 WebSocket 주소를 동기로 정해야 한다). 실패해도 화면은 띄운다
const ready = backend === 'server' ? ensureRelay().catch(() => undefined) : Promise.resolve();

void ready.then(() => createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={qc}>
      <ToastProvider>
        <AskProvider>
          <AuthProvider>
            <RouterProvider router={router} />
          </AuthProvider>
        </AskProvider>
      </ToastProvider>
    </QueryClientProvider>
  </StrictMode>,
));
