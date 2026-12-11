# Folio 메신저 0단계 검증 결과 (phase0-results)

- 대상: `messenger-design.md` v0.2의 15.1 "0단계 통과 조건"과 3.2·4.4·4.5·12.5에 적힌 "0단계에서 확인"
- 날짜: 2026-12-11
- 시험판 코드: `messenger/spikes/phase0/` (버리는 코드다. 제품 코드에 옮기지 않는다)
- 증거: `messenger/spikes/phase0/evidence/` (JSON 줄 단위 결과. 경로의 사용자 이름은 `<repo>`, `<tmp>`로 바꿨다)

## 0. 요약

| # | 확인한 것 | 결과 | 설계 변경 |
| --- | --- | --- | --- |
| A | SEA 실행 파일 안의 `node:sqlite`: WAL, FTS5 `trigram`·`unicode61`, 무결성 검사, 온라인 백업 (조건 4) | **통과** | 없음. Rust 전환 조건(O-1)에 해당하지 않는다 |
| B | SEA 실행 파일 안의 age 암호화 (조건 4, 12.5) | **통과** | 라이브러리 이름을 적는다(`age-encryption`) |
| C | Defender가 서명 없는 SEA 실행 파일을 막지 않는다. 서비스로 실행, 교체 뒤 재실행 (조건 5) | **통과** (이 PC) | 업데이트는 두 서비스를 함께 멈춘다(12.8) |
| D | Caddy 내부 CA가 IP 주소 인증서를 내고, SNI 없는 접속에 준다. 그 루트 하나만 믿는 Node·Rust 클라이언트가 표준 검증으로 통과하고 다른 인증서를 거부한다 (조건 2) | **통과, 조건 셋** | `default_sni` 필수. 내부 주소를 둘째 사이트로 두면 안 된다. 잎 수명은 중간 인증서 수명보다 짧아야 한다(4.4, 4.5) |
| E | Let's Encrypt IP 인증서와 확인 포트 | **문서 확인만** (실제 공인 IP가 필요) | 지금 배포 값(443은 SVN, 외부 8443)으로는 `public` 방식을 쓸 수 없다. 사설 CA 고정만 남는다 |
| F | 서비스 계정 기준 나가는 연결 차단 (조건 7, 4.5) | **통과** | 서비스 기준 규칙을 쓴다. 실행 파일 기준 대안은 쓰지 않는다 |
| G | WinSW로 서비스 감싸기, 가상 서비스 계정, 강제 종료 뒤 재시작 (조건 1) | **통과, 설계 변경 하나** | WinSW 래퍼가 죽으면 Node 자식이 남는다. 자식이 부모를 지켜보다 끝나야 한다. Caddy는 WinSW 없이 자체 서비스 지원을 쓴다 |
| H | 공용 PC 폴더 권한 (조건 7 일부) | **통과** | 없음. 프록시 비밀 헤더가 필요함을 확인했다 |
| I | 정리 | **통과, 남는 것 하나** | 가상 계정 프로필은 재부팅 뒤에만 지워진다(12.9) |

0단계 조건 중 **3, 6, 8, 9, 10과 7의 일부는 이 작업 범위 밖이라 확인하지 않았다**(7장).

## 1. 시험 환경

| 항목 | 값 |
| --- | --- |
| OS | Windows 11 Pro 10.0.26300, 한국어(ko-KR) |
| 계정 | 관리자 그룹 사용자. 평소 셸은 UAC로 걸러진 토큰(Administrators가 "거부 전용")이라 표준 사용자와 같다. 관리자 시험은 UAC 승인 뒤 한 번에 돌렸다 |
| Node | v26.13.0 (SQLite 3.54.0), SEA는 `node --build-sea` |
| 번들러 | esbuild 0.25.12 (ESM 그대로, SEA 설정 `mainFormat: "module"`) |
| age | npm `age-encryption` 0.2.4 (Filippo Valsorda의 typage, 순수 JS·ESM 전용) |
| Caddy | v2.11.9 windows/amd64 (공식 릴리스, SHA-512 확인) |
| WinSW | v2.14.2 `WinSW-x64.exe` (SHA-256 `77bc980a…f622448`) |
| Rust | cargo 1.100, rustls 0.23.48(ring), tokio-rustls 0.26.6, tokio-tungstenite 0.30.0. `src-tauri`의 잠금 파일 버전을 오프라인으로 썼다 |
| Defender | 플랫폼 4.18.26100.4, 서명 1.465.39.0. 실시간·동작 감시·IOAV 켜짐. 변조 방지(Tamper Protection)는 이 PC에서 꺼져 있음 |

