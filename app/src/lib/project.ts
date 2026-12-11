import { backend, serverOrigin } from './backend';

// 서버 모드(VITE_APP_BACKEND=server)는 빌드에 넣은 서버 주소, cloud는 Supabase 프로젝트 주소
export const projectUrl = backend === 'server' ? serverOrigin : (import.meta.env.VITE_SUPABASE_URL as string | undefined);
// 오프라인 저장 범위 이름. 서버 모드는 고정값이다(연결 정보·같은 망 주소가 바뀌어도 흔들리지 않게)
export const projectScope = backend === 'server' ? 'folio-server' : projectUrl ? new URL(projectUrl).host : 'local';
