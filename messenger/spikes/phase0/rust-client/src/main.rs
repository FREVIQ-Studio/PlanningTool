// Throwaway phase 0 spike.
// Usage: folio-p0-rust-client <root.pem> <connect host:port> <expected IP> [--expect-fail]
// Verifies with standard WebPKI rules (chain, validity, IP SAN) against ONE pinned root.
// Connects to <connect host:port> but verifies the certificate as <expected IP>; this is
// how a client reaches the server through its LAN address while verifying the public IP.
use futures_util::StreamExt;
use rustls::{ClientConfig, RootCertStore};
use rustls_pki_types::{pem::PemObject, CertificateDer, ServerName};
use std::{net::IpAddr, sync::Arc};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
};
use tokio_rustls::TlsConnector;

#[tokio::main]
async fn main() {
    let args: Vec<String> = std::env::args().collect();
    let (root_pem, addr, expect_ip) = (&args[1], &args[2], &args[3]);
    let expect_fail = args.iter().any(|a| a == "--expect-fail");
    let res = run(root_pem, addr, expect_ip).await;
    match (&res, expect_fail) {
        (Ok(s), false) => println!("{{\"check\":\"rust.pinned_ok\",\"ok\":true,\"detail\":{:?}}}", s),
        (Err(e), true) => println!("{{\"check\":\"rust.rejected\",\"ok\":true,\"error\":{:?}}}", e),
        (Ok(s), true) => {
            println!("{{\"check\":\"rust.rejected\",\"ok\":false,\"unexpected\":{:?}}}", s);
            std::process::exit(1);
        }
        (Err(e), false) => {
            println!("{{\"check\":\"rust.pinned_ok\",\"ok\":false,\"error\":{:?}}}", e);
            std::process::exit(1);
        }
    }
}

fn connector(root_pem: &str) -> Result<TlsConnector, String> {
    let mut roots = RootCertStore::empty();
    for c in CertificateDer::pem_file_iter(root_pem).map_err(|e| e.to_string())? {
        roots.add(c.map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    }
    let cfg = ClientConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
        .with_safe_default_protocol_versions()
        .map_err(|e| e.to_string())?
        .with_root_certificates(roots)
        .with_no_client_auth();
    Ok(TlsConnector::from(Arc::new(cfg)))
}

async fn tls(
    root_pem: &str,
    addr: &str,
    expect_ip: &str,
) -> Result<tokio_rustls::client::TlsStream<TcpStream>, String> {
    let ip: IpAddr = expect_ip.parse().map_err(|e: std::net::AddrParseError| e.to_string())?;
    // ServerName::IpAddress: rustls sends no SNI and checks the IP SAN.
    let name = ServerName::IpAddress(ip.into());
    let tcp = TcpStream::connect(addr).await.map_err(|e| e.to_string())?;
    connector(root_pem)?
        .connect(name, tcp)
        .await
        .map_err(|e| e.to_string())
}

async fn run(root_pem: &str, addr: &str, expect_ip: &str) -> Result<String, String> {
    let port = addr.rsplit(':').next().unwrap();
    let mut s = tls(root_pem, addr, expect_ip).await?;
    let proto = format!("{:?}", s.get_ref().1.protocol_version());
    s.write_all(
        format!("GET /v1/health HTTP/1.1\r\nHost: {expect_ip}:{port}\r\nConnection: close\r\n\r\n")
            .as_bytes(),
    )
    .await
    .map_err(|e| e.to_string())?;
    let mut buf = Vec::new();
    let _ = s.read_to_end(&mut buf).await; // peer may close without close_notify
    let resp = String::from_utf8_lossy(&buf).to_string();
    if !resp.starts_with("HTTP/1.1 200") || !resp.contains("\"secretOk\":true") {
        return Err(format!("bad http: {}", &resp[..resp.len().min(200)]));
    }
    let s = tls(root_pem, addr, expect_ip).await?;
    let url = format!("wss://{expect_ip}:{port}/v1/ws");
    let (mut ws, r) = tokio_tungstenite::client_async(url, s)
        .await
        .map_err(|e| e.to_string())?;
    let msg = ws.next().await.ok_or("no ws frame")?.map_err(|e| e.to_string())?;
    Ok(format!("tls={proto} http=200 ws_status={} ws_msg={}", r.status(), msg))
}
