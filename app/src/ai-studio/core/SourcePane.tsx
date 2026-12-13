import { useEffect, useMemo, useRef } from 'react';
import { useDocuments, useRevision, useRevisionList } from '../../lib/queries';
import { paragraphs, type Source } from './model';
import { readable } from '../../scenario/model';
import { passages } from './passages';

export function SourcePane({ source, open }: { source: Source; open: (s: Source) => void }) {
  const docs = useDocuments();
  const id = Number(source.docId.replace(/^DOC-/i, ''));
  const doc = docs.data?.find((d) => d.id === id);
  return (
    <div className="ais-pad">
      <select aria-label="기획서" value={doc?.id ?? ''} onChange={(e) => open({ docId: e.target.value })}>
        <option value="">
          {docs.isLoading
            ? '목록 불러오는 중…'
            : docs.data?.length
              ? '기획서를 선택하세요'
              : '열람 가능한 기획서 없음'}
        </option>
        {docs.data?.map((d) => (
          <option key={d.id} value={d.id}>
            DOC-{d.id} · {d.title}
          </option>
        ))}
      </select>
      {docs.isError || (source.docId && !docs.isLoading && !doc) ? (
        <p>기획서 또는 열람 권한을 확인하세요.</p>
      ) : doc ? (
        <RevisionView
          key={id}
          id={id}
          head={doc.head_rev_id}
          published={doc.latest_published_rev_id}
          canvas={doc.kind === 'canvas'}
          source={source}
          open={open}
        />
      ) : (
        <p>도구에서 출처를 누르면 이곳에 원문이 열립니다.</p>
      )}
    </div>
  );
}

function RevisionView({
  id,
  head,
  published,
  canvas,
  source,
  open,
}: {
  id: number;
  head: number;
  published: number | null;
  canvas: boolean;
  source: Source;
  open: (s: Source) => void;
}) {
  const list = useRevisionList(id);
  const name = source.revision?.toLowerCase() || 'head';
  const selected = revisionId(name, head, published, list.data);
  const query = useRevision(selected);
  const rev =
    selected && query.data?.document_id === id && query.data.id === selected ? query.data : undefined;
  const parts = useMemo(() => {
    if (!rev) return [];
    const block = source.blockId ?? '';
    if (/^L[1-9]\d*$/.test(block))
      return readable(rev.content)
        .split(/\r?\n/)
        .map((s, i) => ({ id: 'L' + (i + 1), raw: s + '\n' }));
    if (/^p[1-9]\d*(?:-\d+)?$/.test(block)) {
      return passages(rev.content, canvas).map((p) => ({ id: p.blockId, raw: p.text + '\n\n' }));
    }
    return paragraphs(readable(rev.content));
  }, [rev, source.blockId, id, canvas]);
  const line = useRef<HTMLSpanElement>(null);
  const hit = source.blockId ? parts.findIndex((p) => p.id === source.blockId) : -1;
  useEffect(() => {
    line.current?.scrollIntoView?.({ block: 'center' });
  }, [source, parts]);
  return (
    <>
      <select
        aria-label="리비전"
        value={name === 'head' ? name : 'id:' + selected}
        onChange={(e) => open({ docId: String(id), revision: e.target.value })}
      >
        <option value="head">최신 원문</option>
        {list.data?.map((r) => (
          <option key={r.id} value={'id:' + r.id}>
            r{r.rev_no} · {r.version_no ? 'v' + r.version_no : '초안'} · {r.title}
          </option>
        ))}
      </select>
      {list.isLoading || query.isLoading ? (
        <p>원문 불러오는 중…</p>
      ) : !rev ? (
        <p>해당 리비전을 열 수 없습니다.</p>
      ) : (
        <>
          <h3>
            {rev.title} · r{rev.rev_no}
            {rev.version_no ? ' · v' + rev.version_no : ''}
          </h3>
          {source.blockId && hit < 0 && <p>이 리비전에서 지정 문단을 찾지 못했습니다.</p>}
          <pre>
            {parts.map((p, i) => (
              <span key={i} title={p.id} ref={i === hit ? line : null} className={i === hit ? 'ais-hit' : ''}>
                {p.raw}
              </span>
            ))}
          </pre>
        </>
      )}
    </>
  );
}

function revisionId(
  name: string,
  head: number,
  published: number | null,
  list: ReturnType<typeof useRevisionList>['data'],
) {
  return name === 'head'
    ? head
    : name === 'published'
      ? published
      : list?.find((r) =>
          [
            'r' + r.rev_no,
            String(r.rev_no),
            'id:' + r.id,
            ...(r.version_no ? ['v' + r.version_no] : []),
          ].includes(name),
        )?.id;
}

export function useSourceText(source: Source) {
  const id = Number(source.docId.replace(/^DOC-/i, ''));
  const docs = useDocuments();
  const doc = docs.data?.find((d) => d.id === id);
  const list = useRevisionList(id || 0);
  const selected = doc
    ? revisionId(
        source.revision?.toLowerCase() || 'head',
        doc.head_rev_id,
        doc.latest_published_rev_id,
        list.data,
      )
    : undefined;
  const query = useRevision(selected);
  const rev = query.data;
  if (!selected || rev?.id !== selected || rev.document_id !== id || query.isError || docs.isError) return;
  return {
    target: { id, base: rev.rev_no, title: rev.title },
    text:
      'DOC-' +
      id +
      ' · ' +
      rev.title +
      ' · r' +
      rev.rev_no +
      '\n' +
      (doc?.kind === 'canvas'
        ? passages(rev.content, true)
            .map((p) => p.text)
            .join('\n')
        : readable(rev.content)),
  };
}
