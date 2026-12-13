import { it, expect, vi } from 'vitest';
import { knowledgeCommands } from '../src/commands/knowledge';
import type { Ctx } from '../src/core/context';
vi.mock('../src/commands/doc', () => ({
  revContent: async (_: Ctx, id: number) => ({ title: '표본', content: '# 선박: 새벽\n속도: ' + id }),
}));
it('pt knowledge analyze reads related documents and compares a prior revision', async () => {
  const api = {
    one: vi.fn(async (table: string, where: Record<string, string>) => {
      const id = Number(where.id?.slice(3));
      return table === 'v_documents'
        ? { id, head_rev_id: id + 10, kind: 'markdown' }
        : { id: id || 1, rev_no: id ? 2 : 1 };
    }),
  };
  const cmd = knowledgeCommands[0];
  const { data } = await cmd.run(
    { api } as unknown as Ctx,
    cmd.args.parse({ target: 'DOC-1', related: 'DOC-2', before: 'r1' }),
  );
  expect(data).toMatchObject({
    entries: [{ name: '새벽' }],
    conflicts: [{ a: { value: '11' }, b: { value: '12' } }],
    impact: { affected: [{ name: '새벽' }] },
  });
  expect(cmd.risk).toBe('R');
});