공인 IP 자리에는 시험용 주소 `203.0.113.10`(TEST-NET-3)을 썼다. Caddy는 `127.0.0.1`에만 묶었다. 이 PC의 실제 네트워크 카드에는 아무것도 열지 않았다.

## 2. SEA 안의 `node:sqlite`와 age (A, B, 조건 4)

`src/probe.mjs`를 esbuild로 묶어 `node --build-sea`로 약 100MB 실행 파일을 만들었다. 같은 검사를 일반 Node, SEA 실행 파일, **가상 서비스 계정으로 도는 서비스 안의 SEA 실행 파일**에서 돌렸다. 세 경우 모두 8/8 통과.

| 검사 | 결과 |
| --- | --- |
| `journal_mode=wal` | `wal` |
| FTS5 `trigram`(한글 "배포 완", 영문 부분 문자열 "leas")·`unicode61` | 맞는 행만 나옴 |
| FTS5 `integrity-check`, `pragma integrity_check` | `ok` |
| `backup()`(WAL에 체크포인트 전 프레임이 있는 상태) | 스냅샷 4행, 무결성 `ok` |
| `wal_checkpoint(truncate)` | 성공 |
| age X25519 암호화·복호화 256KB | 일치 |
| 개인 키를 암호로 잠금(scrypt, logN 18) → 공개 키로 백업 암호화 → 암호로 개인 키를 풀어 복호화 | 일치, 잠그는 데 약 0.7초. 틀린 암호는 거부 |
| 25MB 스트리밍 암호화·복호화(해시 대조) | 일치, 암호화 약 0.18초 |

- SEA 경고·실험 기능 경고는 나오지 않았다(`disableExperimentalSEAWarning`).
- `age-encryption`은 ESM 전용이라 번들러가 필요하다. 서버 빌드는 어차피 번들하므로 문제가 없다.
- 설계 12.5의 `recovery-key.age`는 age의 암호 방식(scrypt)으로 X25519 개인 키를 잠근 파일로 만든다. 같은 라이브러리 하나로 된다. 복구 쪽에서는 공식 `age` 명령으로도 열 수 있는 표준 형식이다(이 작업에서 공식 `age` 명령으로 연 것은 아니다).

**결론: 통과. O-1의 Rust 전환 조건에 해당하지 않는다.**

## 3. Defender (C, 조건 5)

