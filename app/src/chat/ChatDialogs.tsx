// 채널 찾아보기·만들기, 새 DM (설계 9.1).
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { Dialog, Button } from '../components/ui/index';
import { useToast } from '../components/ui';
import { filterMentionables } from '../v3/Mention';
import { ChannelName, type ChannelMode, type ChannelView } from './protocol';
import type { ChatController } from './controller';
import type { ChatData } from './store';
import { errorReason, errorText } from './transport';

export function BrowseDialog({ ctl, onClose, onCreate }: { ctl: ChatController; onClose: () => void; onCreate?: () => void }) {
  const nav = useNavigate();
  const toast = useToast();
  const [list, setList] = useState<ChannelView[] | null>(null);
  const [q, setQ] = useState('');
  useEffect(() => {
    ctl.browse().then((r) => setList(r.channels.filter((c) => c.kind === 'public' && !c.archived_at))).catch((e) => { toast(errorText(e), 'err'); setList([]); });
  }, [ctl, toast]);
  const shown = (list ?? []).filter((c) => !q || (c.name ?? '').toLowerCase().includes(q.toLowerCase()) || c.topic.toLowerCase().includes(q.toLowerCase()));
  const open = async (c: ChannelView) => {
    try {
      if (!c.me) await ctl.join(c.id);
      onClose();
      nav(`/chat/c/${c.id}`);
    } catch (e) { toast(errorText(e), 'err'); }
  };
  return <Dialog title="채널 찾아보기" onClose={onClose} wide footer={onCreate && <Button variant="primary" onClick={() => { onClose(); onCreate(); }}>새 채널 만들기</Button>}>
    <input className="chat-input" placeholder="채널 이름·주제로 찾기" value={q} onChange={(e) => setQ(e.target.value)} aria-label="채널 찾기" autoFocus />
    {list === null ? <p className="muted">불러오는 중…</p> : !shown.length ? <p className="muted">공개 채널이 없습니다.</p>
      : <ul className="chat-browse">{shown.map((c) => <li key={c.id}>
        <div><strong>{c.mode === 'voice' ? '🔊 ' : c.mode === 'forum' ? '🗂 ' : '#'}{c.name}</strong> <span className="muted small">구성원 {c.member_count}</span>{c.topic && <div className="muted small">{c.topic}</div>}</div>
        <Button onClick={() => void open(c)}>{c.me ? '열기' : '참여'}</Button>
      </li>)}</ul>}
  </Dialog>;
}

function PeoplePicker({ data, value, onChange, max }: { data: ChatData; value: string[]; onChange: (v: string[]) => void; max: number }) {
  const [q, setQ] = useState('');
  const people = useMemo(() => Object.values(data.users).filter((u) => !u.deleted && u.status === 'active' && u.id !== data.me?.id)
    .map((u) => ({ id: u.id, display_name: u.display_name, is_ai: u.is_ai })), [data.users, data.me?.id]);
  const hits = filterMentionables(people.filter((p) => !value.includes(p.id)), q, 8);
  return <div className="chat-people">
    <div className="chat-people-picked">{value.map((id) => <button key={id} type="button" className="chat-pill" onClick={() => onChange(value.filter((x) => x !== id))}
      aria-label={`${data.users[id]?.display_name} 빼기`}>{data.users[id]?.display_name} ✕</button>)}</div>
    {value.length < max && <>
      <input className="chat-input" placeholder="이름으로 찾기 (초성도 됩니다)" value={q} onChange={(e) => setQ(e.target.value)} aria-label="사람 찾기" />
      <ul className="chat-people-hits">{hits.map((p) => <li key={p.id}><button type="button" onClick={() => { onChange([...value, p.id]); setQ(''); }}>
        {p.display_name}{p.is_ai ? ' (AI)' : ''}</button></li>)}</ul>
    </>}
  </div>;
}

