// @vitest-environment node
import { it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createServer, type Socket } from 'node:net';
import { once } from 'node:events';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ensureBuilt, makeHome, repo } from './helpers';

it.skipIf(process.platform !== 'win32')(
  'ignores the old pt profile and exposes only the approved context and one proposal',
  async () => {
    ensureBuilt();
    const home = makeHome();
    const session = randomUUID();
    const origin = 'http://127.0.0.1:9876';
    const server = createServer();
    const client = new Client({ name: 'fixture', version: '1' });
    let socket: Socket | undefined;
    try {
      writeFileSync(
        join(home.dir, 'cli.json'),
        JSON.stringify({ profiles: { default: { url: 'https://stale.invalid', key: 'fixture' } } }),
      );
      server.listen('\\\\.\\pipe\\folio-ai-' + session);
      await once(server, 'listening');
      const connected = once(server, 'connection');
      const ready = client.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: [join(repo, 'cli/dist/pt.mjs'), 'mcp', 'serve', '--folio-session', session],
          env: {
            ...home.env,
            PT_CONFIG_DIR: home.dir,
            PT_TEST_DEFAULT_SERVER: JSON.stringify({ url: origin, key: 'fixture' }),
          } as Record<string, string>,
        }),
      );
      socket = (await connected)[0] as Socket;
      socket.write(JSON.stringify({ origin, prompt: '승인된 원고' }) + '\n');
      await ready;
      expect((await client.listTools()).tools.map((t) => t.name)).toEqual(['pt_context', 'pt_propose']);
      expect((await client.callTool({ name: 'pt_context' })).content).toEqual([
        { type: 'text', text: '승인된 원고' },
      ]);
      expect((await client.callTool({ name: 'pt_danger' })).isError).toBe(true);
      const data = once(socket, 'data');
      const submit = () => client.callTool({ name: 'pt_propose', arguments: { text: '초안' } });
      expect((await submit()).isError).toBe(false);
      expect(JSON.parse((await data)[0].toString())).toEqual({ text: '초안' });
      expect((await submit()).isError).toBe(true);
    } finally {
      socket?.destroy();
      await client.close();
      server.close();
      home.cleanup();
    }
  },
  15000,
);