| 확인 | 결과 |
| --- | --- |
| 서명 없음 | `Get-AuthenticodeSignature`: NotSigned |
| 만든 직후 실행 | 실행됨, 지워지지 않음 |
| `MpCmdRun -Scan -ScanType 3 -File`(사용자 지정 검사) | "found no threats" |
| 다른 내용으로 다시 빌드해 덮어쓰고 실행(세 번) | 실행됨 |
| `C:\…\bin\`에 두고 가상 계정 서비스로 실행 | 실행됨 |
| 서비스를 멈추고 다른 빌드로 교체 → 다시 시작 | 실행됨, 검사 결과 위협 없음 |
| `Get-MpThreatDetection`(최근 3시간) | 없음 |
| Defender 운영 이벤트 로그(1006·1007·1015·1116·1117) | 없음 |

**결론: 이 PC에서는 통과.** 다만 다음은 확인하지 않았다.

- **다른 PC에서 처음 보는 파일**: 클라우드 보호의 "처음 볼 때 차단"은 파일 평판에 달려 있어 PC·시점마다 다를 수 있다. 서버 PC에서 `install.bat`의 설치 확인 단계가 실행 파일을 한 번 띄우고 `Get-MpThreatDetection`을 보는 것으로 대신한다.
- **인터넷에서 받은 zip(웹 표시, Mark of the Web)**: 서비스 관리자가 띄우는 실행에는 SmartScreen 창이 뜨지 않지만, 관리자가 탐색기에서 직접 실행하면 뜬다. 설치 배치가 풀어 놓은 파일에 `Unblock-File`을 하도록 12.2에 적는다.

## 4. Caddy 내부 CA와 IP 주소 (D, 조건 2)

시험: `src/caddy-tls.mjs`가 Caddy를 일반 프로세스로 `127.0.0.1:18443`에 띄우고(관리 API 끔, 신뢰 저장소 설치 끔), 뒤에 시험용 백엔드를 두고, Node와 Rust 클라이언트로 확인했다. 같은 설정을 가상 계정 서비스로 띄운 Caddy에서도 확인했다(6장).

### 4.1 통과한 것

| 확인 | Node | Rust(rustls) |
| --- | --- | --- |
| SNI 없이 접속, 등록한 루트 하나만 믿고, 인증서의 IP 주소(`203.0.113.10`)를 표준 규칙으로 검증 | 통과(TLS 1.3, TLS 1.2도 통과) | 통과(TLS 1.3) |
| 다른 IP로 검증하면 거부 | 거부(`ERR_TLS_CERT_ALTNAME_INVALID`) | 거부("certificate not valid for name") |
| 다른 Caddy가 만든 다른 루트를 믿으면 거부 | 거부 | 거부(`BadSignature`) |
| 시스템·Node 기본 루트로는 거부 | 거부 | (빈 루트 저장소에서 시작하므로 해당 없음) |
| `https` 요청과 `wss://` 업그레이드(101)가 Caddy를 지나 백엔드에 닿음 | 통과 | 통과 |
| Caddy가 프록시 비밀 헤더를 붙이고, 클라이언트가 보낸 `X-Real-IP`를 실제 주소로 덮어쓰고, `X-Forwarded-For`를 뺌 | 통과 | 통과 |
| `admin off`: 로컬 2019 포트가 닫힘 | 통과 | — |

- Rust는 `ServerName::IpAddress`로 연결하면 SNI를 보내지 않고 인증서의 IP 주소를 검사한다. 검증 절차를 직접 짤 필요가 없다. `RootCertStore`를 비운 채 등록된 루트만 넣는다(`rust-client/src/main.rs`).
- 루트 인증서는 Caddy 자료 폴더의 `pki/authorities/local/root.crt`다. 이것이 `endpoint.json`의 `ca_pem`에 들어갈 값이다.

### 4.2 조건 셋 (설계 변경)

**(1) `default_sni`는 필수다.** 빼면 SNI 없는 접속에 Caddy가 고를 인증서가 없어 TLS 경고 80(internal_error)으로 끊는다(`evidence/caddy-nodefsni.jsonl`). 설계 4.4의 "Caddy에 기본으로 낼 인증서를 지정한다(`default_sni`)"는 맞다. 설치 확인 항목으로 둔다.

**(2) 내부 주소를 Caddy의 둘째 사이트로 두면 안 된다.** SNI가 없으면 Caddy는 먼저 **접속을 받은 쪽(로컬) IP와 같은 이름의 인증서**를 고르고, 없을 때만 `default_sni`를 쓴다. 공유기 포트 포워딩으로 들어온 외부 접속의 로컬 IP는 서버 PC의 **내부 IP**다. 사이트에 내부 IP를 함께 두면 외부 팀원 전원이 내부 IP 인증서를 받아 검증에 실패한다(`evidence/caddy-defsni-lan.jsonl`: 루프백 사이트를 더하자 공인 IP 검증이 실패했다).

