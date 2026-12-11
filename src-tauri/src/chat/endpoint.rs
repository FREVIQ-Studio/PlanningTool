//! 서버 연결 정보와 TLS 설정 (설계 4.3, 4.4, 4.6).
//! - 연결 정보 형식은 messenger/protocol/src/endpoint.ts MessengerEndpoint와 같다.
//! - pinned: 등록된 루트(최대 2개)만 믿는다. 검증은 rustls/webpki 표준 그대로(체인, 기간, IP 주소 일치). 검증을 끄지 않는다.
//! - public: 운영 체제의 신뢰 저장소(rustls-platform-verifier)로 검증한다.
use std::sync::Arc;

use rustls::pki_types::pem::PemObject;
use rustls::pki_types::CertificateDer;
use rustls::{ClientConfig, RootCertStore};
use serde::{Deserialize, Serialize};
use url::Url;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "lowercase")]
pub enum Tls {
    Pinned { ca_pem: Vec<String> },
    Public,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Endpoint {
    pub urls: Vec<String>,
    pub tls: Tls,
    pub updated_at: String,
}

/// https://<IPv4 | [IPv6] | 호스트>(:포트)?/? 만 받는다. 경로·질의·사용자 정보 없음
fn url_ok(s: &str) -> Result<Url, String> {
    if s.len() > 200 || !s.starts_with("https://") {
        return Err("https:// 주소여야 합니다.".into());
    }
    let u = Url::parse(s).map_err(|_| "주소 형식이 틀립니다.".to_string())?;
    if u.scheme() != "https" || u.host().is_none() || !u.username().is_empty() || u.password().is_some()
        || u.query().is_some() || u.fragment().is_some() || (u.path() != "/" && !u.path().is_empty())
    {
        return Err("https://<주소>:<포트> 형식이어야 합니다.".into());
    }
    Ok(u)
}

fn pem_certs(pem: &str) -> Result<Vec<CertificateDer<'static>>, String> {
    let certs: Vec<_> = CertificateDer::pem_slice_iter(pem.as_bytes())
        .collect::<Result<_, _>>()
        .map_err(|_| "PEM 인증서를 읽지 못했습니다.".to_string())?;
    if certs.is_empty() {
        return Err("PEM 인증서가 없습니다.".into());
    }
    Ok(certs)
}

impl Endpoint {
    /// app_meta.messenger_endpoint 또는 endpoint.json을 읽고 검사한다
    pub fn parse(v: &serde_json::Value) -> Result<Endpoint, String> {
        let ep: Endpoint = serde_json::from_value(v.clone()).map_err(|e| format!("연결 정보 형식이 틀립니다: {e}"))?;
        ep.validate()?;
        Ok(ep)
    }

    pub fn validate(&self) -> Result<(), String> {
        if self.urls.is_empty() || self.urls.len() > 2 {
            return Err("주소는 1~2개여야 합니다.".into());
        }
        for u in &self.urls {
            url_ok(u)?;
        }
        if let Tls::Pinned { ca_pem } = &self.tls {
            if ca_pem.is_empty() || ca_pem.len() > 2 {
                return Err("루트 인증서는 1~2개여야 합니다.".into());
            }
            for p in ca_pem {
                if p.len() > 16 * 1024 || !p.trim_start().starts_with("-----BEGIN CERTIFICATE-----") {
                    return Err("PEM 인증서여야 합니다.".into());
                }
                pem_certs(p)?;
            }
        }
        if self.updated_at.is_empty() || self.updated_at.len() > 40 {
            return Err("updated_at이 없습니다.".into());
        }
        Ok(())
    }

    pub fn base_urls(&self) -> Vec<Url> {
        self.urls.iter().filter_map(|u| url_ok(u).ok()).collect()
    }

    /// 주소나 믿는 인증서가 바뀌었는가(updated_at만 다르면 같다고 본다)
    pub fn same_target(&self, other: &Endpoint) -> bool {
        self.urls == other.urls && self.tls == other.tls
    }
}

