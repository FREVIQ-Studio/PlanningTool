//! 메신저 알림 (설계 8.1). notification 이벤트가 오면 Rust가 바로 Folio 알림 창으로 띄운다(숨은 창에서도, 0.6.3).
//! - 지금 보고 있는 채널이고 창이 앞에 있으면 띄우지 않는다.
//! - 같은 메시지는 한 번만. 잠깐 사이에 3건이 넘으면 요약 한 건(기존 planToasts와 같은 기준).
//! - 제목은 보낸 사람, 채널 표시는 따로("#채널", "DM", "#채널 · 스레드"), 본문 200자. 누르면 /chat/c/<채널>?m=<메시지>로 이동한다.
use std::collections::VecDeque;

use serde_json::Value;

pub const SUMMARY_LIMIT: usize = 3;
const SEEN_MAX: usize = 500;

#[derive(Debug, Clone, PartialEq)]
pub struct Toast {
    pub title: String,
    pub body: String,
    pub path: String,
    /// 알림 창 카드 종류(mention · dm · message). 소리를 고르는 데 쓴다
    pub kind: &'static str,
    /// 아바타 글자에 쓸 보낸 사람(요약이면 없음)
    pub author: Option<String>,
    /// 채널 표시(요약이면 없음)
    pub channel: Option<String>,
    /// 빠른 답장·읽음 처리에 쓸 메시지(요약이면 없음)
    pub chat: Option<crate::popup::ChatRef>,
}

