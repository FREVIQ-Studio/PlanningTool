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

it.skipIf(process.platform !== 'win32').each([false, true])(
  'ignores stale profiles, accepts multiple proposals and scopes team access to %s',
  async (readTeam) => {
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
      socket.write(JSON.stringify({ origin, readTeam, prompt: '승인된 원고' }) + '\n');
      await ready;
      expect((await client.listTools()).tools.map((t) => t.name)).toEqual([
        'pt_context',
        'pt_propose',
        ...(readTeam ? ['pt_search', 'pt_read'] : []),
      ]);
      expect((await client.callTool({ name: 'pt_context' })).content).toEqual([
        { type: 'text', text: '승인된 원고' },
      ]);
      expect((await client.callTool({ name: 'pt_danger' })).isError).toBe(true);
      for (const kind of ['propose', 'propose', 'read', 'search']) {
        const data = once(socket, 'data');
        const call = client.callTool({ name: 'pt_' + kind, arguments: { text: '12' } });
        if (kind === 'propose' || readTeam) {
          expect(JSON.parse((await data)[0].toString())).toEqual({ kind, text: '12' });
          socket.write(JSON.stringify({ text: '결과', error: false }) + '\n');
          expect((await call).isError).toBe(false);
        } else expect((await call).isError).toBe(true);
      }
    } finally {
      socket?.destroy();
      await client.close();
      server.close();
      home.cleanup();
    }
  },
  15000,
);
