// 지금 붙어 있는 메신저 연결 하나. AuthProvider·관리 화면이 ChatProvider(→ AuthProvider)를 가져오지 않고 부르도록 따로 둔다
import { isTauri } from '../lib/native';
import type { ChatController } from './controller';
import { chat } from './transport';

let active: ChatController | null = null;

export function getActiveController(): ChatController | null {
  return active;
}

export function setActiveController(c: ChatController | null, only?: ChatController): void {
  if (only && active !== only) return;
  active = c;
}

/** 로그아웃·계정 전환·권한 회수 때 AuthProvider가 부른다(설계 5.5). 서버에 닿지 않아도 로컬 정리는 한다 */
export async function messengerSignOut(): Promise<void> {
  const c = active;
  active = null;
  if (c) await c.signOut();
  else if (isTauri) await chat.logout().catch(() => {});
}

/** 관리 동작(상태·역할·승인·AI 위임·능력·삭제·비밀번호 초기화) 뒤 명부를 바로 밀어 넣는다(설계 5.4-1).
 *  실패해도 관리 동작은 성공으로 두고 false를 돌려준다(화면이 경고를 보인다) */
export async function pushDirectory(): Promise<boolean> {
  if (!active) return true;
  try { await active.reverify(); return true; } catch { return false; }
}
