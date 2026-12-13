// 스키마 마이그레이션 (설계 6.2, 12.8): 번호 붙은 SQL, 앞으로만, 시작할 때 한 트랜잭션으로.
// SEA 실행 파일에 넣기 위해 SQL을 코드 안에 둔다. 배포된 항목은 고치지 않고 새 번호를 더한다.
// 시각은 모두 unix 밀리초 정수다.

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'initial',
    sql: `
create table workspace (
  id integer primary key check (id = 1),
  name text not null,
  instance_epoch text not null,
  last_dir_issued_at integer not null default 0,
  created_at integer not null
);

create table users (
  id text primary key,
  display_name text not null,
  role text not null check (role in ('admin','editor','viewer','ai_drafter')),
  status text not null check (status in ('pending','active','disabled')),
  job text,
  is_ai integer not null default 0,
  temp_password integer not null default 0,
  delegate_id text,
  effective_role text,
  chat_caps text not null default '[]',
  deleted integer not null default 0,
  first_login_at integer,
  updated_at integer not null
);

create table user_prefs (
  user_id text primary key references users(id),
  enabled integer not null default 1,
  dm integer not null default 1,
  mention integer not null default 1,
  thread_reply integer not null default 1
);

create table sessions (
  id text primary key,
  token_hash text not null unique,
  user_id text not null references users(id),
  kind text not null check (kind in ('app','cli','mcp')),
  agent text,
  client_version text,
  created_at integer not null,
  last_used_at integer not null,
  reverified_at integer not null,
  revoked_at integer
);
create index sessions_user on sessions(user_id);

create table used_tickets (
  jti text primary key,
  exp integer not null
);

create table channels (
  id integer primary key autoincrement,
  kind text not null check (kind in ('public','private','dm','group_dm')),
  name text,
  name_key text unique,
  topic text not null default '',
  created_by text references users(id),
  created_at integer not null,
  archived_at integer,
  last_seq integer not null default 0,
  dm_key text unique,
  is_default integer not null default 0,
  check ((kind in ('public','private')) = (name is not null)),
  check ((kind in ('dm','group_dm')) = (dm_key is not null))
);

create table channel_members (
  channel_id integer not null references channels(id),
  user_id text not null references users(id),
  role text not null default 'member' check (role in ('owner','member')),
  joined_at integer not null,
  last_read_seq integer not null default 0,
  notify_level text not null default 'mentions' check (notify_level in ('all','mentions','none')),
  muted integer not null default 0,
  starred integer not null default 0,
  primary key (channel_id, user_id)
);
create index channel_members_user on channel_members(user_id);

create table messages (
  id integer primary key autoincrement,
  channel_id integer not null references channels(id),
  seq integer,
  thread_root_id integer references messages(id),
  user_id text references users(id),
  body text not null,
  search_text text not null default '',
  client_msg_id text,
  kind text not null default 'user' check (kind in ('user','system')),
  via_route text,
  via_agent text,
  is_ai integer not null default 0,
  created_at integer not null,
  edited_at integer,
  deleted_at integer,
  reply_count integer not null default 0,
  last_reply_at integer,
  last_reply_id integer,
  check ((thread_root_id is null) = (seq is not null))
);
create unique index messages_channel_seq on messages(channel_id, seq) where seq is not null;
create index messages_thread on messages(thread_root_id, id) where thread_root_id is not null;
create index messages_user_time on messages(user_id, created_at);
create index messages_channel_time on messages(channel_id, created_at);

create table message_edits (
  message_id integer not null references messages(id),
  n integer not null,
  body text not null,
  edited_at integer not null,
  primary key (message_id, n)
);

create table mentions (
  message_id integer not null references messages(id),
  kind text not null check (kind in ('user','channel','here')),
  target text not null default '',
  primary key (message_id, kind, target)
);
create index mentions_target on mentions(target, message_id);

create table refs (
  message_id integer not null references messages(id),
  kind text not null check (kind in ('doc','item','issue','build','msg')),
  target text not null,
  version integer not null default 0, -- 0: 버전 없음
  primary key (message_id, kind, target, version)
);
create index refs_target on refs(kind, target);

create table reactions (
  message_id integer not null references messages(id),
  user_id text not null references users(id),
  emoji text not null,
  created_at integer not null,
  primary key (message_id, user_id, emoji)
);

create table files (
  id text primary key,
  uploaded_by text not null references users(id),
  name text not null,
  content_type text not null,
  size integer not null,
  sha256 text not null,
  width integer,
  height integer,
  status text not null check (status in ('ready','blocked')),
  message_id integer references messages(id),
  created_at integer not null,
  detached_at integer
);
create index files_sha on files(sha256);
create index files_message on files(message_id);
create index files_uploader_time on files(uploaded_by, created_at);

create table thread_subs (
  root_id integer not null references messages(id),
  user_id text not null references users(id),
  subscribed integer not null default 1,
  last_read_reply_id integer,
  updated_at integer not null,
  primary key (root_id, user_id)
);
create index thread_subs_user on thread_subs(user_id, subscribed);

-- 나를 부른 메시지(멘션, DM, 구독 스레드 답글). inbox와 멘션 수의 원본. 한 메시지에서 한 사람에게 한 줄
create table notifications (
  user_id text not null references users(id),
  message_id integer not null references messages(id),
  kind text not null check (kind in ('mention','dm','thread_reply','channel_all')),
  channel_id integer not null,
  created_at integer not null,
  primary key (user_id, message_id)
);
create index notifications_user on notifications(user_id, message_id);

create table events (
  id integer primary key autoincrement,
  channel_id integer,
  target_user_id text,
  type text not null,
  data text not null,
  created_at integer not null
);
create index events_time on events(created_at);

create table receipts (
  user_id text not null,
  request_id text not null,
  op text not null,
  input_hash text not null,
  state text not null check (state in ('in_progress','done')),
  result_kind text,
  result_id text,
  created_at integer not null,
  primary key (user_id, request_id)
);
create index receipts_time on receipts(created_at);

create table audit_log (
  id integer primary key autoincrement,
  actor text,
  action text not null,
  target text,
  reason text,
  route text,
  detail text,
  created_at integer not null
);

-- 검색 색인(설계 6.4): 두 글자 조각을 unicode61로. 본문을 두지 않는다(contentless). rowid = messages.id
create virtual table message_fts using fts5(tokens, content='', contentless_delete=1, tokenize='unicode61 remove_diacritics 0');
`,
  },
  {
    version: 2,
    name: 'channel_modes',
    // 채널 종류(chat·forum·voice)와 포스트형 글 제목 (selfhost-voice-design 5장).
    // 종류는 만들 때 정하고 바꾸지 않는다. DM은 늘 chat
    sql: `
alter table channels add column mode text not null default 'chat' check (mode in ('chat','forum','voice'));
alter table messages add column title text;
`,
  },
  {
    version: 3,
    name: 'channel_invites_order',
    // 채널 초대 수락(서버 0.3.0)과 사용자별 채널 순서.
    // invite_all = 1: 공개 채널에 지금·나중의 팀원이 모두 '초대됨'으로 보인다(참여해야 구성원).
    // channel_invites: 한 사람 몫의 초대(pending) 또는 거절·나감(declined). 구성원이 되면 지운다.
    // 이미 있는 공개 채널(기본 채널 빼고)은 모두에게 초대로 보이게 한다. 나간 기록이 남은 사람은 거절로 둔다.
    sql: `
alter table channels add column invite_all integer not null default 0;
create table channel_invites (
  channel_id integer not null references channels(id),
  user_id text not null references users(id),
  invited_by text,
  invited_at integer not null,
  state text not null check (state in ('pending','declined')),
  primary key (channel_id, user_id)
);
create index channel_invites_user on channel_invites(user_id, state);
create table channel_order (
  user_id text primary key references users(id),
  channel_ids text not null,
  updated_at integer not null
);
update channels set invite_all = 1 where kind = 'public' and is_default = 0;
insert or ignore into channel_invites (channel_id, user_id, invited_by, invited_at, state)
  select e.channel_id, e.target_user_id, null, max(e.created_at), 'declined'
  from events e join channels c on c.id = e.channel_id and c.kind = 'public'
  join users u on u.id = e.target_user_id
  where e.type = 'member.left' and e.target_user_id is not null
    and not exists (select 1 from channel_members m where m.channel_id = e.channel_id and m.user_id = e.target_user_id)
  group by e.channel_id, e.target_user_id;
`,
  },
  {
    version: 4,
    name: 'pins_saved',
    // 채널 메시지 고정과 개인 저장함 (messenger-design 6.7). 새 표만 더한다.
    sql: `
create table pins (
  message_id integer primary key references messages(id),
  channel_id integer not null references channels(id),
  pinned_by text not null references users(id),
  pinned_at integer not null
);
create index pins_channel on pins(channel_id, pinned_at);
create table saved_messages (
  user_id text not null references users(id),
  message_id integer not null references messages(id),
  saved_at integer not null,
  primary key (user_id, message_id)
);
create index saved_messages_time on saved_messages(user_id, saved_at);
create index saved_messages_message on saved_messages(message_id);
`,
  },
  {
    version: 5,
    name: 'user_status',
    // 자리 비움·방해 금지·한 줄 상태. auto이고 글이 없으면 행을 두지 않는다.
    sql: `
create table user_status (
  user_id text primary key references users(id),
  mode text not null check (mode in ('auto','away','dnd')),
  text text not null default '',
  expires_at integer,
  updated_at integer not null
);
create index user_status_expires on user_status(expires_at) where expires_at is not null;
`,
  },
];
