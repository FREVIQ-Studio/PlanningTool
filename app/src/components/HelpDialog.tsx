// 단축키·제스처 도움말. 상단 ? 버튼, ? 키, F1로 연다. 설정에서 바꾼 키·제스처를 그대로 보여 준다.
import { Link, useInRouterContext } from 'react-router';
import { Dialog } from './ui/index';
import { DEFAULT_INPUT_PREFS, shortcutGroups, useInputPrefs } from '../lib/inputPrefs';

// 목록은 설정(제스처·단축키)과 같은 출처에서 만든다 (v0.3.4)
export const SHORTCUT_GROUPS = shortcutGroups(DEFAULT_INPUT_PREFS);

export function HelpDialog({ onClose }: { onClose: () => void }) {
  const groups = shortcutGroups(useInputPrefs());
  const routed = useInRouterContext();
  return <Dialog title="단축키와 제스처" onClose={onClose} wide>
    <p className="shell-help-note">저장하지 않은 편집이 있으면 화면을 옮기기 전에 경고합니다. {routed && <Link to="/settings?c=input" onClick={onClose}>설정에서 바꾸기</Link>}</p>
    {groups.map((group) => <section key={group.title} className="shell-help-group">
      <h4>{group.title}</h4>
      <table className="table shell-help-table"><tbody>
        {group.rows.map(([keys, what]) => <tr key={keys}><th scope="row"><kbd>{keys}</kbd></th><td>{what}</td></tr>)}
      </tbody></table>
    </section>)}
  </Dialog>;
}
