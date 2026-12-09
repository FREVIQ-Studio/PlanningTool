// 단축키·제스처 도움말. 상단 ? 버튼, ? 키, F1로 연다.
import { Dialog } from './ui/index';

export const SHORTCUT_GROUPS: { title: string; rows: [keys: string, what: string][] }[] = [
  {
    title: '화면 이동',
    rows: [
      ['Alt + ← / Alt + →', '뒤로 / 앞으로 (편집 중인 입력칸·편집기·캔버스에서는 동작하지 않음)'],
      ['마우스 뒤로 / 앞으로 버튼', '뒤로 / 앞으로'],
      ['터치패드 두 손가락 오른쪽 / 왼쪽 스와이프', '뒤로 / 앞으로 (가로 스크롤 영역·편집기·캔버스 위에서는 동작하지 않음)'],
      ['상단 ← → 버튼', '뒤로 / 앞으로 (더 갈 곳이 없으면 흐리게 표시)'],
      ['Ctrl + 1 ~ 6', '홈 · 빌드 · 기획서 · 보드 · 캘린더 · 이력'],
    ],
  },
  {
    title: '일반',
    rows: [
      ['Ctrl + K', '검색 · 공유 코드로 열기'],
      ['F5', '새로 고침'],
      ['Esc', '열린 창 · 메뉴 · 알림 · 검색 닫기'],
      ['? 또는 F1', '이 도움말'],
    ],
  },
  {
    title: '편집',
    rows: [
      ['/', '블록 편집기에서 블록 메뉴 열기'],
      ['Ctrl + Enter', '사유 입력 창에서 확인'],
    ],
  },
];

export function HelpDialog({ onClose }: { onClose: () => void }) {
  return <Dialog title="단축키와 제스처" onClose={onClose} wide>
    <p className="shell-help-note">저장하지 않은 편집이 있으면 화면을 옮기기 전에 경고합니다.</p>
    {SHORTCUT_GROUPS.map((group) => <section key={group.title} className="shell-help-group">
      <h4>{group.title}</h4>
      <table className="table shell-help-table"><tbody>
        {group.rows.map(([keys, what]) => <tr key={keys}><th scope="row"><kbd>{keys}</kbd></th><td>{what}</td></tr>)}
      </tbody></table>
    </section>)}
  </Dialog>;
}