- 설계 4.5의 "인증서에 내부 IP도 넣는다"를 지운다. Caddy 사이트는 공인 IP 하나만 둔다.
- 헤어핀 NAT가 안 될 때의 둘째 주소는 이렇게 한다: 클라이언트가 **내부 주소로 TCP 연결을 하되, 인증서는 공인 IP로 검증하고 `Host`도 공인 IP로 보낸다.** 서버는 `default_sni`로 공인 IP 인증서를 준다. 시험에서 `127.0.0.1`로 연결해 `203.0.113.10`으로 검증하는 것이 Node·Rust 모두 그대로 됐다. 검증을 끄는 것이 아니라 검증할 이름을 고정하는 것이다.
- 그래서 `endpoint.json`은 "검증할 주소"와 "연결할 주소들"을 나눈다. 예: `{"urls": ["https://<공인IP>:8443"], "connect_fallback": ["<내부IP>:8443"], ...}`. 형식은 프로토콜 담당이 정한다.

**(3) `Host` 헤더가 사이트 주소와 다르면 Caddy는 빈 200을 돌려준다.** 오류가 아니라 본문 0바이트의 200이다(`info.host_header_not_matching_site`). 클라이언트는 항상 `Host: <공인IP>:<포트>`를 보낸다. 클라이언트는 JSON이 아닌 200을 오류로 다룬다.

### 4.3 수명

| | 기본값(확인) | 설정 |
| --- | --- | --- |
| 루트 | 3600일(약 9.9년), ECDSA P-256 | 설치 때 만든다 |
| 중간 | 7일 | `pki { ca local { intermediate_lifetime … } }` |
| 잎 | 12시간 | `tls { issuer internal { lifetime … } }` |

- 잎 수명은 **중간 인증서 수명보다 길게 할 수 없다.** 240시간을 요청하면 7일로 잘린다. Caddy 문서도 "It must be shorter than the intermediate's lifetime"라고 적는다.
- 설계의 "잎 수명은 며칠로 늘려 둔다"는 **잎 72시간**(중간 7일 그대로)으로 한다. 시험에서 동작했다. 더 길게 하려면 중간을 30일로 하고 잎을 7일로 해도 된다(이것도 동작했다). 권장은 72시간이다(설정이 하나뿐이다).
- 첫 시작 때 잎이 나오기까지 0.5~0.8초 동안은 TLS 경고 80으로 끊긴다. 클라이언트의 재연결 백오프가 이것을 덮는다.

### 4.4 배포용 Caddyfile 모양 (확인한 설정)

```
{
	admin off
	persist_config off            # 시험하지 않음. 설정 사본을 AppData에 쓰지 않게
	skip_install_trust
	storage file_system C:/FolioMessenger/caddy/data
	default_sni <공인IP>
	auto_https disable_redirects
	http_port <쓰지 않는 포트>     # 80을 잡지 않게
	https_port 8443
	log { output file C:/FolioMessenger/logs/caddy.log }
}
https://<공인IP>:8443 {
	bind <내부 IP 또는 0.0.0.0>
	tls {
		protocols tls1.2 tls1.3
		issuer internal { lifetime 72h }
	}
	request_body { max_size 26MB }
	reverse_proxy 127.0.0.1:8787 {
		header_up X-Folio-Proxy-Secret {file.C:/FolioMessenger/config/proxy-secret}
		header_up X-Real-IP {remote_host}
		header_up -X-Forwarded-For
	}
}
```

- 외부 포트는 오너 값대로 **8443**이다. 443은 같은 PC의 SVN이 쓰므로 Caddy가 잡으면 안 된다. Caddy는 `https_port`와 사이트 주소에 적은 포트만 듣는다. `http_port`도 다른 프로그램과 부딪치지 않는 번호로 둔다(자동 HTTPS 리디렉션은 끈다).
- 프록시 비밀을 파일에서 읽는 `{file.*}` 자리 표시는 이 시험에서 쓰지 않았다(시험은 값을 바로 넣었다). 설치 담당이 확인한다.
- 이 PC에서는 `bind 127.0.0.1`로만 시험했다. 실제 포트 8443·공유기 포워딩·헤어핀은 확인하지 않았다(7장, 조건 3).

## 5. Let's Encrypt IP 인증서 (E)

공식 문서로 확인한 것:

- IP 주소 인증서는 **`shortlived` 프로필로만** 나온다. 유효 기간은 160시간(약 6일). 2026-01-15에 일반 제공됐다. ([Let's Encrypt, 2026-01-15](https://letsencrypt.org/2026/01/15/6day-and-ip-general-availability.html), [2025-07-01](https://letsencrypt.org/2025/07/01/issuing-our-first-ip-address-certificate.html))
- IP 주소 확인은 **`http-01`과 `tls-alpn-01`만** 된다. `dns-01`은 IP에 쓸 수 없다. ([Challenge Types](https://letsencrypt.org/docs/challenge-types/))
- `http-01`은 **80번 포트에서만** 한다(다른 포트는 ACME 표준이 허용하지 않는다). `tls-alpn-01`은 **443번 포트**에서 한다. 서비스 포트(8443)와 상관없이 확인 요청은 이 포트로 온다.
- Caddy: `tls { issuer acme { profile shortlived } }`로 프로필을 고른다(실험 기능). IP 인증서 발급 실패 보고([caddy#7399](https://github.com/caddyserver/caddy/issues/7399))는 닫혔고, 남은 문제는 IPv6였다. Caddy가 Let's Encrypt에 기본으로 `shortlived`를 쓰자는 논의([caddy#7441](https://github.com/caddyserver/caddy/issues/7441))는 열려 있다. 실제 발급은 공인 IP와 포워딩이 필요해 시험하지 않았다.

**지금 배포 값에 대입하면**: 443은 SVN이 쓰므로 `tls-alpn-01`은 불가능하다. `http-01`은 외부 80번을 이 PC의 Caddy로 포워딩해야 하는데, 오너가 알려 준 포워딩은 8443 하나다. **따라서 `public` 방식은 지금 쓸 수 없다.** 오너가 정한 사설 CA 고정(N-2)이 유일한 선택이다. 설계 4.4의 `public` 방식은 "외부 80을 이 PC로 더 포워딩할 때만" 선택지로 남긴다. 1단계에서 구현하지 않아도 된다.

## 6. 서비스·방화벽·권한 (F, G, H, 조건 1·7)

시험: `admin/admin-gates.ps1`을 관리자 권한으로 세 번 돌렸다(1·2회차는 시험 스크립트 버그 수정, 증거는 3회차가 기준. 1회차는 래퍼 강제 종료 문제의 증거). 서비스 셋을 만들고, 측정하고, 지웠다.

| 서비스 | 래퍼 | 계정 | 하는 일 |
| --- | --- | --- | --- |
| `FolioP0Messenger` | WinSW 2.14.2 | `NT SERVICE\FolioP0Messenger` | SEA 실행 파일 `serve` 모드: `127.0.0.1:18787`에서 듣기, DB 검사, 5초마다 밖으로 연결 시도, 금지 폴더 쓰기 시도 |
| `FolioP0Backup` | WinSW 2.14.2 | `NT SERVICE\FolioP0Backup` | 같은 실행 파일, 다른 폴더·포트 |
| `FolioP0Caddy` | **없음**(Caddy 자체 서비스 지원, `sc.exe create`) | `NT SERVICE\FolioP0Caddy` | `127.0.0.1:18443` TLS → 메신저로 전달 |

### 6.1 서비스 (G, 조건 1) — 통과, 설계 변경 하나

| 확인 | 결과 |
| --- | --- |
| 가상 서비스 계정으로 로그인 없이 시작, `whoami` | `nt service\foliop0messenger` (S-1-5-80-…). 세 서비스 모두 |
| 시작 유형 "자동(지연된 시작)" | WinSW `<delayedAutoStart/>`, Caddy는 `sc.exe create … start= delayed-auto`. 모두 `DelayedAutoStart=True` |
| 실패 시 재시작 5초·30초·60초, 하루 뒤 초기화 | WinSW `<onfailure>`·`<resetfailure>`가 서비스 관리자 설정에 들어감(`sc qfailure` 확인). Caddy는 `sc.exe failure`. 세 서비스에 `sc.exe failureflag 1` |
| Node 자식 프로세스를 강제 종료 | WinSW가 같이 끝나고 서비스 관리자가 다시 올림. 약 9초 |
| Caddy 프로세스를 강제 종료 | 서비스 관리자가 다시 올림. 약 6초 |
| **WinSW 래퍼를 강제 종료** | **1회차: 실패.** Node 자식이 고아로 남아 포트 8787과 실행 파일을 계속 잡았다. 서비스 관리자가 30초 뒤 래퍼를 다시 올렸지만 새 자식은 `EADDRINUSE`로 죽었다(`evidence/admin-run1-orphan-events.txt`). **3회차: 통과.** 자식이 1초마다 부모 PID를 확인하다가 부모가 없으면 끝나게 하자 약 33초 뒤 깨끗하게 다시 올라왔다 |

설계 변경:

1. **메신저·백업 프로세스는 부모(WinSW)가 사라지면 스스로 끝난다** (3.4 "중복 실행 방지" 옆에 더한다). `process.ppid`를 1초마다 `process.kill(ppid, 0)`으로 확인한다. 데이터 폴더 잠금 파일은 그대로 둔다(고아가 남아도 두 번째 프로세스가 DB를 쓰지 않게 막는 마지막 장치).
2. **가상 계정은 `winsw install` 다음에 `sc.exe config <이름> obj= "NT SERVICE\<이름>"`으로 건다.** 암호가 없어 아무것도 묻지 않는다. WinSW XML의 `<serviceaccount>`는 사용자·암호 계정을 전제로 해 쓰지 않았다.
3. **Caddy는 WinSW 없이 Caddy의 Windows 서비스 지원으로 등록한다**(3.4 표의 "0단계에서 정함"). `sc.exe create FolioMessengerCaddy binPath= "\"C:\FolioMessenger\bin\caddy.exe\" run --config … --adapter caddyfile" obj= "NT SERVICE\FolioMessengerCaddy" start= delayed-auto`. 가상 계정으로 시작·중지·재시작이 모두 됐다.
4. **업데이트는 메신저와 백업 서비스를 함께 멈춘 뒤 실행 파일을 바꾼다**(12.8). 같은 실행 파일이라 하나만 멈추면 파일이 잠겨 있어 바꿀 수 없다(2회차에서 실제로 실패했다).

### 6.2 나가는 연결 차단 (F, 조건 7, 4.5) — 통과

메신저 서비스가 5초마다 `1.1.1.1:443`, `8.8.8.8:53`에 TCP 연결을 시도하는 동안 규칙을 하나씩 걸었다.

| 규칙 | 메신저 | 백업(같은 실행 파일) |
| --- | --- | --- |
| 없음 | 연결됨 | 연결됨 |
| `New-NetFirewallRule -Direction Outbound -Action Block -Service FolioP0Messenger` | **막힘(`EACCES`)** | 연결됨 |
| `-LocalUser "D:(A;;CC;;;<메신저 서비스 SID>)"` | **막힘** | 연결됨 |
| `-Program <실행 파일 경로>` | 막힘 | 막힘(같은 실행 파일이라 구분 못 함) |
| 서비스 기준 규칙 둘(메신저, 백업) | 막힘 | 막힘. 이때도 Caddy → 메신저의 `127.0.0.1` 연결은 정상 |

- **서비스 기준 규칙은 WinSW가 띄운 자식 프로세스(Node)에도 걸린다.** 자식 프로세스가 래퍼의 토큰(서비스 SID 포함)을 물려받기 때문으로 보인다. 설계 4.5의 "안 되면 실행 파일 기준으로 건다"는 필요 없다. 실행 파일 기준은 메신저와 백업을 나누지 못하므로 쓰지 않는다.
- 규칙 이름은 서비스마다 하나: `FolioMessenger-Out-Block`(메신저), `FolioMessengerBackup-Out-Block`(백업). 같은 그룹 이름을 붙여 제거 때 그룹으로 지운다.
- 들어오는 규칙(`caddy.exe` + 8443)은 이 PC에서 외부 인터페이스를 열지 않으려고 시험하지 않았다.

### 6.3 폴더 권한 (H, 조건 7 일부) — 통과

상속을 끊고 SYSTEM·Administrators·해당 서비스 계정만 남겼다.

| 누가 | 어디 | 결과 |
| --- | --- | --- |
| 메신저 계정 | `backups\`, `caddy\` | 쓰기 거부, 목록 거부 |
| 백업 계정 | 메신저 데이터 | 목록·읽기 됨, 쓰기 거부 |
| 백업 계정 | `caddy\` | 쓰기 거부, 목록 거부 |
| 표준 사용자(UAC로 걸러진 토큰) | 루트, `data\`, 각 하위 폴더, `messenger.db` | 모두 거부 |
| 표준 사용자 | `http://127.0.0.1:18787/` 직접 요청 | **닿는다(200)** |

마지막 줄은 설계 4.5의 프록시 비밀 헤더가 꼭 필요하다는 확인이다. 같은 PC의 아무 사용자나 내부 포트에 직접 요청을 보낼 수 있다. 이 시험판 백엔드는 비밀을 검사하지 않으므로 "거부된다" 쪽은 서버 담당이 확인한다.

## 7. 확인하지 않은 것

| 항목 | 이유 | 누가·언제 |
| --- | --- | --- |
| 조건 3: 외부망·같은 망 PC가 실제 공인 IP:8443으로 `wss://`에 8시간, 헤어핀 NAT | 실제 서버 PC와 공유기가 필요 | 서버 PC에 설치 뒤, 오너와 함께 |
| 실제 8443 포트에서 SVN(443)과 나란히 듣기, 포트 충돌 검사 | 이 PC는 서버 PC가 아니다 | 설치 담당의 사전 점검 시험 |
| 들어오는 방화벽 규칙(`caddy.exe` + 8443) | 이 PC의 외부 인터페이스를 열지 않으려고 | 서버 PC |
| 조건 6: 30만 건 두 글자·한 글자 검색 시간 | 이 작업 범위 밖 | 서버 담당(검색) |
| 조건 7 일부: Defender가 `tmp\`의 시험용 표본(EICAR)을 지우는 것, 프록시 비밀 없는 요청 거부 | 범위 밖. 표본 파일은 이 PC의 Defender 경고를 일으킨다 | 서버 담당 |
| 조건 8: 티켓 발급·검증·세션 | 범위 밖 | Supabase·서버 담당 |
| 조건 9: 설치 배치(한국어 Windows, 공백·한글 경로, 두 번 실행, 표준 사용자 + UAC) | 범위 밖 | 설치 담당 |
| 조건 10: Google Drive 동기화 폴더로 백업 한 바퀴, 다른 PC에서 풀기 | 범위 밖. age 부분만 확인 | 설치·백업 담당 |
| Let's Encrypt 실제 발급·갱신 | 공인 IP와 80/443 포워딩이 필요 | 쓰지 않으므로 하지 않는다(5장) |
| Caddy가 TLS 1.0/1.1을 거부하는지 | Node 26의 OpenSSL은 기본 보안 수준에서 TLS 1.1을 제안하지 않아 이 클라이언트로 시험할 수 없다. 설정(`protocols tls1.2 tls1.3`)만 넣었다 | 필요하면 다른 도구로 |
| 다른 PC의 Defender(처음 보는 파일, 웹 표시가 붙은 zip) | 이 PC 하나뿐 | 서버 PC 설치 때 |
| 공식 `age` 명령으로 `recovery-key.age`·백업 파일 열기 | 공식 명령을 설치하지 않았다 | 백업 담당(복구 문서용) |

## 8. 정리와 남은 흔적

- 서비스 셋, 방화벽 규칙(그룹 `FolioP0Spike`), `C:\FolioP0Spike\`는 모두 지웠다. PC 전체 설정(신뢰 저장소, Defender 예외, 전원, 업데이트)은 건드리지 않았다.
- **남은 것**: `C:\Windows\ServiceProfiles\FolioP0Messenger`, `…\FolioP0Backup`, `…\FolioP0Caddy`(각 약 3.3MB). 가상 계정이 처음 시작될 때 Windows가 만든 프로필이다. 서비스를 지워도 그 레지스트리 하이브가 `HKEY_USERS`에 올라가 있어 **재부팅 전에는 지워지지 않는다.** `ProfileList` 항목은 지웠다. 다음 재부팅 뒤 `messenger/spikes/phase0/admin/admin-cleanup.ps1`을 관리자로 한 번 돌리면 지워진다.
- **설계 12.9(제거)에 더한다**: 가상 계정 프로필(`C:\Windows\ServiceProfiles\FolioMessenger*`)과 `ProfileList` 항목은 서비스를 지운 뒤 바로 지워지지 않는다. 제거는 `ProfileList` 항목을 지우고, 폴더는 지워지면 지우고, 안 되면 "재부팅 뒤 `messenger.bat uninstall`을 한 번 더 실행"이라고 안내한다. Caddy는 기본으로 불러온 설정의 사본(`autosave.json`)을 실행 계정의 `AppData`에 쓴다(Caddy 문서 기준, 이 시험에서 열어 보지는 않았다). 배포 Caddyfile에 `persist_config off`를 넣어 쓰지 않게 한다.

## 9. 설계에 반영할 것 (모음)

| 위치 | 바꿀 것 |
| --- | --- |
| 3.2 | "SEA 안에서도 되는지, Defender가 막지 않는지는 확인하지 않았다" → 0단계에서 확인함(이 문서). Node 유지 |
| 3.4 표 "등록" | Node 서비스 둘은 WinSW + `sc.exe config obj=`로 가상 계정. **Caddy는 자체 서비스 지원**(`sc.exe create`) |
| 3.4 표 "중복 실행 방지" | 잠금 파일에 더해 **부모(WinSW)가 사라지면 자식이 스스로 끝난다** |
| 4.4 사설 CA 세부 | `default_sni` 필수(설치 확인 항목). 잎 72시간(중간 7일보다 짧아야 함). 수명 기본값 확인: 루트 3600일, 중간 7일, 잎 12시간 |
| 4.4 Let's Encrypt 열 | 확인 요청은 80(`http-01`) 또는 443(`tls-alpn-01`)으로만 온다. 443은 SVN이 쓰므로 외부 80을 더 포워딩해야만 가능. 지금 배포에서는 쓰지 않는다 |
| 4.5 "같은 망에서 접속" | "인증서에 내부 IP도 넣는다"를 지운다. 둘째 주소는 **연결만 내부 IP로, 검증과 `Host`는 공인 IP로** |
| 4.5 "나가는 연결 차단" | 서비스 기준 규칙이 WinSW 자식에도 걸림을 확인. 실행 파일 기준 대안을 지운다 |
| 4.6 클라이언트 | `Host`는 항상 등록된 주소. JSON이 아닌 200은 오류. 연결 직후 TLS 경고 80은 재시도 대상 |
| 12.2 설치 | 풀어 놓은 실행 파일에 `Unblock-File`. 설치 확인 단계에서 실행 파일을 한 번 띄우고 Defender 탐지 기록을 본다. 포트는 기본 8443, 443 금지, 듣기 전에 충돌 검사 |
| 12.8 업데이트 | 메신저·백업 서비스를 함께 멈추고 바꾼다 |
| 12.9 제거 | 가상 계정 프로필은 재부팅 뒤 지워진다 |
| 12.5 백업 | 라이브러리: npm `age-encryption`(ESM, 번들 필요). 개인 키 잠금은 age 암호 방식(scrypt) |

## 10. 다시 돌리는 법

```
cd messenger/spikes/phase0
npm install
node src/probe.mjs all                 # 일반 Node
npm run build && dist/folio-p0-probe.exe all   # SEA
# Caddy·WinSW 받기: README.md의 "바이너리" 참고
cargo build --offline --release --manifest-path rust-client/Cargo.toml
node src/caddy-tls.mjs                 # 기본: 공인 IP 사이트 하나 + default_sni
node src/caddy-tls.mjs --with-lan-site # 내부 주소 사이트를 더하면 깨지는 것 확인
node src/caddy-tls.mjs --no-default-sni
# 관리자 PowerShell:
pwsh -NoProfile -ExecutionPolicy Bypass -File admin/admin-gates.ps1
```
