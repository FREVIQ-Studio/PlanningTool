import systemFeature from './system-feature.md?raw';
import uiScreen from './ui-screen.md?raw';
import monster from './monster.md?raw';
import asset3d from './asset-3d.md?raw';
import balance from './balance.md?raw';

export const templateOptions = [
  { id: 'system-feature', label: '시스템 기능', kind: 'markdown', initialContent: () => systemFeature },
  { id: 'ui-screen', label: 'UI 화면', kind: 'markdown', initialContent: () => uiScreen },
  { id: 'monster', label: '몬스터/괴이 시트', kind: 'markdown', initialContent: () => monster },
  { id: 'asset-3d', label: '3D 리소스 발주', kind: 'markdown', initialContent: () => asset3d },
  { id: 'balance', label: '밸런스 수치', kind: 'markdown', initialContent: () => balance },
] as const;
