import { z } from 'zod';
import { readable } from '../../../app/src/scenario/model';
import { analyze, impact, proposals, type Doc } from '../../../app/src/ai-studio/knowledge/engine';
import { docRow, revRow } from '../core/resolve';
import { usage } from '../core/errors';
import { A, cmd } from '../registry/types';
import { revContent } from './doc';

export const knowledgeCommands = [
  cmd({
    name: 'knowledge.analyze',
    summary: '위키·관계·충돌 후보와 변경 영향 (로컬 규칙)',
    risk: 'R',
    untrusted: true,
    positional: ['target'],
    args: z.object({
      target: A.ref('DOC-42'),
      related: z.string().optional().describe('관련 기획서 쉼표 목록 DOC-2,DOC-3'),
      before: z.union([z.number(), z.string()]).optional().describe('비교 기준 rN 또는 vN'),
    }),
    async run(ctx, a) {
      const ids = [a.target, ...(a.related?.split(',').map((x) => x.trim()) ?? [])];
      if (ids.length > 30) throw usage('기획서는 최대 30개입니다.');
      const docs: Doc[] = [];
      async function read(target: typeof a.target, rev?: string | number) {
        const d = await docRow(ctx, target);
        if (d.kind === 'canvas') throw usage('마크다운 기획서를 지정하세요.');
        const r = await revRow(ctx, d, rev);
        const source = await revContent(ctx, r.id);
        return { id: d.id, rev: r.rev_no, ...source, content: readable(source.content) };
      }
      for (const id of ids) {
        const d = await read(id);
        if (!docs.some((x) => x.id === d.id)) docs.push(d);
        if (docs.reduce((n, d) => n + d.content.length, 0) > 500000)
          throw usage('분석 범위는 50만 자 이내입니다.');
      }
      const before = a.before === undefined ? undefined : await read(a.target, a.before);
      if (before && before.rev >= docs[0].rev) throw usage('이전 리비전을 지정하세요.');
      const entries = proposals(docs);
      const { refs, edges, pairs } = analyze(docs, entries);
      return {
        data: {
          entries: entries.map((e) => ({
            ...e,
            sources: refs.get(e.name),
            related: [...edges.get(e.name)!.keys()],
          })),
          conflicts: pairs,
          impact: before ? impact(before, docs[0], docs.slice(1), proposals([...docs, before])) : undefined,
        },
      };
    },
  }),
];
