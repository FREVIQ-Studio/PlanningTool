// Phase 0 spike: Caddy internal CA for a bare IP address, served without SNI.
// Runs Caddy as a normal user process bound to 127.0.0.1 only (nothing is exposed,
// nothing is installed in the Windows trust store). Usage:
//   node src/caddy-tls.mjs [--no-default-sni] [--with-lan-site]
// --with-lan-site adds a second site for the loopback/LAN address, to show how Caddy
// picks a certificate by the local address when the client sends no SNI.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import tls from 'node:tls';
import http from 'node:http';
import https from 'node:https';
import crypto from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

const noDefaultSni = process.argv.includes('--no-default-sni');
const withLanSite = process.argv.includes('--with-lan-site');
const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const root = path.resolve(here, '..');
const caddyExe = path.join(root, 'bin', 'caddy', 'caddy.exe');
const runDir = path.join(root, 'out', `caddy-${noDefaultSni ? 'nodefsni' : 'defsni'}-${withLanSite ? 'lan' : 'public'}`);
fs.rmSync(runDir, { recursive: true, force: true });
fs.mkdirSync(runDir, { recursive: true });

const PUBLIC_IP = '203.0.113.10';   // TEST-NET-3 stand-in for <공인IP>
const LAN_IP = '127.0.0.1';         // stand-in for the optional internal second address
const PORT = 18443;
const BACKEND = 18787;
const SECRET = crypto.randomBytes(24).toString('base64url');
const storage = path.join(runDir, 'data').replaceAll('\\', '/');

