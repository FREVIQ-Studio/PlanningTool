// 설정창 기본 카테고리(0.7.1, Orca 142). 옛 한 페이지 설정과 내 프로필의 칸을 모두 여기로 옮겼다.
import { AIConnections } from './AIConnections';
import { Sparkles } from 'lucide-react';
import { Link } from 'react-router';
import { Bell, Info, Keyboard, MessagesSquare, Mic, Palette, Shield, UserRound, IdCard } from 'lucide-react';
import { Card } from '../components/ui/index';
import { isTauri } from '../lib/native';
import { useMessengerEnabled } from '../chat/ChatProvider';
import { ChatNotificationSettings } from '../chat/ChatSettings';
import { AccountInfoSettings, DisplayNameSettings, PasswordSettings } from '../pages/MePage';
import { AutostartSetting, DesktopNotificationSettings } from '../v3/DesktopNotifier';
import { DigestSettings, GateSettings } from '../notify/GateSettings';
import { OfflinePrefetchCard } from '../v040/OfflinePrefetchCard';
import { CliSettings } from '../v050/CliSettings';
import type { SettingsCategory } from './registry';
import { themeSections } from './slots/theme';
import { voiceSections } from './slots/voice';
import { InputSettings, UpdateSettings } from './AppSettings';

function MessengerUnavailable() {
  const { enabled } = useMessengerEnabled();
  if (isTauri && enabled) return null;
  return <Card><p className="muted small">{isTauri ? '메신저가 꺼져 있습니다. 관리자가 운영 화면에서 켜면 여기서 메신저 알림을 바꿀 수 있습니다.' : '메신저 설정은 설치한 앱에서만 바꿀 수 있습니다.'}</p></Card>;
}

function StartupSettings() {
  if (!isTauri) return null;
  return <Card className="settings-startup"><h3>시작</h3><AutostartSetting /></Card>;
}

function AdminLinks() {
  return <Card className="settings-admin">
    <h3><Shield size={16} /> 관리 화면</h3>
    <p className="small muted">관리자 역할에게만 보입니다. 각 화면에서 바꿉니다.</p>
    <ul className="settings-admin-links">
      <li><Link to="/admin/users">사용자 관리</Link> <small className="muted">가입 승인, 역할·직군</small></li>
      <li><Link to="/admin/templates">템플릿·직군</Link> <small className="muted">기획서 템플릿, 직군 목록</small></li>
      <li><Link to="/admin/ops">운영</Link> <small className="muted">백업, 최소 앱 버전, 메신저 서버</small></li>
    </ul>
  </Card>;
}

export const CORE_CATEGORIES: SettingsCategory[] = [
  { id:'ai', label:'AI 연결', group:'app', order:15, Icon:Sparkles,
    sections:[{id:'providers',title:'AI 연결',keywords:['Claude','Codex','Gemini','API 키','모델','로그인','Qwen'],Component:AIConnections}] },
  {
    id: 'account', label: '내 계정', group: 'user', order: 10, Icon: IdCard, keywords: ['계정', 'account'],
    sections: [
      { id: 'info', title: '계정 정보', keywords: ['이메일', '역할', '직군', '내 정보'], Component: AccountInfoSettings, order: 10 },
      { id: 'password', title: '비밀번호 변경', keywords: ['비밀번호', '암호', 'password'], Component: PasswordSettings, order: 20 },
    ],
  },
  {
    id: 'profile', label: '프로필', group: 'user', order: 20, Icon: UserRound, keywords: ['프로필', '내 프로필', 'profile'],
    sections: [{ id: 'name', title: '표시 이름', keywords: ['이름', '닉네임', '표시 이름'], Component: DisplayNameSettings }],
  },
  {
    id: 'theme', label: '모양', group: 'app', order: 10, Icon: Palette, keywords: ['테마', '모양', '다크', '라이트', '색', 'theme'],
    sections: themeSections,
    placeholder: <p className="muted small">밝은·어두운 테마는 위쪽 막대의 해·달 단추로 바꿉니다. 테마 설정은 다음 업데이트에서 이곳에 들어옵니다.</p>,
  },
  {
    id: 'notifications', label: '알림', group: 'app', order: 20, Icon: Bell, keywords: ['알림', 'notification'],
    sections: [{ id: 'desktop', title: '데스크톱 알림', keywords: ['알림 창', '알림 종류', '알림 소리', '소리', '알림 창 모양', '알림 창 색', '화이트', '다크', '테스트 알림', 'Windows'], Component: DesktopNotificationSettings, order: 10 },
      { id: 'gate', title: '알림 멈추기', keywords: ['화면 공유', '공유 중', '알림 끄기', '방해', '조용한 시간', '시간대', '요일', '멘션', '전화'], Component: GateSettings, order: 20 },
      { id: 'digest', title: '하루 요약', keywords: ['마감', '오늘 마감', '지남', '검토 대기', '아침'], Component: DigestSettings, order: 30 }],
  },
  {
    id: 'voice', label: '음성·비디오', group: 'app', order: 30, Icon: Mic, keywords: ['음성', '비디오', '마이크', '스피커', '통화', 'voice'],
    sections: voiceSections,
    placeholder: <p className="muted small">음성 채널은 메신저에서 음성 채널을 눌러 들어갑니다. 마이크·스피커 설정은 다음 업데이트에서 이곳에 들어옵니다.</p>,
  },
  {
    id: 'messenger', label: '메신저', group: 'app', order: 40, Icon: MessagesSquare, keywords: ['메신저', '채팅', 'chat'],
    sections: [
      { id: 'notify', title: '메신저 알림', keywords: ['DM', '멘션', '스레드', '답글', '같은 망 주소', 'LAN', '내부 주소'], Component: ChatNotificationSettings },
      { id: 'unavailable', title: '메신저 사용 안내', Component: MessengerUnavailable, order: 200 },
    ],
  },
  {
    id: 'input', label: '단축키·제스처', group: 'app', order: 50, Icon: Keyboard, keywords: ['단축키', '키보드', '제스처', '마우스', 'shortcut'],
    sections: [{ id: 'input', title: '제스처·단축키', keywords: ['마우스 제스처', '뒤로', '앞으로', '스와이프', '터치패드', 'Ctrl', '기본값 복원'], Component: InputSettings }],
  },
  {
    id: 'advanced', label: '고급·정보', group: 'app', order: 90, Icon: Info, keywords: ['고급', '정보', '버전', 'about'],
    sections: [
      { id: 'update', title: '앱 버전', keywords: ['버전', '업데이트', 'update', '패치 내역', '새로운 기능'], Component: UpdateSettings, order: 10 },
      { id: 'startup', title: '시작', keywords: ['자동 실행', 'Windows 시작', '트레이', '시작 프로그램'], Component: StartupSettings, order: 20 },
      { id: 'offline', title: '오프라인 미리 받기', keywords: ['오프라인', '캐시', '미리 받기'], Component: OfflinePrefetchCard, order: 30 },
      { id: 'cli', title: 'AI CLI', keywords: ['CLI', 'AI', '명령줄', '터미널'], Component: CliSettings, order: 40 },
    ],
  },
  {
    id: 'admin', label: '관리', group: 'admin', order: 10, Icon: Shield, keywords: ['관리', '관리자', 'admin'],
    sections: [{ id: 'links', title: '관리 화면', keywords: ['사용자 관리', '승인', '템플릿', '직군', '운영', '백업'], Component: AdminLinks }],
  },
];
