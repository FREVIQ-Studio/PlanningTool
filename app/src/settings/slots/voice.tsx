// 설정 → 음성·비디오. 음성 설정 패널은 app/src/voice/VoiceSettingsPanel.tsx(음성 화면의 톱니 대화상자와 같은 것)다.
import { Card } from '../../components/ui/index';
import { VoiceSettingsPanel } from '../../voice/VoiceSettingsPanel';
import type { SettingsSection } from '../registry';

function VoiceSettingsCard() {
  return <Card className="settings-voice"><VoiceSettingsPanel /></Card>;
}

export const voiceSections: SettingsSection[] = [{
  id: 'voice', title: '음성·비디오 설정',
  keywords: ['마이크', '스피커', '장치', '입력 음량', '출력 음량', '마이크 시험', '입력 감도', '푸시투톡', 'PTT', '음소거 단축키', '마이크 끄기', '헤드셋 끄기', '노이즈', '에코', '자동 음량', '입장 소리', '사람별 음량', '화면 공유'],
  Component: VoiceSettingsCard,
}];
