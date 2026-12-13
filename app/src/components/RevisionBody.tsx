import { MarkdownView } from './MarkdownView';
import { useChangeBaseline } from '../v054/changeHighlight';

import { readable } from '../scenario/model';

// 리비전 제목은 본문 첫 줄이 같은 제목(# 제목)이면 한 번만 보여 준다
export function RevisionBody({ title, content }: { title: string; content: string }) {
  content = readable(content);
  const first = content.trimStart().split('\n', 1)[0] ?? '';
  const dup = first.replace(/^#\s+/, '').trim() === title.trim() && first.startsWith('# ');
  const changes = useChangeBaseline();
  return (
    <article className="doc-body">
      {!dup && <h2 className="doc-title">{title}</h2>}
      <MarkdownView source={content} baselineHtml={changes?.baselineHtml} onChanges={changes?.report} docTitle={title} />
    </article>
  );
}
