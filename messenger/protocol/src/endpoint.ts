// 서버 연결 정보 (설계 4.3, 12.2 9단계, 16.2 N-3)
// 설치가 C:\FolioMessenger\endpoint.json으로 만들고, 관리자가 Folio 앱(관리 → 운영 → 메신저 서버)이나
// `pt admin messenger set --file endpoint.json`으로 Supabase app_meta.messenger_endpoint에 등록한다.
// 모두 공개 값이다(주소와 루트 인증서).
import { z } from 'zod';
import { Timestamp } from './ids';

/** 기본 외부 포트 제안값. 서버 PC의 443은 SVN이 쓴다. 실제 값은 설정이다 */
export const DEFAULT_EXTERNAL_PORT = 8443;

/** https://<IPv4 또는 [IPv6] 또는 호스트>:<포트>, 경로 없음 */
export const EndpointUrl = z
  .string()
  .max(200)
  .regex(/^https:\/\/(\d{1,3}(\.\d{1,3}){3}|\[[0-9a-fA-F:]+\]|[A-Za-z0-9.-]+)(:\d{1,5})?\/?$/, 'https://<주소>:<포트> 형식이어야 합니다.');

const Pem = z
  .string()
  .max(16 * 1024)
  .regex(/^-----BEGIN CERTIFICATE-----[\s\S]+-----END CERTIFICATE-----\s*$/, 'PEM 인증서여야 합니다.');

export const EndpointTls = z.discriminatedUnion('mode', [
  /** 사설 CA 고정(기본, 16.2 N-2). 루트 인증서만 믿는다. 루트 교체 때 둘까지 */
  z.object({ mode: z.literal('pinned'), ca_pem: z.array(Pem).min(1).max(2) }),
  /** 공인 인증서(Let's Encrypt IP 인증서) */
  z.object({ mode: z.literal('public') }),
]);
export type EndpointTls = z.infer<typeof EndpointTls>;

export const MessengerEndpoint = z.object({
  /** 첫째는 공인 주소. 둘째(선택)는 같은 망용 내부 주소(헤어핀 NAT가 안 될 때) */
  urls: z.array(EndpointUrl).min(1).max(2),
  tls: EndpointTls,
  updated_at: Timestamp,
});
export type MessengerEndpoint = z.infer<typeof MessengerEndpoint>;
