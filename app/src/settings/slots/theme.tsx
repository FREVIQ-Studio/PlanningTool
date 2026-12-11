// 설정 → 모양(테마) 자리. 테마 패널은 app/src/theme/ThemePanel.tsx(독립 컴포넌트)다.
import type { SettingsSection } from '../registry';
import { ThemePanel } from '../../theme/ThemePanel';

export const themeSections: SettingsSection[] = [{
  id: 'theme', title: '테마',
  keywords: ['테마', '색', '다크', '라이트', '어두운', '밝은', '강조색', '대비', '채도', '시스템', '고대비', '내 테마', '가져오기', '내보내기', 'theme'],
  Component: ThemePanel,
}];
