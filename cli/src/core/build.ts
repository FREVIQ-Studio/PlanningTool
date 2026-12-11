// 빌드에 따라 달라지는 값. 앱 설치 파일의 pt.exe(scripts/build-cli-sea.mjs)만 __PT_DEFAULT_SERVER__를 정의한다.
// 저장소 개발 빌드(npm run cli:build)와 테스트에서는 정의되지 않아 null이다.
import { isLocalUrl } from './config';
import type { ServerEndpoint } from './http';

/** 서버 모드 앱(VITE_APP_BACKEND=server)이면 endpoint(서버 PC의 연결 정보, 공개 값)도 들어 있다 */
export interface DefaultServer { url: string; key: string; endpoint?: ServerEndpoint }

declare const __PT_DEFAULT_SERVER__: DefaultServer | null | undefined;

// 시험: PT_TEST_DEFAULT_SERVER(JSON)는 로컬 서버(127.0.0.1·localhost)일 때만 받는다.
export function bundledServer(): DefaultServer | null {
  if (process.env.PT_TEST_DEFAULT_SERVER) {
    try {
      const s = JSON.parse(process.env.PT_TEST_DEFAULT_SERVER) as DefaultServer;
      return isLocalUrl(s.url) ? s : null;
    } catch { return null; }
  }
  return typeof __PT_DEFAULT_SERVER__ === 'object' && __PT_DEFAULT_SERVER__ ? __PT_DEFAULT_SERVER__ : null;
}
