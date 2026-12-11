import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, BookOpen, CalendarDays, CircleHelp, Clock3, FolderKanban, House, Layers3, LogOut, PanelLeftClose, PanelLeftOpen, Plus, RefreshCw, Search, Settings, Shield, UserRound } from 'lucide-react';
import { useAuth } from '../auth/AuthProvider';
import { useRefresh } from '../lib/queries';
import { rpc } from '../lib/api';
import { fmtDateTime, hasNewerVersion } from '../lib/format';
import { offlineState, onOfflineState } from '../lib/offline';
import { listenDeepLinks } from '../lib/native';
import { parseShareCode, targetPath } from '../lib/shareCode';
import { Sidebar } from './Sidebar';
import { TreeBadgeProvider } from './TreeBadgeProvider';
import { CommandPalette } from './CommandPalette';
import { HelpDialog } from './HelpDialog';
import { NavButtons, NavGestureListener, useNavHistory } from './NavGestures';
import { MouseGestureListener } from './MouseGestures';
import { comboLabel, getInputPrefs, matchesCombo, setInputPrefsUser, useInputPrefs } from '../lib/inputPrefs';
import { isEditingContext } from '../lib/navGestures';
import { useAsk, useToast } from './ui';
import { Avatar, Button, IconButton, Menu, PillTabs, ThemeToggle } from './ui/index';
import { laneANav, NotificationSlot, useTreeBadgeRenderer } from '../nav/laneA';
import { boardTab, laneBNav } from '../nav/laneB';
import { v3Nav } from '../nav/v3';
import { UpdateNotice } from '../v3/UpdateNotice';
import { DesktopNotifier } from '../v3/DesktopNotifier';
import { useDisciplineSync } from '../v3/disciplines';
import { useRealtimeSync } from '../lib/notificationReads';
import { markPrefetch, prefetchCurrentBuilds, prefetchDue } from '../lib/prefetch';
import { QuickBugListener } from '../v040/QuickBug';
import { CliLoginApproval } from '../v050/CliLoginApproval';
import { ChatProvider, useMessengerEnabled } from '../chat/ChatProvider';
import { chatTab, ChatShellEffects, ChatTabBadge } from '../nav/chat';
import logo from '../assets/logo.svg';

const areas: { to: string; label: string; Icon: typeof House; short: string; disabled?: boolean }[] = [
  { to: '/', label: '홈', Icon: House, short: '홈' },
  { to: '/builds', label: '빌드', Icon: Layers3, short: '빌드' },
  { to: '/docs', label: '기획서', Icon: BookOpen, short: '문서' },
  { to: boardTab.to, label: '보드', Icon: FolderKanban, short: '보드', disabled: !boardTab.enabled },
  { to: '/calendar', label: '캘린더', Icon: CalendarDays, short: '일정' },
  { to: '/history', label: '이력', Icon: Clock3, short: '이력' },
];

