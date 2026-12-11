// 설정 → 모양(테마) 자리. (E) 테마 작업은 이 배열에 칸을 넣는다. 예:
//   import { ThemePanel } from '../../theme/ThemePanel';
//   export const themeSections: SettingsSection[] = [{ id: 'theme', title: '테마', keywords: ['테마', '색', '다크', '라이트'], Component: ThemePanel }];
// 배열이 비어 있으면 categories.tsx의 안내 문구를 보인다.
import type { SettingsSection } from '../registry';

export const themeSections: SettingsSection[] = [];
