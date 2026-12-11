// 형 검사: 경로 표의 응답·본문 형이 unknown으로 넓어지지 않는다(tsc가 이 파일을 검사한다)
import { describe, expect, expectTypeOf, it } from 'vitest';
import type { RouteBody, RouteResponse } from '../src/index';

describe('route types', () => {
  it('keeps per-route response and body types', () => {
    expectTypeOf<RouteResponse<'messageSend'>>().not.toBeUnknown();
    expectTypeOf<RouteResponse<'messageSend'>['message']['id']>().toEqualTypeOf<number>();
    expectTypeOf<RouteBody<'messageSend'>>().toHaveProperty('body');
    expectTypeOf<RouteResponse<'authTicket'>['session_token']>().toEqualTypeOf<string>();
    expect(true).toBe(true);
  });
});
