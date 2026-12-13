// 메시지에서 이슈 만들기 (설계 messenger-design 9.2 "대화에서 이슈 만들기").
// - 공개 채널의 글은 본문·이미지를 바로 채운다. DM·비공개 채널의 글은 비워 두고 사용자가 고른 것만 넣는다(이슈는 팀 전체가 본다).
// - 설명에는 언제나 원문으로 돌아가는 MSG-<번호>가 들어간다. 원문을 열 때 권한은 메신저 서버가 다시 본다.
// - 이슈를 만든 다음에 답글을 보낸다. 답글이 실패해도 이슈 창은 이미 닫혀 이슈가 다시 만들어지지 않고, 답글만 같은 요청 ID로 다시 보낸다.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useToast } from '../components/ui';
import { IssueCreateDialog, type IssueDraftApi } from '../issues/IssueCreateDialog';
import { addShots } from '../shots/shots';
import type { ChannelView, Message } from './protocol';
import type { ChatController } from './controller';
import { isPublicChannel, issueImages, issueTitleFrom, quoteMessage, sourceLine, userName } from './quote';
import { chat, errorText } from './transport';
import '../styles/chat/connect.css';

let current: Message | null = null;
const subs = new Set<() => void>();
const set = (m: Message | null) => { current = m; for (const s of subs) s(); };
export const openMessageIssue = (m: Message): void => set(m);
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };

export function MessageIssueHost({ ctl }: { ctl: ChatController }) {
  const m = useSyncExternalStore(subscribe, () => current);
  // 로그아웃·계정 전환 뒤에 앞 사람의 메시지가 다시 열리지 않게
  useEffect(() => () => set(null), [ctl]);
  return m ? <MessageIssueDialog key={m.id} ctl={ctl} m={m} onClose={() => set(null)} /> : null;
}

export function MessageIssueDialog({ ctl, m, onClose }: { ctl: ChatController; m: Message; onClose: () => void }) {
  const toast = useToast();
  const [data] = useState(() => ctl.store.get());
  const channel = data.channels[m.channel_id];
  const open = isPublicChannel(channel);
  const quote = quoteMessage(m, userName(m.user_id, data.users));
  const line = sourceLine(m, channel);
  const canReply = !!channel?.me && !channel.archived_at;
  const reply = useRef(canReply);

  const created = (issueId: number) => {
    if (!reply.current) return;
    void ctl.send(m.channel_id, `이슈로 등록했습니다: ISSUE-${issueId}`, m.thread_root_id ?? m.id).then((requestId) => {
      if (ctl.pendingOf(requestId)) toast(`ISSUE-${issueId}은(는) 만들었지만 스레드에 답글을 보내지 못했습니다. 스레드에서 다시 보낼 수 있습니다.`, 'err');
    });
  };
  return <IssueCreateDialog title="메시지에서 이슈 만들기" onClose={onClose} onCreated={created}
    initialTitle={open ? issueTitleFrom(m) : ''} initialDescription={open && quote ? `${quote}\n\n${line}` : line}
    source={(api) => <SourcePanel m={m} channel={channel} quote={quote} api={api} canReply={canReply} onReply={(v) => { reply.current = v; }} />} />;
}

function SourcePanel({ m, channel, quote, api, canReply, onReply }: {
  m: Message; channel: ChannelView | undefined; quote: string | null; api: IssueDraftApi; canReply: boolean; onReply: (v: boolean) => void;
}) {
  const toast = useToast();
  const open = isPublicChannel(channel);
  const images = issueImages(m.files);
  const rest = m.files.length - images.length;
  const [withBody, setWithBody] = useState(open && !!quote);
  const [withImages, setWithImages] = useState(false);
  const [loading, setLoading] = useState(false);
  const [withReply, setWithReply] = useState(canReply);
  const added = useRef<File[]>([]);
  const job = useRef(0);

  const toggleBody = (on: boolean) => {
    if (!quote) return;
    const { title, description } = api;
    if (on) {
      if (!description.includes(quote)) api.setDescription(`${quote}\n\n${description}`);
      if (!title.trim()) api.setTitle(issueTitleFrom(m));
    } else {
      if (!description.includes(quote)) { toast('인용한 글을 고쳐서 자동으로 빼지 못했습니다. 설명에서 직접 지우세요.', 'err'); return; }
      api.setDescription(description.replace(`${quote}\n\n`, '').replace(quote, ''));
      if (title === issueTitleFrom(m)) api.setTitle('');
    }
    setWithBody(on);
  };
  const toggleImages = (on: boolean) => {
    setWithImages(on);
    const mine = ++job.current;
    if (!on) {
      const drop = new Set(added.current);
      added.current = [];
      setLoading(false);
      api.setHold(false);
      api.setShots((s) => s.filter((x) => !drop.has(x.file)));
      return;
    }
    // 다 받기 전에 만들면 이미지가 빠진다: 받는 동안 만들기를 막는다
    setLoading(true);
    api.setHold(true);
    void Promise.all(images.map(async (f) => new File([await chat.image(f.id, f.sha256) as BlobPart], f.name, { type: f.content_type }))).then((files) => {
      if (job.current !== mine) return;
      added.current = files;
      api.setShots((s) => addShots(s, files));
    }).catch((e) => {
      if (job.current !== mine) return;
      setWithImages(false);
      toast(`이미지를 가져오지 못했습니다: ${errorText(e)}`, 'err');
    }).finally(() => {
      if (job.current !== mine) return;
      setLoading(false);
      api.setHold(false);
    });
  };

  // 공개 채널의 이미지는 처음부터 넣는다
  useEffect(() => { if (open && images.length) toggleImages(true); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return <fieldset className="chat-src">
    <legend>메신저에서 가져오기</legend>
    {!open && <p className="chat-src-note">DM·비공개 채널의 글입니다. 이슈는 팀 전체가 보므로 넣을 것만 고르세요. 원문 링크는 이 대화에 있는 사람만 열 수 있습니다.</p>}
    {quote && <label><input type="checkbox" checked={withBody} onChange={(e) => toggleBody(e.target.checked)} /> 메시지 본문</label>}
    {images.length > 0 && <label><input type="checkbox" checked={withImages} onChange={(e) => toggleImages(e.target.checked)} /> 이미지 {images.length}개{loading ? ' (가져오는 중…)' : ''}</label>}
    <label><input type="checkbox" checked={withReply} disabled={!canReply} onChange={(e) => { setWithReply(e.target.checked); onReply(e.target.checked); }} /> 만든 뒤 스레드에 이슈 링크 남기기</label>
    {rest > 0 && <p className="chat-src-note">그 밖의 첨부 {rest}개는 옮기지 않습니다. 원문에서 여세요.</p>}
  </fieldset>;
}