const caddyfile = `{
	admin off
	skip_install_trust
	storage file_system ${storage}
	${noDefaultSni ? '' : `default_sni ${PUBLIC_IP}`}
	auto_https disable_redirects
	http_port 18080
	https_port ${PORT}
	pki {
		ca local {
			name "Folio Messenger Spike CA"
			${process.env.INTER_LIFETIME ? `intermediate_lifetime ${process.env.INTER_LIFETIME}` : ''}
		}
	}
	log {
		output file ${runDir.replaceAll('\\', '/')}/caddy.log
		level INFO
	}
}

https://${PUBLIC_IP}:${PORT}${withLanSite ? `, https://${LAN_IP}:${PORT}` : ''} {
	bind 127.0.0.1
	tls {
		protocols tls1.2 tls1.3
		issuer internal {
			lifetime ${process.env.LEAF_LIFETIME ?? "72h"}
		}
	}
	request_body {
		max_size 26MB
	}
	reverse_proxy 127.0.0.1:${BACKEND} {
		header_up X-Folio-Proxy-Secret ${SECRET}
		header_up X-Real-IP {remote_host}
		header_up -X-Forwarded-For
	}
}
`;
fs.writeFileSync(path.join(runDir, 'Caddyfile'), caddyfile);

// Backend: echoes the headers it got; accepts a WebSocket-style upgrade.
const backend = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ secretOk: req.headers['x-folio-proxy-secret'] === SECRET, realIp: req.headers['x-real-ip'], xff: req.headers['x-forwarded-for'] ?? null }));
});
backend.on('upgrade', (req, socket) => {
  const key = req.headers['sec-websocket-key'];
  const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  // send one unmasked text frame "hello" then close
  socket.end(Buffer.from([0x81, 0x05, ...Buffer.from('hello')]));
});
await new Promise(r => backend.listen(BACKEND, '127.0.0.1', r));

const caddy = spawn(caddyExe, ['run', '--config', path.join(runDir, 'Caddyfile'), '--adapter', 'caddyfile'], { stdio: ['ignore', 'pipe', 'pipe'] });
let caddyOut = '';
caddy.stdout.on('data', d => (caddyOut += d));
caddy.stderr.on('data', d => (caddyOut += d));

const results = [];
const record = (check, ok, detail = {}) => { const r = { check, ...detail, ok }; results.push(r); console.log(JSON.stringify(r)); };

const rootPem = path.join(runDir, 'data', 'pki', 'authorities', 'local', 'root.crt');
const interPem = path.join(runDir, 'data', 'pki', 'authorities', 'local', 'intermediate.crt');

function connect({ ca, verifyAs = PUBLIC_IP, servername, minVersion, maxVersion }) {
  return new Promise(resolve => {
    const opts = {
      host: '127.0.0.1', port: PORT, ca, minVersion, maxVersion,
      // No SNI: Node does not send SNI when servername is unset and host is an IP.
      ...(servername ? { servername } : {}),
      // Standard identity check (RFC 6125 IP SAN match) against the configured address,
      // because the test connects via loopback to stand in for the public IP.
      checkServerIdentity: (_host, cert) => tls.checkServerIdentity(verifyAs, cert),
    };
    const s = tls.connect(opts, () => {
      const peer = s.getPeerCertificate(true);
      const out = { authorized: s.authorized, protocol: s.getProtocol(), subjectaltname: peer.subjectaltname, valid_from: peer.valid_from, valid_to: peer.valid_to, issuer: peer.issuer?.CN, chainIssuer: peer.issuerCertificate?.issuer?.CN };
      s.end();
      resolve({ ok: true, ...out });
    });
    s.on('error', e => resolve({ ok: false, code: e.code, message: e.message }));
    s.setTimeout(5000, () => { s.destroy(); resolve({ ok: false, code: 'TIMEOUT' }); });
  });
}

try {
  // wait for Caddy to issue the leaf and listen: until a handshake actually completes
  // (right after start, Caddy answers with an internal_error alert until the leaf exists)
  let firstOkAfterMs = null;
  const t0 = Date.now();
  for (let i = 0; i < 80 && caddy.exitCode === null; i++) {
    await sleep(250);
    if (!fs.existsSync(rootPem)) continue;
    const probe = await connect({ ca: fs.readFileSync(rootPem), verifyAs: noDefaultSni ? PUBLIC_IP : PUBLIC_IP });
    if (probe.ok || (probe.code !== 'ECONNREFUSED' && probe.code !== 'ERR_SSL_TLSV1_ALERT_INTERNAL_ERROR')) { firstOkAfterMs = Date.now() - t0; break; }
  }
  record('info.ready', true, { firstHandshakeAfterMs: firstOkAfterMs });
  if (caddy.exitCode !== null) throw new Error('caddy exited: ' + caddyOut);
  const ca = fs.readFileSync(rootPem);

  const r1 = await connect({ ca });
  record('tls.no_sni_pinned_root_verifies_public_ip', r1.ok && r1.authorized, r1);

  const r2 = await connect({ ca, verifyAs: LAN_IP });
  record('info.cert_served_matches_local_address', true, { matchesLocalAddress: r2.ok, san: r2.subjectaltname ?? r2.message });

  const r3 = await connect({ ca, verifyAs: '203.0.113.99' });
  record('tls.wrong_ip_rejected', !r3.ok, r3);

  const r4 = await connect({}); // default Node CA bundle, not the pinned root
  record('tls.system_roots_rejected', !r4.ok, r4);

  // A different Caddy-made CA (a previous run's root) must not be accepted.
  const prevRoot = path.join(root, 'out', 'foreign-root.pem');
  const foreignRoot = fs.existsSync(prevRoot) ? fs.readFileSync(prevRoot) : tls.rootCertificates.slice(0, 5).join('\n');
  const r5 = await connect({ ca: foreignRoot });
  record('tls.foreign_root_rejected', !r5.ok, r5);

  // (TLS 1.0/1.1 cannot be offered by Node 26's OpenSSL client at its default security
  // level, so the server-side 'protocols tls1.2 tls1.3' setting is not probed from here.)

  const r7 = await connect({ ca, maxVersion: 'TLSv1.2' });
  record('tls.tls12_accepted', r7.ok, { protocol: r7.protocol });

  // Lifetimes of the chain
  const leafInfo = r1;
  const x509 = p => new crypto.X509Certificate(fs.readFileSync(p));
  const rootC = x509(rootPem), interC = x509(interPem);
  const days = c => Math.round((Date.parse(c.validTo) - Date.parse(c.validFrom)) / 864e5 * 10) / 10;
  const leafDays = Math.round((Date.parse(leafInfo.valid_to) - Date.parse(leafInfo.valid_from)) / 36e5) / 24;
  record('tls.chain_lifetimes', true, {
    rootDays: days(rootC), rootValidTo: rootC.validTo, rootKey: rootC.publicKey.asymmetricKeyDetails,
    intermediateDays: days(interC), leafDays, leafSan: leafInfo.subjectaltname,
  });

  // HTTP through the proxy: secret header added, X-Real-IP overwritten, XFF stripped
  const body = await new Promise((resolve, reject) => {
    const req = https.request({ host: '127.0.0.1', port: PORT, path: '/v1/health', ca, headers: { Host: `${PUBLIC_IP}:${PORT}`, 'X-Real-IP': '6.6.6.6', 'X-Forwarded-For': '6.6.6.6' }, checkServerIdentity: (_h, c) => tls.checkServerIdentity(PUBLIC_IP, c) }, res => {
      let b = ''; res.on('data', d => (b += d)); res.on('end', () => resolve({ status: res.statusCode, ...(b ? JSON.parse(b) : { empty: true }) }));
    });
    req.on('error', reject); req.end();
  });
  record('proxy.headers', body.secretOk && body.realIp === '127.0.0.1' && body.xff === null, body);

  // Host header that does not name the site (e.g. client used the LAN address as Host)
  const mism = await new Promise(resolve => {
    const req = https.request({ host: '127.0.0.1', port: PORT, path: '/v1/health', ca, checkServerIdentity: (_h, c) => tls.checkServerIdentity(PUBLIC_IP, c) }, res => { let b = ''; res.on('data', d => (b += d)); res.on('end', () => resolve({ status: res.statusCode, bodyBytes: b.length })); });
    req.on('error', e => resolve({ error: e.message })); req.end();
  });
  record('info.host_header_not_matching_site', true, mism);

  // WebSocket upgrade through Caddy (wss://)
  const ws = await new Promise(resolve => {
    const req = https.request({ host: '127.0.0.1', port: PORT, path: '/v1/ws', ca, checkServerIdentity: (_h, c) => tls.checkServerIdentity(PUBLIC_IP, c), headers: { Host: `${PUBLIC_IP}:${PORT}`, Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': crypto.randomBytes(16).toString('base64') } });
    req.on('upgrade', (res, socket) => { let b = Buffer.alloc(0); socket.on('data', d => (b = Buffer.concat([b, d]))); socket.on('end', () => resolve({ status: res.statusCode, frame: b.subarray(2).toString() })); });
    req.on('response', res => resolve({ status: res.statusCode }));
    req.on('error', e => resolve({ error: e.message }));
    req.end();
  });
  record('proxy.wss_upgrade', ws.status === 101 && ws.frame === 'hello', ws);

  // Admin API is off: nothing on 2019
  const admin = await new Promise(resolve => { const r = http.get({ host: '127.0.0.1', port: 2019, path: '/config/' }, res => resolve(res.statusCode)); r.on('error', e => resolve(e.code)); });
  record('caddy.admin_off', admin === 'ECONNREFUSED', { admin });

  // Rust (rustls) client with the same pinned root, if built
  const rustExe = path.join(root, 'rust-client', 'target', 'release', 'folio-p0-rust-client.exe');
  if (fs.existsSync(rustExe)) {
    // async: the test backend lives in this process, a sync child would deadlock it
    const { execFile } = await import('node:child_process');
    const runRust = (args) => new Promise(resolve => execFile(rustExe, args, { encoding: 'utf8', timeout: 20000 }, (err, stdout) => {
      try { resolve(JSON.parse(String(stdout).trim())); } catch { resolve({ ok: false, error: String(err), stdout }); }
    }));
    const rp = path.join(runDir, 'root.pem');
    fs.writeFileSync(rp, ca);
    const ok = await runRust([rp, `127.0.0.1:${PORT}`, PUBLIC_IP]);
    record('rust.pinned_https_and_wss', ok.ok, ok);
    const wrongIp = await runRust([rp, `127.0.0.1:${PORT}`, '203.0.113.99', '--expect-fail']);
    record('rust.wrong_ip_rejected', wrongIp.ok, wrongIp);
    if (fs.existsSync(prevRoot)) {
      const foreign = await runRust([prevRoot, `127.0.0.1:${PORT}`, PUBLIC_IP, '--expect-fail']);
      record('rust.foreign_root_rejected', foreign.ok, foreign);
    }
  } else {
    record('rust.skipped', true, { reason: 'rust-client not built' });
  }
  fs.writeFileSync(path.join(runDir, 'root.pem'), ca);
  fs.writeFileSync(prevRoot, ca); // becomes the foreign root of the next run
} catch (e) {
  record('caddy.run', false, { error: String(e?.stack ?? e), caddyOut: caddyOut.slice(-2000) });
} finally {
  caddy.kill();
  backend.close();
  const ok = results.every(r => r.ok);
  console.log(JSON.stringify({ summary: ok ? 'PASS' : 'FAIL', variant: noDefaultSni ? 'no-default-sni' : 'default-sni', passed: results.filter(r => r.ok).length, total: results.length }));
  await sleep(300);
  process.exit(ok ? 0 : 1);
}
