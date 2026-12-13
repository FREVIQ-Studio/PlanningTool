//! 경로 표: messenger/protocol/src/http.ts ROUTES와 같은 값이다(설계 7.1, 9.3).
//! 화면은 경로 이름(ROUTES의 키)만 넘긴다. 메서드·경로·쓰기 여부는 여기서 정해지므로 화면이 임의의 경로·호스트를 고르지 못한다.
//! 계약 스냅샷(messenger/protocol/test/__snapshots__/protocol.v1.json)과 같은지 시험이 확인한다.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Method {
    Get,
    Post,
    Patch,
    Put,
    Delete,
}

impl Method {
    #[allow(dead_code)]
    pub fn as_str(self) -> &'static str {
        match self {
            Method::Get => "GET",
            Method::Post => "POST",
            Method::Patch => "PATCH",
            Method::Put => "PUT",
            Method::Delete => "DELETE",
        }
    }
}

/// none: 인증 전 경로. session: 세션. admin: 사람 admin + 재확인 30분 안
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Auth {
    None,
    Session,
    Admin,
}

#[derive(Clone, Copy, Debug)]
pub struct Route {
    /// ROUTES의 키(화면이 넘기는 이름)
    pub name: &'static str,
    /// 멱등 키·입력 해시의 op
    pub op: &'static str,
    pub method: Method,
    pub path: &'static str,
    pub auth: Auth,
    /// true면 x-pt-request-id·x-pt-input-hash를 붙인다
    pub write: bool,
}

