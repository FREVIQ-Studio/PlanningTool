import { createInterface } from 'node:readline';
import { bridge, tools } from './core.mjs';
import { publicError } from './errors.mjs';
import { openSession } from './session.mjs';

const versions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

export async function serve(input, output, startSession = openSession) {
  const reader = createInterface({ input, crlfDelay: Infinity });
  let session;
  let initialized = false;
  let ready = false;

  function send(message) {
    return new Promise((resolve, reject) => {
      output.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n',
        (error) => error ? reject(error) : resolve());
    });
  }

  function failure(id, code, message) {
    return send({ id, error: { code, message } });
  }

  async function handle(message) {
    const { id, method, params } = message ?? {};
    if (message?.jsonrpc !== '2.0' || typeof method !== 'string'
      || (id !== undefined && typeof id !== 'string' && !Number.isFinite(id))) {
      return failure(null, -32600, 'Invalid Request');
    }
    if (id === undefined) {
      if (method === 'notifications/initialized' && initialized) ready = true;
      return;
    }
    let result;
    switch (method) {
      case 'initialize':
        if (initialized || typeof params?.protocolVersion !== 'string') {
          return failure(id, -32602, 'Invalid initialize parameters');
        }
        initialized = true;
        result = {
          protocolVersion: versions.includes(params.protocolVersion) ? params.protocolVersion : versions[0],
          capabilities: { tools: {} },
          serverInfo: { name: 'planningtool-mcp', version: '0.1.0' },
        };
        break;
      case 'ping': result = {}; break;
      case 'tools/list':
        if (!ready) return failure(id, -32002, 'Server not initialized');
        result = { tools };
        break;
      case 'tools/call':
        if (!ready) return failure(id, -32002, 'Server not initialized');
        if (!tools.some((tool) => tool.name === params?.name)) {
          return failure(id, -32602, 'Unknown tool');
        }
        try {
          session ??= await startSession();
          const data = await bridge(session).call(params.name, params.arguments);
          result = { content: [{ type: 'text', text: JSON.stringify(data) }] };
        } catch (error) {
          result = { isError: true, content: [{ type: 'text', text: JSON.stringify(publicError(error)) }] };
        }
        break;
      default: return failure(id, -32601, 'Method not found');
    }
    await send({ id, result });
  }

  try {
    for await (const line of reader) {
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        await failure(null, -32700, 'Parse error');
        continue;
      }
      await handle(message);
    }
  } finally {
    reader.close();
    session?.close();
  }
}

if (import.meta.main) {
  serve(process.stdin, process.stdout).catch(() => { process.exitCode = 1; });
}