/// ring 하나로 맞춘다(앱에 이미 있는 reqwest·updater와 같은 구현). 양자 내성 키 교환은 없다
#[allow(deprecated)]
pub fn provider() -> Arc<rustls::crypto::CryptoProvider> {
    Arc::new(rustls::crypto::ring::default_provider())
}

/// 연결 정보로 rustls 설정을 만든다. HTTPS(reqwest)와 WebSocket(tungstenite)이 같은 설정을 쓴다.
pub fn client_config(tls: &Tls) -> Result<Arc<ClientConfig>, String> {
    let builder = ClientConfig::builder_with_provider(provider())
        .with_protocol_versions(&[&rustls::version::TLS13, &rustls::version::TLS12])
        .map_err(|e| e.to_string())?;
    let mut cfg = match tls {
        Tls::Pinned { ca_pem } => {
            let mut roots = RootCertStore::empty();
            for p in ca_pem {
                for c in pem_certs(p)? {
                    roots.add(c).map_err(|e| format!("루트 인증서를 쓸 수 없습니다: {e}"))?;
                }
            }
            builder.with_root_certificates(roots).with_no_client_auth()
        }
        Tls::Public => {
            use rustls_platform_verifier::BuilderVerifierExt;
            builder.with_platform_verifier().map_err(|e| e.to_string())?.with_no_client_auth()
        }
    };
    cfg.alpn_protocols = vec![b"http/1.1".to_vec()];
    Ok(Arc::new(cfg))
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use serde_json::json;

    pub(crate) fn test_ca() -> String {
        let key = rcgen::KeyPair::generate().unwrap();
        let mut p = rcgen::CertificateParams::new(Vec::<String>::new()).unwrap();
        p.is_ca = rcgen::IsCa::Ca(rcgen::BasicConstraints::Unconstrained);
        p.self_signed(&key).unwrap().pem()
    }

    #[test]
    fn parses_endpoint_json() {
        let pem = test_ca();
        let ep = Endpoint::parse(&json!({
            "urls": ["https://203.0.113.7:8443", "https://192.168.0.10:8443/"],
            "tls": { "mode": "pinned", "ca_pem": [pem] },
            "updated_at": "2026-12-11T05:02:00.000Z"
        }))
        .unwrap();
        assert_eq!(ep.base_urls().len(), 2);
        assert!(client_config(&ep.tls).is_ok());
        let public = Endpoint::parse(&json!({"urls": ["https://[2001:db8::1]:8443"], "tls": {"mode": "public"}, "updated_at": "x"})).unwrap();
        assert!(public.same_target(&Endpoint { updated_at: "y".into(), ..public.clone() }));
        assert!(!public.same_target(&ep));
    }

    #[test]
    fn rejects_bad_endpoints() {
        let bad = |v: serde_json::Value| Endpoint::parse(&v).is_err();
        assert!(bad(json!({"urls": ["http://203.0.113.7:8443"], "tls": {"mode": "public"}, "updated_at": "x"})));
        assert!(bad(json!({"urls": ["https://203.0.113.7:8443/x"], "tls": {"mode": "public"}, "updated_at": "x"})));
        assert!(bad(json!({"urls": ["https://u:p@203.0.113.7:8443"], "tls": {"mode": "public"}, "updated_at": "x"})));
        assert!(bad(json!({"urls": [], "tls": {"mode": "public"}, "updated_at": "x"})));
        assert!(bad(json!({"urls": ["https://a:1", "https://b:1", "https://c:1"], "tls": {"mode": "public"}, "updated_at": "x"})));
        assert!(bad(json!({"urls": ["https://a:1"], "tls": {"mode": "pinned", "ca_pem": []}, "updated_at": "x"})));
        assert!(bad(json!({"urls": ["https://a:1"], "tls": {"mode": "pinned", "ca_pem": ["not a pem"]}, "updated_at": "x"})));
        assert!(bad(json!({"urls": ["https://a:1"], "tls": {"mode": "none"}, "updated_at": "x"})));
    }
}
