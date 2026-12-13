// @vitest-environment node
import { it, expect } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ensureBuilt, makeHome, runPt } from './helpers';
// @ts-expect-error PGlite test fixture
import { startLite } from '../../scripts/lite/postgrest-lite.mjs';
it('pt studio search excludes drafts and reads a pinned revision through RLS', async () => {
  ensureBuilt();
  const home = makeHome();
  const lite = await startLite();
  try {
    const user = await lite.createUser('studio', { role: 'admin' });
    const pt = async (args: string[], stdin?: string) => {
      const r = await runPt(home.env, args, { stdin });
      expect(r.code, r.out?.error?.message).toBe(0);
      return r.out.data;
    };
    await pt(
      ['auth', 'login', '--url', lite.url, '--key', lite.key, '--email', user.email, '--password-stdin'],
      user.password + '\n',
    );
    const file = join(home.dir, 'input.md');
    writeFileSync(file, '상점\n\n포션은 50 골드');
    const doc = await pt(['doc', 'create', '--title', '상점', '--body-file', file]);
    const search = ['studio', 'search', '포션'];
    expect((await pt(search)).results[0].hits).toHaveLength(0);
    await pt(['doc', 'publish', doc.key, '--rev', '1', '--note', '검증', '--yes']);
    await pt(['build', 'create', '2.3.4']);
    await pt(['category', 'create', '2.3.4', '상점']);
    await pt(['item', 'create', '2.3.4', '포션', '--doc', doc.key, '--category', '상점']);
    const result = await pt([...search, '--compare', '2.3.4']);
    expect(result.results).toHaveLength(2);
    for (const group of result.results)
      expect(group.hits[0]).toMatchObject({
        docId: String(doc.id),
        revision: '1',
        blockId: 'p2',
        text: '포션은 50 골드',
      });
  } finally {
    await lite.close();
    home.cleanup();
  }
}, 120000);