pub const ROUTES: &[Route] = &[
    Route { name: "health", op: "health", method: Method::Get, path: "/healthz", auth: Auth::None, write: false },
    Route { name: "meta", op: "meta", method: Method::Get, path: "/v1/meta", auth: Auth::None, write: false },
    Route { name: "authTicket", op: "auth.ticket", method: Method::Post, path: "/v1/auth/ticket", auth: Auth::None, write: false },
    Route { name: "authReverify", op: "auth.reverify", method: Method::Post, path: "/v1/auth/reverify", auth: Auth::Session, write: false },
    Route { name: "authLogout", op: "auth.logout", method: Method::Post, path: "/v1/auth/logout", auth: Auth::Session, write: false },
    Route { name: "sessionList", op: "sessions.list", method: Method::Get, path: "/v1/auth/sessions", auth: Auth::Session, write: false },
    Route { name: "sessionRevoke", op: "sessions.revoke", method: Method::Delete, path: "/v1/auth/sessions/{session_id}", auth: Auth::Session, write: false },
    Route { name: "sync", op: "sync", method: Method::Get, path: "/v1/sync", auth: Auth::Session, write: false },
    Route { name: "userList", op: "users.list", method: Method::Get, path: "/v1/users", auth: Auth::Session, write: false },
    Route { name: "channelList", op: "channels.list", method: Method::Get, path: "/v1/channels", auth: Auth::Session, write: false },
    Route { name: "channelCreate", op: "channels.create", method: Method::Post, path: "/v1/channels", auth: Auth::Session, write: true },
    Route { name: "dmOpen", op: "dms.open", method: Method::Post, path: "/v1/dms", auth: Auth::Session, write: true },
    Route { name: "channelGet", op: "channels.get", method: Method::Get, path: "/v1/channels/{channel_id}", auth: Auth::Session, write: false },
    Route { name: "channelUpdate", op: "channels.update", method: Method::Patch, path: "/v1/channels/{channel_id}", auth: Auth::Session, write: true },
    Route { name: "channelArchive", op: "channels.archive", method: Method::Post, path: "/v1/channels/{channel_id}/archive", auth: Auth::Session, write: true },
    Route { name: "channelJoin", op: "channels.join", method: Method::Post, path: "/v1/channels/{channel_id}/join", auth: Auth::Session, write: true },
    Route { name: "channelLeave", op: "channels.leave", method: Method::Post, path: "/v1/channels/{channel_id}/leave", auth: Auth::Session, write: true },
    Route { name: "channelMembers", op: "channels.members", method: Method::Get, path: "/v1/channels/{channel_id}/members", auth: Auth::Session, write: false },
    Route { name: "channelInvite", op: "channels.invite", method: Method::Post, path: "/v1/channels/{channel_id}/members", auth: Auth::Session, write: true },
    Route { name: "channelKick", op: "channels.kick", method: Method::Delete, path: "/v1/channels/{channel_id}/members/{user_id}", auth: Auth::Session, write: true },
    Route { name: "channelMyPrefs", op: "channels.my_prefs", method: Method::Patch, path: "/v1/channels/{channel_id}/me", auth: Auth::Session, write: true },
    Route { name: "channelDecline", op: "channels.decline_invite", method: Method::Post, path: "/v1/channels/{channel_id}/invite/decline", auth: Auth::Session, write: true },
    Route { name: "channelOrder", op: "channels.order", method: Method::Put, path: "/v1/me/channel-order", auth: Auth::Session, write: true },
    Route { name: "voiceJoin", op: "voice.join", method: Method::Post, path: "/v1/channels/{channel_id}/voice/join", auth: Auth::Session, write: false },
    Route { name: "callStart", op: "calls.start", method: Method::Post, path: "/v1/channels/{channel_id}/call", auth: Auth::Session, write: false },
    Route { name: "callAnswer", op: "calls.answer", method: Method::Post, path: "/v1/channels/{channel_id}/call/answer", auth: Auth::Session, write: false },
    Route { name: "callDecline", op: "calls.decline", method: Method::Post, path: "/v1/channels/{channel_id}/call/decline", auth: Auth::Session, write: false },
    Route { name: "callEnd", op: "calls.end", method: Method::Post, path: "/v1/channels/{channel_id}/call/end", auth: Auth::Session, write: false },
    Route { name: "markRead", op: "channels.mark_read", method: Method::Post, path: "/v1/channels/{channel_id}/read", auth: Auth::Session, write: true },
    Route { name: "messageList", op: "messages.list", method: Method::Get, path: "/v1/channels/{channel_id}/messages", auth: Auth::Session, write: false },
    Route { name: "messageSend", op: "messages.send", method: Method::Post, path: "/v1/channels/{channel_id}/messages", auth: Auth::Session, write: true },
    Route { name: "messageGet", op: "messages.get", method: Method::Get, path: "/v1/messages/{message_id}", auth: Auth::Session, write: false },
    Route { name: "messageEdit", op: "messages.edit", method: Method::Patch, path: "/v1/messages/{message_id}", auth: Auth::Session, write: true },
    Route { name: "messageDelete", op: "messages.delete", method: Method::Delete, path: "/v1/messages/{message_id}", auth: Auth::Session, write: true },
    Route { name: "replies", op: "messages.replies", method: Method::Get, path: "/v1/messages/{message_id}/replies", auth: Auth::Session, write: false },
    Route { name: "reactionAdd", op: "reactions.add", method: Method::Post, path: "/v1/messages/{message_id}/reactions", auth: Auth::Session, write: true },
    Route { name: "pinList", op: "pins.list", method: Method::Get, path: "/v1/channels/{channel_id}/pins", auth: Auth::Session, write: false },
    Route { name: "pinAdd", op: "pins.add", method: Method::Put, path: "/v1/messages/{message_id}/pin", auth: Auth::Session, write: true },
    Route { name: "pinRemove", op: "pins.remove", method: Method::Delete, path: "/v1/messages/{message_id}/pin", auth: Auth::Session, write: true },
    Route { name: "savedList", op: "saved.list", method: Method::Get, path: "/v1/saved", auth: Auth::Session, write: false },
    Route { name: "savedAdd", op: "saved.add", method: Method::Put, path: "/v1/messages/{message_id}/saved", auth: Auth::Session, write: true },
    Route { name: "savedRemove", op: "saved.remove", method: Method::Delete, path: "/v1/messages/{message_id}/saved", auth: Auth::Session, write: true },
    Route { name: "reactionRemove", op: "reactions.remove", method: Method::Delete, path: "/v1/messages/{message_id}/reactions/{emoji}", auth: Auth::Session, write: true },
    Route { name: "unread", op: "unread", method: Method::Get, path: "/v1/unread", auth: Auth::Session, write: false },
    Route { name: "inbox", op: "inbox", method: Method::Get, path: "/v1/inbox", auth: Auth::Session, write: false },
    Route { name: "threadList", op: "threads.list", method: Method::Get, path: "/v1/threads", auth: Auth::Session, write: false },
    Route { name: "threadRead", op: "threads.read", method: Method::Post, path: "/v1/threads/{message_id}/read", auth: Auth::Session, write: true },
    Route { name: "threadSubscribe", op: "threads.subscribe", method: Method::Put, path: "/v1/threads/{message_id}/subscription", auth: Auth::Session, write: true },
    Route { name: "threadUnsubscribe", op: "threads.unsubscribe", method: Method::Delete, path: "/v1/threads/{message_id}/subscription", auth: Auth::Session, write: true },
    Route { name: "search", op: "search", method: Method::Get, path: "/v1/search", auth: Auth::Session, write: false },
    Route { name: "refMessages", op: "refs.messages", method: Method::Get, path: "/v1/refs", auth: Auth::Session, write: false },
    Route { name: "fileUpload", op: "files.upload", method: Method::Post, path: "/v1/files", auth: Auth::Session, write: true },
    Route { name: "fileMeta", op: "files.meta", method: Method::Get, path: "/v1/files/{file_id}/meta", auth: Auth::Session, write: false },
    Route { name: "fileGet", op: "files.get", method: Method::Get, path: "/v1/files/{file_id}", auth: Auth::Session, write: false },
    Route { name: "prefsGet", op: "prefs.get", method: Method::Get, path: "/v1/prefs", auth: Auth::Session, write: false },
    Route { name: "prefsUpdate", op: "prefs.update", method: Method::Patch, path: "/v1/prefs", auth: Auth::Session, write: true },
    Route { name: "statusList", op: "status.list", method: Method::Get, path: "/v1/statuses", auth: Auth::Session, write: false },
    Route { name: "statusSet", op: "status.set", method: Method::Put, path: "/v1/me/status", auth: Auth::Session, write: true },
    Route { name: "adminStats", op: "admin.stats", method: Method::Get, path: "/v1/admin/stats", auth: Auth::Admin, write: false },
];

