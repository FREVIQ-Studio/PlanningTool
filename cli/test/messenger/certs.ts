// 시험용 사설 CA와 127.0.0.1 잎 인증서를 openssl로 만든다(Caddy 내부 CA 흉내, 설계 4.4).
// 저장소에 키를 두지 않으려고 시험 때마다 새로 만든다. openssl은 Git for Windows에 들어 있다.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function findOpenssl(): string | null {
  const candidates = [
    process.env.PT_TEST_OPENSSL,
    'openssl',
    'C:\\Program Files\\Git\\usr\\bin\\openssl.exe',
    'C:\\Program Files\\Git\\mingw64\\bin\\openssl.exe',
  ].filter(Boolean) as string[];
  for (const c of candidates) {
    if (c !== 'openssl' && !existsSync(c)) continue;
    const r = spawnSync(c, ['version'], { encoding: 'utf8' });
    if (r.status === 0) return c;
  }
  return null;
}

function run(openssl: string, args: string[], cwd: string) {
  const r = spawnSync(openssl, args, { cwd, encoding: 'utf8', env: { ...process.env, MSYS_NO_PATHCONV: '1', MSYS2_ARG_CONV_EXCL: '*' } });
  if (r.status !== 0) throw new Error(`openssl ${args[0]} 실패: ${r.stderr}`);
}

export interface TestCa { caPem: string; leafPem: string; leafKey: string }

/** name 폴더에 CA와 (선택) 127.0.0.1 잎을 만든다 */
export function makeCa(openssl: string, dir: string, name: string, withLeaf = true): TestCa {
  const d = join(dir, name);
  mkdirSync(d, { recursive: true });
  run(openssl, ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-keyout', 'ca.key', '-out', 'ca.pem',
    '-days', '30', '-subj', `/CN=Folio Test ${name} Root`, '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign,cRLSign'], d);
  if (!withLeaf) return { caPem: readFileSync(join(d, 'ca.pem'), 'utf8'), leafPem: '', leafKey: '' };
  writeFileSync(join(d, 'leaf.ext'), 'basicConstraints=CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=serverAuth\nsubjectAltName=IP:127.0.0.1\n');
  run(openssl, ['req', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-keyout', 'leaf.key', '-out', 'leaf.csr', '-subj', '/CN=127.0.0.1'], d);
  run(openssl, ['x509', '-req', '-in', 'leaf.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-out', 'leaf.pem', '-days', '7', '-extfile', 'leaf.ext'], d);
  return { caPem: readFileSync(join(d, 'ca.pem'), 'utf8'), leafPem: readFileSync(join(d, 'leaf.pem'), 'utf8'), leafKey: readFileSync(join(d, 'leaf.key'), 'utf8') };
}