export function CreateChannelDialog({ ctl, data, onClose }: { ctl: ChatController; data: ChatData; onClose: () => void }) {
  const nav = useNavigate();
  const [name, setName] = useState('');
  const [topic, setTopic] = useState('');
  const [kind, setKind] = useState<'public' | 'private'>('public');
  const [mode, setMode] = useState<ChannelMode>('chat');
  const [members, setMembers] = useState<string[]>([]);
  const [invite, setInvite] = useState<'all' | 'selected'>('all');
  const [invitees, setInvitees] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    const n = ChannelName.safeParse(name.normalize('NFC'));
    if (!n.success) { setError(n.error.issues[0]?.message ?? '이름을 확인하세요.'); return; }
    setBusy(true);
    try {
      const c = await ctl.create(kind, n.data, topic.trim(), kind === 'private' ? members : [], mode, invite, invitees);
      onClose();
      nav(`/chat/c/${c.id}`);
    } catch (e) {
      setError(errorReason(e) === 'name_taken' ? '이미 쓰는 이름입니다.' : errorText(e));
    } finally { setBusy(false); }
  };
  return <Dialog title="채널 만들기" onClose={onClose} footer={<>
    <Button onClick={onClose}>취소</Button>
    <Button variant="primary" disabled={busy || !name.trim()} onClick={() => void submit()}>만들기</Button>
  </>}>
    <label className="chat-field">이름<input className="chat-input" maxLength={80} value={name} onChange={(e) => { setName(e.target.value); setError(null); }} placeholder="예: 전투-기획" autoFocus /></label>
    <label className="chat-field">주제(선택)<input className="chat-input" maxLength={250} value={topic} onChange={(e) => setTopic(e.target.value)} /></label>
    <fieldset className="chat-field"><legend>종류 (만든 뒤에는 바꿀 수 없습니다)</legend>
      <label><input type="radio" name="chat-mode" checked={mode === 'chat'} onChange={() => setMode('chat')} /> 채팅: 메시지를 주고받습니다</label>
      <label><input type="radio" name="chat-mode" checked={mode === 'forum'} onChange={() => setMode('forum')} /> 포스트: 제목 있는 글을 올리고 댓글로 이야기합니다</label>
      <label><input type="radio" name="chat-mode" checked={mode === 'voice'} onChange={() => setMode('voice')} /> 음성: 들어가면 바로 말할 수 있습니다</label>
    </fieldset>
    <fieldset className="chat-field"><legend>공개 범위</legend>
      <label><input type="radio" checked={kind === 'public'} onChange={() => setKind('public')} /> 공개: 누구나 찾아 들어올 수 있습니다</label>
      <label><input type="radio" checked={kind === 'private'} onChange={() => setKind('private')} /> 비공개: 초대한 사람만 봅니다</label>
    </fieldset>
    {kind === 'public' && <fieldset className="chat-field"><legend>초대 (알림 없이 목록에 '초대됨'으로 보이고, 참여를 눌러야 들어옵니다)</legend>
      <label><input type="radio" name="chat-invite" checked={invite === 'all'} onChange={() => setInvite('all')} /> 팀원 모두 (나중에 들어올 팀원도)</label>
      <label><input type="radio" name="chat-invite" checked={invite === 'selected'} onChange={() => setInvite('selected')} /> 고른 사람만</label>
      {invite === 'selected' && <PeoplePicker data={data} value={invitees} onChange={setInvitees} max={100} />}
    </fieldset>}
    {kind === 'private' && <div className="chat-field">초대할 사람<PeoplePicker data={data} value={members} onChange={setMembers} max={100} /></div>}
    {error && <p className="chat-error" role="alert">{error}</p>}
  </Dialog>;
}

export function DmDialog({ ctl, data, onClose }: { ctl: ChatController; data: ChatData; onClose: () => void }) {
  const nav = useNavigate();
  const toast = useToast();
  const [people, setPeople] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const open = async () => {
    setBusy(true);
    try {
      const c = await ctl.openDm(people);
      onClose();
      nav(`/chat/c/${c.id}`);
    } catch (e) { toast(errorText(e), 'err'); } finally { setBusy(false); }
  };
  return <Dialog title="새 DM" onClose={onClose} footer={<>
    <Button onClick={onClose}>취소</Button>
    <Button variant="primary" disabled={busy || !people.length} onClick={() => void open()}>열기</Button>
  </>}>
    <PeoplePicker data={data} value={people} onChange={setPeople} max={8} />
    <p className="muted small">한 명이면 1:1 DM, 여럿이면 그룹 DM입니다.</p>
  </Dialog>;
}