impl Toast {
    pub fn notice(self) -> crate::popup::Notice {
        crate::popup::Notice {
            kind: self.kind.into(),
            title: self.title,
            body: self.body,
            path: Some(self.path).filter(|p| crate::app_path_ok(p)),
            author: self.author,
            channel: self.channel,
            chat: self.chat,
            ..Default::default()
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Item {
    pub message_id: u64,
    pub channel_id: u64,
    pub thread_root_id: Option<u64>,
    pub kind: String,
    pub channel_kind: String,
    pub channel_name: Option<String>,
    pub author_name: String,
    pub author_is_ai: bool,
    pub preview: String,
}

impl Item {
    pub fn from_json(v: &Value) -> Option<Item> {
        Some(Item {
            message_id: v.get("message_id")?.as_u64()?,
            channel_id: v.get("channel_id")?.as_u64()?,
            thread_root_id: v.get("thread_root_id").and_then(|x| x.as_u64()),
            kind: v.get("kind")?.as_str()?.to_string(),
            channel_kind: v.get("channel_kind").and_then(|x| x.as_str()).unwrap_or("public").to_string(),
            channel_name: v.get("channel_name").and_then(|x| x.as_str()).map(str::to_string),
            author_name: v.get("author_name").and_then(|x| x.as_str()).unwrap_or("").to_string(),
            author_is_ai: v.get("author_is_ai").and_then(|x| x.as_bool()).unwrap_or(false),
            preview: v.get("preview").and_then(|x| x.as_str()).unwrap_or("").to_string(),
        })
    }

    pub fn path(&self) -> String {
        match self.thread_root_id {
            Some(root) => format!("/chat/c/{}?m={}&t={root}", self.channel_id, self.message_id),
            None => format!("/chat/c/{}?m={}", self.channel_id, self.message_id),
        }
    }

    pub fn toast(&self) -> Toast {
        let author = if self.author_is_ai { format!("{} (AI)", self.author_name) } else { self.author_name.clone() };
        let place = match self.channel_kind.as_str() {
            "dm" => "DM".to_string(),
            "group_dm" => "그룹 DM".to_string(),
            _ => format!("#{}", self.channel_name.as_deref().unwrap_or("채널")),
        };
        let place = if self.thread_root_id.is_some() { format!("{place} · 스레드") } else { place };
        Toast {
            title: if author.is_empty() { "새 메시지".into() } else { author },
            body: self.preview.chars().take(200).collect(),
            path: self.path(),
            kind: crate::popup::kind_of(&self.kind),
            author: Some(self.author_name.clone()).filter(|a| !a.is_empty()),
            channel: Some(place),
            chat: Some(crate::popup::ChatRef { channel_id: self.channel_id, message_id: self.message_id, thread_root_id: self.thread_root_id }),
        }
    }
}

/// 모인 알림을 토스트로 바꾼다. SUMMARY_LIMIT건을 넘으면 요약 한 건
pub fn plan(items: &[Item]) -> Vec<Toast> {
    if items.len() <= SUMMARY_LIMIT {
        return items.iter().map(Item::toast).collect();
    }
    let mentions = items.iter().filter(|i| i.kind == "mention").count();
    let dms = items.iter().filter(|i| i.kind == "dm").count();
    let mut parts = Vec::new();
    if mentions > 0 {
        parts.push(format!("멘션 {mentions}건"));
    }
    if dms > 0 {
        parts.push(format!("DM {dms}건"));
    }
    let first = items.first().map(|i| i.channel_id);
    let same = items.iter().all(|i| Some(i.channel_id) == first);
    vec![Toast {
        title: format!("새 메시지 {}건", items.len()),
        body: if parts.is_empty() { "메신저에서 확인하세요.".into() } else { parts.join(" · ") },
        path: if same { format!("/chat/c/{}", first.unwrap_or(0)) } else { "/chat".into() },
        kind: if mentions + dms > 0 { if dms > 0 { "dm" } else { "mention" } } else { "message" },
        author: None,
        channel: None,
        chat: None,
    }]
}

/// 띄울지 정하는 상태: 켜짐 여부, 보고 있는 채널, 이미 띄운 메시지
#[derive(Default)]
pub struct Gate {
    pub disabled: bool,
    pub focus_channel: Option<u64>,
    seen: VecDeque<u64>,
}

impl Gate {
    /// 띄울 것이면 true. window_active: 창이 보이고 앞에 있는가
    pub fn admit(&mut self, item: &Item, window_active: bool) -> bool {
        if self.disabled || self.seen.contains(&item.message_id) {
            return false;
        }
        self.seen.push_back(item.message_id);
        if self.seen.len() > SEEN_MAX {
            self.seen.pop_front();
        }
        !(window_active && self.focus_channel == Some(item.channel_id))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn item(id: u64, ch: u64, kind: &str) -> Item {
        Item::from_json(&json!({
            "kind": kind, "channel_id": ch, "channel_kind": if kind == "dm" { "dm" } else { "public" }, "channel_name": "전투-기획",
            "message_id": id, "thread_root_id": null, "author_id": null, "author_name": "김기획", "author_is_ai": false,
            "preview": "확인 부탁드려요", "created_at": "2026-12-11T05:02:00.000Z"
        }))
        .unwrap()
    }

    #[test]
    fn toast_text_and_path() {
        let t = item(101, 12, "mention").toast();
        assert_eq!(t, Toast {
            title: "김기획".into(), body: "확인 부탁드려요".into(), path: "/chat/c/12?m=101".into(),
            kind: "mention", author: Some("김기획".into()), channel: Some("#전투-기획".into()),
            chat: Some(crate::popup::ChatRef { channel_id: 12, message_id: 101, thread_root_id: None }),
        });
        assert_eq!(item(5, 12, "channel_all").toast().kind, "message");
        let mut i = item(102, 12, "thread_reply");
        i.thread_root_id = Some(100);
        i.author_is_ai = true;
        let t = i.toast();
        assert_eq!((t.title.as_str(), t.channel.as_deref(), t.kind), ("김기획 (AI)", Some("#전투-기획 · 스레드"), "reply"));
        assert_eq!(t.chat.unwrap().thread_root_id, Some(100));
        assert_eq!(i.path(), "/chat/c/12?m=102&t=100");
        assert_eq!(item(1, 3, "dm").toast().channel.as_deref(), Some("DM"));
        let n = item(7, 3, "dm").toast().notice();
        assert_eq!((n.kind.as_str(), n.path.as_deref(), n.test), ("dm", Some("/chat/c/3?m=7"), false));
    }

    #[test]
    fn summarizes_over_limit() {
        let few: Vec<_> = (1..=3).map(|n| item(n, 12, "mention")).collect();
        assert_eq!(plan(&few).len(), 3);
        let many = vec![item(1, 12, "mention"), item(2, 12, "dm"), item(3, 13, "channel_all"), item(4, 12, "mention")];
        let p = plan(&many);
        assert_eq!(p.len(), 1);
        assert_eq!(p[0].title, "새 메시지 4건");
        assert_eq!(p[0].body, "멘션 2건 · DM 1건");
        assert_eq!(p[0].path, "/chat");
        assert_eq!(p[0].kind, "dm");
        assert_eq!(p[0].author, None);
        assert_eq!((p[0].channel.clone(), p[0].chat), (None, None));
        let quiet: Vec<_> = (1..=4).map(|n| item(n, 12, "channel_all")).collect();
        assert_eq!(plan(&quiet)[0].kind, "message");
    }

    #[test]
    fn gate_skips_focused_and_duplicates() {
        let mut g = Gate { focus_channel: Some(12), ..Default::default() };
        assert!(!g.admit(&item(1, 12, "mention"), true));
        assert!(g.admit(&item(2, 12, "mention"), false));
        assert!(!g.admit(&item(2, 12, "mention"), false));
        assert!(g.admit(&item(3, 13, "mention"), true));
        g.disabled = true;
        assert!(!g.admit(&item(4, 13, "mention"), false));
    }
}
