// 프로토콜 계약 스냅샷 (설계 14장 "프로토콜 계약"). 필드 삭제·형 변경·경로 변경이 있으면 실패한다.
// 일부러 바꿨으면(필드 추가 등) `npm --prefix messenger run protocol:snapshot`으로 갱신하고 함께 커밋한다.
// 한 버전(/v1) 안에서는 필드 추가만 한다(설계 7.9).
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import * as P from '@folio/messenger-protocol';

const js = (s: z.ZodType, io: 'input' | 'output') => z.toJSONSchema(s, { io, unrepresentable: 'any', target: 'draft-2020-12' });

function contract() {
  const routes = Object.fromEntries(
    Object.entries(P.ROUTES).map(([name, r]) => [
      name,
      {
        op: r.op,
        method: r.method,
        path: r.path,
        auth: r.auth,
        write: r.write,
        aiCap: r.aiCap,
        phase: r.phase,
        params: js(r.params, 'input'),
        query: js(r.query, 'input'),
        body: r.body === 'binary' ? 'binary' : js(r.body, 'input'),
        response: r.response === 'binary' ? 'binary' : js(r.response, 'output'),
      },
    ]),
  );
  return {
    protocol_version: P.PROTOCOL_VERSION,
    api_prefix: P.API_PREFIX,
    ws_path: P.WS_PATH,
    headers: P.HEADERS,
    client_features: P.CLIENT_FEATURES,
    server_features: P.SERVER_FEATURES,
    session_token_prefix: P.SESSION_TOKEN_PREFIX,
    error_codes: P.ERROR_CODES,
    error_reasons: P.ERROR_REASONS,
    error_body: js(P.ErrorBody, 'output'),
    ws_close: P.WS_CLOSE,
    limits: P.LIMITS,
    sign_context: P.SIGN_CONTEXT,
    ticket_ttl_seconds: P.TICKET_TTL_SECONDS,
    auth: {
      signed_blob: js(P.SignedBlob, 'output'),
      ticket_claims: js(P.TicketClaims, 'output'),
      directory_claims: js(P.DirectoryClaims, 'output'),
      ticket_function_response: js(P.TicketFunctionResponse, 'output'),
    },
    endpoint: js(P.MessengerEndpoint, 'output'),
    routes,
    ws: {
      client_frame: js(P.ClientFrame, 'input'),
      server_frame: js(P.ServerFrame, 'output'),
      channel_event_types: P.CHANNEL_EVENT_TYPES,
      user_event_types: P.USER_EVENT_TYPES,
    },
  };
}

describe('protocol snapshot', () => {
  it('matches the committed contract', async () => {
    await expect(JSON.stringify(contract(), null, 2) + '\n').toMatchFileSnapshot('./__snapshots__/protocol.v1.json');
  });
});
