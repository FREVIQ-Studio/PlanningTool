// 합성한글 기획서와 와이어프레임을 로컬 PGlite에 넣고 실제 TOAST/인덱스 포함 크기를 잰다.
import { readFileSync, readdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';

const migrations = new URL('../supabase/migrations/', import.meta.url);
const db = new PGlite({ extensions: { pg_trgm } });
const tasks = ['프롤로그 이동', '조사 장비 설정', '단서 기록', '주변 환경 확인', '상태 알림', '입력 충돌 처리', '접근성 검토'];
const descriptions = [
  '프레임을 탭하거나 방향 입력으로 이동한다. 선택한 단서는 조사 기록에 남고 도구에 맞는 설명을 표시한다.',
  '장비를 바꾸면 진행 중이던 입력을 초기화한다. 연결을 다시 열면 확정 버전에서 검토를 이어간다.',
  '대상과 상호작용하려면 화면에 표시된 키를 누른다. 접근 불가하면 유효한 조작과 원인을 상태 띠에서 확인한다.',
  '상태 변경 시 시각과 사용자를 기록한다. 목표일이 지난 뒤에는 담당자와 기획 검토자가 진행 상태를 조정한다.',
];
function markdown(doc, rev) {
  return `# 조사 콘텐츠 ${doc} · 검토 ${rev}\n` + Array.from({ length: 24 }, (_, i) => {
    const label = tasks[(i + doc) % tasks.length];
    return `\n## ${i + 1}. ${label}\n${descriptions[(i + rev * 3) % descriptions.length]}\n\n| 항목 | 값 |\n| --- | ---: |\n| 동작 ${i + 1} | ${(doc * 31 + rev * 17 + i * 7) % 713} |\n`;
  }).join('');
}
function canvas(doc, rev, files) {
  return JSON.stringify({ pt_schema: 1, type: 'excalidraw', version: 2, appState: { viewBackgroundColor: '#ffffff', gridSize: null },
    pt_files: Object.fromEntries(files.map((id, index) => ['img-' + index, 'att:' + id])),
    elements: [
      { id: `frame-${doc}`, type: 'frame', x: 0, y: 0, width: 1920, height: 1080 },
      ...Array.from({ length: 208 }, (_, i) => ({
        id: `node-${doc}-${i}`, type: i % 4 === 0 ? 'text' : i % 5 === 0 ? 'arrow' : 'rectangle',
        x: (i * 173 + doc * 7 + rev) % 1900, y: (i * 47 + rev * 11) % 1000, width: 122, height: 40,
        strokeColor: i % 2 === 0 ? '#17705f' : '#161a24', text: i % 4 === 0 ? tasks[i % tasks.length] : undefined,
      })),
      ...files.map((_, i) => ({ id: `image-${i}`, type:'image', fileId:`img-${i}`, x: 150 + 280*i, y: 120, width: 256, height: 256 })),
    ],
  });
}
const imageBytes = ['app-icon.png', '128x128.png', '32x32.png'].map((file) =>
  readFileSync(new URL('../src-tauri/icons/' + file, import.meta.url)).length);
const sizeQuery = `select relname, pg_total_relation_size(c.oid)::int as bytes from pg_class c
  join pg_namespace ns on ns.oid=c.relnamespace where ns.nspname='public'
  and relname in ('documents','doc_revisions','attachments','revision_attachments','change_log') order by relname`;

try {
  await db.exec(readFileSync(new URL('./lite/supabase-stub.sql', import.meta.url), 'utf8'));
  for (const file of readdirSync(migrations).filter((file) => file.endsWith('.sql')).sort()) {
    await db.exec(readFileSync(new URL(file, migrations), 'utf8'));
  }
  const uid = randomUUID();
  await db.query(`insert into auth.users(id,email,raw_user_meta_data) values ($1,'usage@planning.test','{"display_name":"용량 측정"}')`,[uid]);
  await db.query("update public.profiles set status='active',role='editor' where id=$1",[uid]);
  const before = (await db.query(sizeQuery)).rows;
  const corpus = { markdownRevisions: 0, canvasRevisions: 0, markdownBytes: 0, canvasBytes: 0, imageBytes: 0 };
  await db.exec('begin');
  try {
    for (let doc = 1; doc <= 20; doc++) {
      const kind = doc <= 15 ? 'markdown' : 'canvas';
      const { rows: [{ id }] } = await db.query(`insert into public.documents(kind,discipline,title,created_by,updated_by)
        values($1,'dev',$2,$3,$3) returning id`,[kind,`용량 측정 ${doc}`,uid]);
      const files = kind === 'canvas' ? imageBytes.map(() => randomUUID()) : [];
      for (const [i, file] of files.entries()) {
        await db.query(`insert into public.attachments(id,document_id,storage_path,original_name,mime,size_bytes,created_by)
          values($1,$2,$3,'와이어프레임.png','image/png',$4,$5)`,[file,id,`docs/${id}/${file}.png`,imageBytes[i],uid]);
        corpus.imageBytes += imageBytes[i];
      }
      for (let rev=1;rev<=30;rev++) {
        const content = kind === 'markdown' ? markdown(doc,rev) : canvas(doc,rev,files);
        const size = Buffer.byteLength(content);
        corpus[kind+'Revisions']++;
        corpus[kind+'Bytes'] += size;
        const { rows: [revision] } = await db.query(`insert into public.doc_revisions(document_id,rev_no,title,content,created_by)
          values($1,$2,$3,$4,$5) returning id`,[id,rev,`용량 측정 ${doc}`,content,uid]);
        for (const file of files) {
          await db.query('insert into public.revision_attachments values($1,$2,$3)',[revision.id,file,id]);
        }
        await db.query(`insert into public.change_log(actor_id,entity_type,entity_id,action,summary,document_id,data)
          values($1,'revision',$2,'save_revision','초안 저장',$3,jsonb_build_object('bytes',$4::int,'rev_no',$5::int))`,
        [uid,String(revision.id),id,size,rev]);
      }
    }
    await db.exec('commit');
  } catch (error) { await db.exec('rollback'); throw error; }
  const after = (await db.query(sizeQuery)).rows;
  const intervals = Object.fromEntries(after.map(({ relname,bytes },i) => [relname, bytes - before[i].bytes]));
  console.log(JSON.stringify({ corpus, relationGrowthBytes: intervals }, null, 2));
} finally { await db.close(); }
