// 설정 → 음성·비디오 자리. (A) 음성 작업은 이 배열에 칸을 넣는다. 예:
//   import { VoiceDeviceSettings } from '../../chat/VoiceSettings';
//   export const voiceSections: SettingsSection[] = [{ id: 'voice-devices', title: '입력·출력 장치', keywords: ['마이크', '스피커', '장치'], Component: VoiceDeviceSettings }];
// 배열이 비어 있으면 categories.tsx의 안내 문구를 보인다.
import type { SettingsSection } from '../registry';

export const voiceSections: SettingsSection[] = [];
