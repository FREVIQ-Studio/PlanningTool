# phase 0 spike (throwaway)

Verification code for `docs/design/messenger-design.md` 15.1 phase 0. Results:
`docs/design/messenger-phase0-results.md`. Not product code; do not import from here.

| File | What it checks |
| --- | --- |
| `src/probe.mjs` | `node:sqlite` (WAL, FTS5 trigram/unicode61, integrity, `backup()`), age encryption. `serve` mode is the service body for the admin test |
| `build-sea.mjs` | esbuild bundle + `node --build-sea` -> `dist/folio-p0-probe.exe` |
| `src/caddy-tls.mjs` | Caddy internal CA for a bare IP, no SNI, pinned root; Node and Rust clients; proxy headers; WSS |
| `rust-client/` | rustls client trusting one pinned root (HTTPS + WSS to an IP) |
| `admin/admin-gates.ps1` | elevated: 3 services under virtual accounts (WinSW + Caddy native), ACLs, per-service outbound firewall, crash restart, Defender on replaced exe; removes everything at the end |
| `admin/admin-cleanup.ps1` | elevated: removes leftovers, including the virtual-account profiles after a reboot |
| `evidence/` | JSON lines from the runs (user paths replaced) |

## Binaries (not committed, put in `bin/`)

- Caddy v2.11.9: `caddy_2.11.9_windows_amd64.zip` from the caddyserver/caddy GitHub release; check it against `caddy_2.11.9_checksums.txt` (SHA-512) and unzip to `bin/caddy/`.
- WinSW v2.14.2: `WinSW-x64.exe` from the winsw/winsw GitHub release (SHA-256 `77bc980a0ad882ada588d7682ad4281fcdf4a540e6dd599e35d3a28d1f622448`), to `bin/`.

`admin-gates.ps1` also expects `out/v1.exe` (a second SEA build, used as the "replaced" exe): `npm run build`, copy `dist/folio-p0-probe.exe` to `out/v1.exe`, then build again.