pub fn find(name: &str) -> Option<&'static Route> {
    ROUTES.iter().find(|r| r.name == name)
}

/// 경로의 {이름} 자리 목록
pub fn placeholders(path: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let mut rest = path;
    while let Some(a) = rest.find('{') {
        let Some(b) = rest[a..].find('}') else { break };
        out.push(&rest[a + 1..a + b]);
        rest = &rest[a + b + 1..];
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 계약 스냅샷과 경로 표가 같은지(경로 이름·op·메서드·경로·인증·쓰기)
    #[test]
    fn matches_protocol_snapshot() {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../messenger/protocol/test/__snapshots__/protocol.v1.json");
        let snap: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(path).expect("계약 스냅샷")).unwrap();
        let routes = snap["routes"].as_object().unwrap();
        assert_eq!(routes.len(), ROUTES.len(), "경로 수가 다릅니다");
        for (name, r) in routes {
            let mine = find(name).unwrap_or_else(|| panic!("경로가 없습니다: {name}"));
            assert_eq!(mine.op, r["op"], "{name}");
            assert_eq!(mine.method.as_str(), r["method"], "{name}");
            assert_eq!(mine.path, r["path"], "{name}");
            assert_eq!(mine.write, r["write"], "{name}");
            let auth = match mine.auth { Auth::None => "none", Auth::Session => "session", Auth::Admin => "admin" };
            assert_eq!(auth, r["auth"], "{name}");
        }
        assert_eq!(snap["headers"]["requestId"], crate::chat::http::HDR_REQUEST_ID);
        assert_eq!(snap["headers"]["inputHash"], crate::chat::http::HDR_INPUT_HASH);
        assert_eq!(snap["headers"]["fileName"], crate::chat::http::HDR_FILE_NAME);
        assert_eq!(snap["headers"]["fileSha256"], crate::chat::http::HDR_FILE_SHA256);
        assert_eq!(snap["headers"]["clientFeatures"], crate::chat::http::HDR_CLIENT_FEATURES);
        let known: Vec<&str> = snap["client_features"].as_object().unwrap().values().filter_map(|v| v.as_str()).collect();
        assert_eq!(known, crate::chat::http::CLIENT_FEATURES);
        assert_eq!(snap["ws_close"]["SESSION_EXPIRED"], crate::chat::ws::CLOSE_SESSION_EXPIRED);
        assert_eq!(snap["ws_close"]["FORBIDDEN"], crate::chat::ws::CLOSE_FORBIDDEN);
        assert_eq!(snap["ws_close"]["PROTOCOL_TOO_OLD"], crate::chat::ws::CLOSE_PROTOCOL_TOO_OLD);
        assert_eq!(snap["ws_close"]["SERVER_RESTART"], crate::chat::ws::CLOSE_SERVER_RESTART);
        assert_eq!(snap["limits"]["fileBytesMax"], crate::chat::files::FILE_BYTES_MAX);
        assert_eq!(snap["ws_path"], "/v1/ws");
    }

    #[test]
    fn placeholders_are_listed() {
        assert_eq!(placeholders("/v1/messages/{message_id}/reactions/{emoji}"), vec!["message_id", "emoji"]);
        assert!(placeholders("/v1/sync").is_empty());
    }
}