export function Layout() {
  const { profile, meta, isAdminRole, outdated, version, signOut, offline, sync, canEdit } = useAuth();
  const refresh = useRefresh();
  const nav = useNavigate();
  const location = useLocation();
  const toast = useToast();
  const ask = useAsk();
  const treeBadges = useTreeBadgeRenderer();
  const [palette, setPalette] = useState(false);
  const [help, setHelp] = useState(false);
  const navHistory = useNavHistory();
  const offlineSince = useSyncExternalStore(onOfflineState, offlineState);
  // 메신저가 켜진 워크스페이스에만 7번째 탭(설계 9.1)
  const messenger = useMessengerEnabled().enabled;
  const tabs: typeof areas = messenger ? [...areas, chatTab] : areas;
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(() => {
    try { return JSON.parse(localStorage.getItem('ui-panel') ?? '{}') ?? {}; } catch { return {}; }
  });
  const area = location.pathname.split('/')[1];
  const panel = area === 'builds' || area === 'items' ? 'builds' : area === 'docs' ? 'docs' : area === 'issues' ? 'board' : null;
  const panelOpen = !!panel && !collapsed[panel];
  const togglePanel = () => {
    if (!panel) return;
    const next = { ...collapsed, [panel]: panelOpen };
    setCollapsed(next);
    try { localStorage.setItem('ui-panel', JSON.stringify(next)); } catch { /* 현재 창에 적용 */ }
  };
  const badges = useQuery({
    queryKey: ['admin-badges'],
    enabled: isAdminRole,
    queryFn: () => rpc<{ pending_users: number; last_backup_at: string | null; signup_code_set: boolean }>('get_admin_badges'),
  });
  const pending = badges.data?.pending_users ?? 0;
  const backup = badges.data?.last_backup_at;
  const backupLate = badges.data && (!backup || Date.now() - Date.parse(backup) >= 3 * 86_400_000);
  const usage = sync?.usage_level;
  // 위쪽 빠른 도구(0.6.2): 알림함 화면은 위쪽 종(알림) 단추의 "전체 알림 보기"로 간다
  const quickLinks = [...laneANav.filter((l) => l.to !== '/notifications'), ...v3Nav.slice(0, 1), ...laneBNav];

  // 제스처·단축키 설정은 사용자별로 이 PC에 저장한다 (v0.3.4)
  useLayoutEffect(() => { setInputPrefsUser(profile?.id ?? null); }, [profile?.id]);
  const inputPrefs = useInputPrefs();
  const paletteHint = inputPrefs.keysEnabled.palette && inputPrefs.keys.palette[0] ? comboLabel(inputPrefs.keys.palette[0]) : '';

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      const p = getInputPrefs();
      if (p.keysEnabled.palette && matchesCombo(event, p.keys.palette)) {
        event.preventDefault();
        setPalette(true);
      } else if (p.tabKeys && event.ctrlKey && !event.altKey && !event.shiftKey && /^[1-7]$/.test(event.key)) {
        const tab: { to: string; disabled?: boolean } | undefined = tabsRef.current[Number(event.key) - 1];
        if (!tab) return;
        event.preventDefault();
        if (!tab.disabled) nav(tab.to);
      } else if (p.keysEnabled.refresh && matchesCombo(event, p.keys.refresh)) {
        event.preventDefault();
        void refresh();
      } else if (p.keysEnabled.help && matchesCombo(event, p.keys.help)) {
        // 글자 하나(예: ?)는 입력칸에서 그대로 입력한다
        const plain = !event.ctrlKey && !event.altKey && !event.metaKey && event.key.length === 1;
        if (plain && isEditingContext(event.target)) return;
        if (event.defaultPrevented || document.querySelector('dialog[open]')) return;
        event.preventDefault();
        setHelp(true);
      } else if (event.key === 'F5') {
        // 새로 고침 키를 바꾸거나 꺼도 WebView 전체 새로 고침은 막는다(편집 내용 보호)
        event.preventDefault();
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [nav, refresh]);

  useEffect(() => {
    let stop: (() => void) | undefined;
    let gone = false;
    listenDeepLinks((code) => {
      const target = parseShareCode(code);
      if (target) nav(targetPath(target)); else toast(`열 수 없는 코드입니다: ${code}`, 'err');
    }).then((unsubscribe) => { if (gone) unsubscribe?.(); else stop = unsubscribe; }).catch(() => {});
    return () => { gone = true; stop?.(); };
  }, [nav, toast]);

  const confirmSignOut = async () => {
    const uid = profile?.id;
    let drafts = 0;
    try {
      for (let i = 0; i < localStorage.length; i++) if (localStorage.key(i)?.startsWith(`draft:${uid}:`)) drafts++;
    } catch { /* 저장소가 없으면 건너뛴다 */ }
    if (drafts && !await ask({ title: '로그아웃', message: `저장하지 않은 편집 임시 내용이 ${drafts}건 있습니다. 다시 로그인하면 편집 화면에서 불러올 수 있습니다.`, confirm: '로그아웃' })) return;
    await signOut();
  };

  // 관리자가 정한 직군 이름·순서를 기존 표(DISCIPLINE)에 반영한다 (v0.3)
  useDisciplineSync(!!profile);
  // 새 알림·변경을 Realtime으로 바로 받고, 안 읽은 개수를 트레이·작업 표시줄에도 보인다 (v0.3.4)
  useRealtimeSync(profile?.id ?? null, !!profile && !offline);
  // 작업 표시줄 배지는 ChatShellEffects가 메신저 멘션·DM 수를 더해 보인다
  // 현재 빌드의 확정본을 12시간에 한 번 오프라인 캐시에 미리 받는다 (v0.4.0)
  const qc = useQueryClient();
  const synced = !!sync;
  useEffect(() => {
    const uid = profile?.id;
    if (!uid || offline || !synced || !prefetchDue(uid)) return;
    const timer = setTimeout(() => { markPrefetch(uid); void prefetchCurrentBuilds(qc).catch(() => {}); }, 15_000);
    return () => clearTimeout(timer);
  }, [profile?.id, offline, synced, qc]);

  return <ChatProvider><div className="shell">
    <header className="shell-topbar">
      <NavButtons {...navHistory} />
      <NavLink to="/" className="brand"><img src={logo} alt="" /><span>{meta?.workspace_name ?? 'Folio'}</span></NavLink>
      <PillTabs label="주요 화면">
        {tabs.map(({ to, label, short, Icon, disabled }, index) => disabled
          ? <span key={to} className="shell-tab" aria-disabled="true" title="보드 준비 중"><Icon size={15} /><span>{label}</span></span>
          : <NavLink to={to} key={to} end={to === '/'} className="shell-tab" aria-keyshortcuts={`Control+${index + 1}`} title={label}>
              <Icon size={15} /><span className="shell-tab-label">{label}</span><span className="shell-tab-short">{short}</span>
              {to === chatTab.to && <ChatTabBadge />}
            </NavLink>)}
      </PillTabs>
      <Menu label="화면 더보기"><div className="shell-mobile-tabs">{tabs.filter((a) => !a.disabled).map(({ to, label }) => <NavLink key={to} to={to}>{label}</NavLink>)}
        <hr />
        {canEdit && <NavLink to="/docs?create=1">새 기획서</NavLink>}
        <NavLink to="/unassigned">미배정</NavLink>
        {quickLinks.map(({ to, label }) => <NavLink key={to} to={to}>{label}</NavLink>)}
      </div></Menu>
      <div className="shell-top-tools">
        {/* 0.6.2: 왼쪽 빠른 도구 줄을 없애고 위쪽에 둔다. 검색·알림함은 위쪽에 이미 있다(알림 → 전체 알림 보기) */}
        <nav className="shell-quick" aria-label="빠른 도구">
          {panel && <IconButton label={panelOpen ? '계층 패널 접기' : '계층 패널 열기'} aria-expanded={panelOpen} onClick={togglePanel}>
            {panelOpen ? <PanelLeftClose size={17} /> : <PanelLeftOpen size={17} />}
          </IconButton>}
          {canEdit && <NavLink to="/docs?create=1" aria-label="새 기획서" title="새 기획서"><Plus size={18} /></NavLink>}
          <NavLink to="/unassigned" aria-label="미배정" title="미배정"><Archive size={17} /></NavLink>
          {quickLinks.map(({ to, label, Icon }) => <NavLink key={to} to={to} aria-label={label} title={label}><Icon size={17} /></NavLink>)}
        </nav>
        <Button className="shell-search" onClick={() => setPalette(true)}><Search size={16} /><span>검색</span>{paletteHint && <kbd>{paletteHint}</kbd>}</Button>
        <IconButton label="새로 고침 (F5)" onClick={() => void refresh()}><RefreshCw size={17} /></IconButton>
        <IconButton label="단축키와 제스처 (?)" onClick={() => setHelp(true)}><CircleHelp size={18} /></IconButton>
        <ThemeToggle />
        <NotificationSlot unread={sync?.unread_notifications ?? 0} />
        {/* 프로필은 오른쪽 위 한 곳에만 둔다(v0.3.4). 누르면 내 프로필·설정·관리·로그아웃 */}
        <Menu label={`${profile?.display_name ?? '사용자'} 메뉴`} trigger={<span className="shell-profile-trigger"><Avatar name={profile?.display_name ?? ''} />{pending > 0 && <span className="shell-profile-dot" aria-hidden="true" />}</span>}>
          <div className="shell-profile-head"><strong>{profile?.display_name ?? '사용자'}</strong></div>
          <NavLink to="/me"><UserRound size={15} /> 내 프로필</NavLink>
          <NavLink to="/settings"><Settings size={15} /> 설정</NavLink>
          {isAdminRole && <>
            <hr />
            <NavLink to="/admin/users"><Shield size={15} /> 사용자 관리{pending ? ` (${pending})` : ''}</NavLink>
            <NavLink to="/admin/templates">템플릿·직군</NavLink>
            <NavLink to="/admin/ops">운영</NavLink>
          </>}
          <hr />
          <Button onClick={confirmSignOut}><LogOut size={15} /> 로그아웃</Button>
        </Menu>
      </div>
    </header>
    <div className="shell-warnings">
      <UpdateNotice />
      <DesktopNotifier />
      <CliLoginApproval />
      {(offline || offlineSince !== null) && <div className="banner warn" role="status">
        {offlineSince ? `오프라인 · ${fmtDateTime(new Date(offlineSince).toISOString())} 기준` : '오프라인 · 인터넷 연결을 확인하세요.'}
        <span>저장된 자료를 읽을 수 있습니다. 인터넷 연결이 정상이라면 서버 상태를 확인하세요.</span>
      </div>}
      {outdated && <div className="banner err" role="status">최소 앱 버전 {meta?.min_app_version}이 필요합니다. 현재 버전 {version}에서는 읽기만 가능합니다. {meta?.download_note}</div>}
      {isAdminRole && pending > 0 && <div className="banner info">승인 대기 {pending}명 <NavLink to="/admin/users">사용자 관리</NavLink></div>}
      {isAdminRole && backupLate && <div className="banner warn">최근 3일 동안 전체 백업 기록이 없습니다. <NavLink to="/admin/ops">운영</NavLink></div>}
      {usage && usage !== 'ok' && (isAdminRole || usage !== 'notice') && <div className="banner warn">사용량 {usage === 'danger' ? '위험 · 관리자만 쓸 수 있습니다.' : usage === 'limit' ? '제한 · 새 첨부 업로드가 제한됩니다.' : '주의 · 남은 공간을 확인하세요.'}</div>}
    </div>
    <div className={`shell-body${panelOpen ? ' shell-with-panel' : ''}`}>
      {panelOpen && <TreeBadgeProvider render={treeBadges}><Sidebar /></TreeBadgeProvider>}
      <main className="content"><Outlet context={{ openSearch: () => setPalette(true) }} /></main>
    </div>
    <footer className="shell-statusbar">앱 {version}{meta && hasNewerVersion(version, meta.latest_app_version) ? ` · 최신 ${meta.latest_app_version}` : ''}</footer>
    {palette && <CommandPalette onClose={() => setPalette(false)} />}
    <QuickBugListener />
    {help && <HelpDialog onClose={() => setHelp(false)} />}
    <NavGestureListener go={navHistory.go} />
    <MouseGestureListener back={() => navHistory.go('back')} forward={() => navHistory.go('forward')}
      refresh={() => void refresh()} palette={() => setPalette(true)} home={() => nav('/')} />
    <ChatShellEffects unread={sync?.unread_notifications} />
  </div></ChatProvider>;
}
