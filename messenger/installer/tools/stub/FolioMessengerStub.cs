// Folio 메신저 설치 스크립트 시험용 가짜 실행 파일.
// 진짜 서버(folio-messenger.exe)가 아직 없으므로 설치·운영 스크립트가 부르는 하위 명령의 "계약"만 흉내 낸다.
// 실행 파일 이름으로 역할이 바뀐다:
//   folio-messenger.exe  : 서버 하위 명령(계약: messenger/installer/README.md)
//   caddy.exe            : validate → 0, run → 멈출 때까지 대기
//   winsw.exe, FolioMessenger*.exe : install/uninstall → 0
//   initdb.exe           : -D <폴더>에 PG_VERSION·postgresql.conf를 만든다(--pwfile 필요)
//   pg_ctl.exe, postgres.exe, pg_dump.exe, pg_restore.exe, postgrest.exe : 0 (시험에서는 서비스가 가짜라 실행되지 않는다)
// FM_FAKE_STATE가 있으면 부른 명령을 <그 파일>.calls에 한 줄씩 적는다(시험이 순서를 본다).
// 암호화는 하지 않는다. 백업 암호 확인은 SHA-256 비교로 흉내 낸다. 시험 밖에서 쓰지 않는다.
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

public static class FolioMessengerStub
{
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
    static readonly UTF8Encoding Utf8 = new UTF8Encoding(false);

    public static int Main(string[] args)
    {
        Console.OutputEncoding = Utf8;
        string self = Path.GetFileNameWithoutExtension(System.Reflection.Assembly.GetExecutingAssembly().Location).ToLowerInvariant();
        try
        {
            Record(self, args);
            if (self == "caddy") return Caddy(args);
            if (self == "winsw" || (self.StartsWith("folio") && self != "folio-messenger")) return 0;   // WinSW 래퍼(FolioMessenger.exe, FolioServer.exe …)
            if (self == "initdb") return Initdb(args);
            if (self == "pg_ctl" || self == "postgres" || self == "pg_dump" || self == "pg_restore" || self == "postgrest") return 0;
            return Server(args);
        }
        catch (Exception e)
        {
            Out(new Dictionary<string, object> { { "ok", false }, { "error", e.Message } });
            return 1;
        }
    }

    static void Record(string self, string[] args)
    {
        string fake = Environment.GetEnvironmentVariable("FM_FAKE_STATE");
        if (string.IsNullOrEmpty(fake)) return;
        try { File.AppendAllText(fake + ".calls", self + " " + string.Join(" ", args) + "\n", Utf8); } catch { }
    }

    static int Initdb(string[] args)
    {
        string dir = Arg(args, "-D");
        string pw = args.Where(a => a.StartsWith("--pwfile=")).Select(a => a.Substring(9)).FirstOrDefault();
        if (dir == null || pw == null || !File.Exists(pw) || File.ReadAllText(pw).Trim().Length < 16) { Console.Error.WriteLine("initdb: -D and --pwfile required"); return 1; }
        if (Directory.Exists(dir) && Directory.GetFileSystemEntries(dir).Length > 0) { Console.Error.WriteLine("initdb: directory not empty"); return 1; }
        Directory.CreateDirectory(dir);
        File.WriteAllText(Path.Combine(dir, "PG_VERSION"), "17\n", Utf8);
        File.WriteAllText(Path.Combine(dir, "postgresql.conf"), "# stub postgresql.conf\n", Utf8);
        File.WriteAllText(Path.Combine(dir, "pg_hba.conf"), "# stub\n", Utf8);
        return 0;
    }

    static int Caddy(string[] args)
    {
        if (args.Length > 0 && args[0] == "run") { while (true) Thread.Sleep(60000); }
        return 0;
    }

    static string Arg(string[] args, string name)
    {
        for (int i = 0; i < args.Length - 1; i++) if (args[i] == name) return args[i + 1];
        return null;
    }
    static bool Flag(string[] args, string name) { return args.Contains(name); }

    static void Out(object o) { Console.WriteLine(Json.Serialize(o)); }

    static Dictionary<string, object> ReadJson(string path)
    {
        if (!File.Exists(path)) return null;
        return Json.Deserialize<Dictionary<string, object>>(File.ReadAllText(path, Encoding.UTF8));
    }

    static void WriteJson(string path, object o)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(path));
        string tmp = path + ".tmp";
        File.WriteAllText(tmp, Json.Serialize(o), Utf8);
        if (File.Exists(path)) File.Delete(path);
        File.Move(tmp, path);
    }

    static string Sha256(string text)
    {
        using (var sha = SHA256.Create())
            return string.Concat(sha.ComputeHash(Utf8.GetBytes(text)).Select(b => b.ToString("x2")));
    }

    static string Sha256File(string path)
    {
        using (var sha = SHA256.Create())
        using (var fs = File.OpenRead(path))
            return string.Concat(sha.ComputeHash(fs).Select(b => b.ToString("x2")));
    }

    static string ReadPassphrase()
    {
        string line = Console.In.ReadLine();
        if (string.IsNullOrEmpty(line)) throw new Exception("passphrase required on stdin");
        return line;
    }

    static Dictionary<string, object> Versions()
    {
        string dir = Path.GetDirectoryName(System.Reflection.Assembly.GetExecutingAssembly().Location);
        return ReadJson(Path.Combine(dir, "versions.json")) ?? new Dictionary<string, object>();
    }

    static string CloudDir(Dictionary<string, object> cfg) { return Path.Combine((string)cfg["cloud_dir"], "FolioMessenger"); }

    static int Server(string[] args)
    {
        if (args.Length == 0) throw new Exception("command required");
        string cmd = args[0];
        string cfgPath = Arg(args, "--config");
        Dictionary<string, object> cfg = cfgPath != null ? ReadJson(cfgPath) : null;
        switch (cmd)
        {
            case "version":
                {
                    var v = Versions();
                    Out(new Dictionary<string, object> { { "ok", true }, { "version", v.ContainsKey("server_version") ? v["server_version"] : "0.0.0" }, { "schema", v.ContainsKey("schema") ? v["schema"] : 1 }, { "stub", true } });
                    return 0;
                }
            case "check-config":
            case "config-validate":
                {
                    if (cfg == null) throw new Exception("config not found");
                    foreach (var k in new[] { "public_ip", "external_port", "server_port", "internal_port", "listen", "aud", "ticket_public_keys", "data_dir", "log_dir", "cloud_dir", "proxy_secret_file" })
                        if (!cfg.ContainsKey(k) || cfg[k] == null) { Out(new Dictionary<string, object> { { "ok", false }, { "error", "missing " + k } }); return 2; }
                    // 진짜 서버처럼 프록시 비밀 파일을 읽는다(없으면 실패)
                    if (!File.Exists((string)cfg["proxy_secret_file"])) { Out(new Dictionary<string, object> { { "ok", false }, { "error", "ENOENT proxy_secret_file" } }); return 1; }
                    Out(new Dictionary<string, object> { { "ok", true } });
                    return 0;
                }
            case "backup-keygen":
                {
                    string outPath = Arg(args, "--recovery-out");
                    if (File.Exists(outPath)) throw new Exception("recovery key exists; refusing to overwrite");
                    string pass = ReadPassphrase();
                    Directory.CreateDirectory(Path.GetDirectoryName(outPath));
                    File.WriteAllText(outPath, "STUB-AGE-RECOVERY\n" + Sha256("salt:" + pass) + "\n", Utf8);
                    Out(new Dictionary<string, object> { { "ok", true }, { "public_key", "age1stub" + Sha256(outPath).Substring(0, 20) } });
                    return 0;
                }
            case "backup-key-info":
                {
                    string rk = Arg(args, "--recovery");
                    if (!CheckPass(rk, ReadPassphrase())) { Out(new Dictionary<string, object> { { "ok", false }, { "error", "bad passphrase" } }); return 3; }
                    Out(new Dictionary<string, object> { { "ok", true }, { "public_key", "age1stub" + Sha256(rk).Substring(0, 20) } });
                    return 0;
                }
            case "backup-service":
                {
                    if (Flag(args, "--once")) { BackupOnce(cfg); return 0; }
                    while (true) { try { BackupOnce(cfg); } catch { } Thread.Sleep(5000); }
                }
            case "backup-verify":
                {
                    string cloud = CloudDir(cfg);
                    if (!CheckPass(Path.Combine(cloud, "recovery-key.age"), ReadPassphrase())) { Out(new Dictionary<string, object> { { "ok", false }, { "error", "bad passphrase" } }); return 3; }
                    var dbs = Directory.Exists(Path.Combine(cloud, "db")) ? Directory.GetFiles(Path.Combine(cloud, "db"), "*.db.age") : new string[0];
                    if (dbs.Length == 0) { Out(new Dictionary<string, object> { { "ok", false }, { "error", "no backup" } }); return 4; }
                    Out(new Dictionary<string, object> { { "ok", true }, { "checked", dbs.Length } });
                    return 0;
                }
            case "backup-list":
                {
                    string db = Path.Combine(CloudDir(cfg), "db");
                    var dates = Directory.Exists(db) ? Directory.GetFiles(db, "*.db.age").Select(f => Path.GetFileName(f).Replace(".db.age", "")).OrderBy(x => x).ToArray() : new string[0];
                    Out(new Dictionary<string, object> { { "ok", true }, { "dates", dates } });
                    return 0;
                }
            case "restore":
                {
                    string date = Arg(args, "--date");
                    string target = Arg(args, "--target");
                    string cloud = CloudDir(cfg);
                    if (!CheckPass(Path.Combine(cloud, "recovery-key.age"), ReadPassphrase())) { Out(new Dictionary<string, object> { { "ok", false }, { "error", "bad passphrase" } }); return 3; }
                    if (!File.Exists(Path.Combine(cloud, "db", date + ".db.age"))) throw new Exception("no backup for " + date);
                    Directory.CreateDirectory(Path.Combine(target, "db"));
                    File.WriteAllText(Path.Combine(target, "db", "messenger.db"), "STUB-DB restored from " + date + "\n", Utf8);
                    var res = new Dictionary<string, object> { { "ok", true }, { "files", 0 }, { "date", date } };
                    if (cfg.ContainsKey("folio") && cfg["folio"] != null)
                    {
                        // 진짜 restore처럼 <target>\folio\에 덤프·첨부·설정을 푼다
                        string f = Path.Combine(target, "folio");
                        Directory.CreateDirectory(Path.Combine(f, "storage", "attachments", "docs", "1"));
                        Directory.CreateDirectory(Path.Combine(f, "config"));
                        File.WriteAllText(Path.Combine(f, "folio.dump"), "PGDMP stub restored " + date + "\n", Utf8);
                        File.WriteAllText(Path.Combine(f, "storage", "attachments", "docs", "1", "a.png"), "PNG stub", Utf8);
                        File.WriteAllText(Path.Combine(f, "config", "jwt-secret"), "restored-jwt-secret-0123456789abcdef0123", Utf8);
                        File.WriteAllText(Path.Combine(f, "config", "messenger-ticket.pem"), "-----BEGIN PRIVATE KEY-----\nrestored\n-----END PRIVATE KEY-----\n", Utf8);
                        res["folio"] = new Dictionary<string, object> { { "files", 1 }, { "config_files", 2 } };
                    }
                    Out(res);
                    return 0;
                }
            case "verify-release":
                {
                    string zip = Arg(args, "--zip"), sig = Arg(args, "--sig");
                    string text = File.ReadAllText(sig).Trim();
                    bool ok = text == "stub-signature " + Sha256File(zip);
                    Out(new Dictionary<string, object> { { "ok", ok } });
                    return ok ? 0 : 5;
                }
            case "rollback-info":
                {
                    bool changed = Environment.GetEnvironmentVariable("FM_STUB_SCHEMA_CHANGED") == "1";
                    Out(new Dictionary<string, object> { { "ok", true }, { "messages_since", 3 }, { "schema_changed", changed } });
                    return 0;
                }
            case "serve":
                return Serve(cfg);
            case "folio-db-passwords":
                {
                    string admin = Arg(args, "--admin-url-file"), dir = Arg(args, "--secrets-dir"), boot = Arg(args, "--bootstrap");
                    if (!File.Exists(admin)) throw new Exception("admin url file missing");
                    if (boot != null && !File.Exists(boot)) throw new Exception("bootstrap missing");
                    Directory.CreateDirectory(dir);
                    var created = new List<string>();
                    foreach (var role in new[] { "postgres", "authenticator", "folio_server", "folio_backup" })
                    {
                        string pf = Path.Combine(dir, role + ".password");
                        if (!File.Exists(pf)) { File.WriteAllText(pf, "stub-" + Guid.NewGuid().ToString("N"), Utf8); created.Add(role); }
                        File.WriteAllText(Path.Combine(dir, role + ".url"), "postgres://" + role + ":" + File.ReadAllText(pf) + "@127.0.0.1:5432/folio", Utf8);
                    }
                    Out(new Dictionary<string, object> { { "ok", true }, { "roles", new[] { "postgres", "authenticator", "folio_server", "folio_backup" } }, { "created", created.ToArray() } });
                    return 0;
                }
            case "folio-db-migrate":
                {
                    string admin = Arg(args, "--admin-url-file"), owner = Arg(args, "--owner-url-file"), mig = Arg(args, "--migrations");
                    if (!File.Exists(admin) || !File.Exists(owner)) throw new Exception("url file missing");
                    if (!File.Exists(Arg(args, "--bootstrap"))) throw new Exception("bootstrap missing");
                    if (Environment.GetEnvironmentVariable("FM_STUB_FOLIO_MIGRATE_FAIL") == "1") throw new Exception("migration failed (stub)");
                    // 넣은 마이그레이션 목록을 비밀 폴더 옆 파일로 흉내 낸다(진짜는 DB의 표)
                    string done = Path.Combine(Path.GetDirectoryName(admin), "stub-migrated.txt");
                    var have = File.Exists(done) ? new HashSet<string>(File.ReadAllLines(done)) : new HashSet<string>();
                    var files = Directory.GetFiles(mig, "*.sql").Select(Path.GetFileName).OrderBy(x => x, StringComparer.Ordinal).ToArray();
                    var applied = files.Where(f => !have.Contains(f)).ToArray();
                    File.AppendAllLines(done, applied);
                    Out(new Dictionary<string, object> { { "ok", true }, { "applied", applied }, { "skipped", files.Length - applied.Length }, { "created", have.Count == 0 } });
                    return 0;
                }
            case "folio-check-config":
                {
                    if (cfg == null) throw new Exception("config not found");
                    foreach (var k in new[] { "anon_key", "jwt_secret_file", "db_url_file", "storage_dir" })
                        if (!cfg.ContainsKey(k) || cfg[k] == null) { Out(new Dictionary<string, object> { { "ok", false }, { "error", "missing " + k } }); return 2; }
                    foreach (var k in new[] { "jwt_secret_file", "db_url_file" })
                        if (!File.Exists((string)cfg[k])) { Out(new Dictionary<string, object> { { "ok", false }, { "error", "ENOENT " + k } }); return 1; }
                    if (!Directory.Exists((string)cfg["storage_dir"])) { Out(new Dictionary<string, object> { { "ok", false }, { "error", "저장 폴더가 없습니다." } }); return 1; }
                    var fn = cfg.ContainsKey("functions") ? cfg["functions"] as Dictionary<string, object> : null;
                    var tk = fn != null && fn.ContainsKey("messenger_ticket") ? fn["messenger_ticket"] as Dictionary<string, object> : null;
                    bool ticket = tk != null && File.Exists((string)tk["private_key_file"]);
                    Out(new Dictionary<string, object> { { "ok", true }, { "ticket", ticket } });
                    return 0;
                }
            case "folio-dump-db":
                {
                    string outPath = Arg(args, "--out");
                    if (File.Exists(outPath)) throw new Exception("사본 파일이 이미 있습니다.");
                    Directory.CreateDirectory(Path.GetDirectoryName(outPath));
                    File.WriteAllText(outPath, "PGDMP stub " + DateTime.Now.ToString("o") + "\n", Utf8);
                    Out(new Dictionary<string, object> { { "ok", true }, { "bytes", new FileInfo(outPath).Length } });
                    return 0;
                }
            case "folio-restore-db":
                {
                    string dump = Arg(args, "--dump");
                    if (!File.Exists(dump)) throw new Exception("dump missing: " + dump);
                    if (!Directory.Exists(Arg(args, "--pg-bin"))) throw new Exception("pg-bin missing");
                    Out(new Dictionary<string, object> { { "ok", true }, { "restored", "folio" }, { "previous", "folio_before_" + DateTime.Now.ToString("yyyyMMddHHmmss") }, { "profiles", 2 } });
                    return 0;
                }
            case "folio-import":
                {
                    // 이전 묶음 가져오기 흉내: 복구 키 암호 확인 → 저장 폴더에 첨부 하나 → 결과. 점검 실패는 FM_STUB_FOLIO_IMPORT=mismatch
                    string bundle = Arg(args, "--bundle"), storage = Arg(args, "--storage-dir"), work = Arg(args, "--work");
                    if (!File.Exists(Path.Combine(bundle, "manifest.json.age"))) throw new Exception("이전 묶음 폴더가 아닙니다.");
                    if (!CheckPass(Arg(args, "--recovery"), ReadPassphrase())) { Out(new Dictionary<string, object> { { "ok", false }, { "error", "bad passphrase" } }); return 3; }
                    if (!Directory.Exists(work)) throw new Exception("work dir missing");
                    if (!Directory.Exists(Arg(args, "--pg-bin"))) throw new Exception("pg-bin missing");
                    string mode = Environment.GetEnvironmentVariable("FM_STUB_FOLIO_IMPORT") ?? "";
                    if (mode == "notempty") throw new Exception("대상 Folio DB가 비어 있지 않습니다(계정 2, 첨부 0). 새로 설치한 서버에만 넣습니다.");
                    string dest = Path.Combine(storage, "attachments", "docs", "1");
                    Directory.CreateDirectory(dest);
                    File.WriteAllText(Path.Combine(dest, "a.png"), "png", Utf8);
                    bool bad = mode == "mismatch";
                    Out(new Dictionary<string, object> { { "ok", !bad }, { "problems", bad ? new[] { "행 수 다름: public.documents 1/2" } : new string[0] },
                        { "tables", 37 }, { "rows", 2136 }, { "files", 1 }, { "previous", null }, { "source_host", "stub.pooler.example" } });
                    return bad ? 5 : 0;
                }
            default:
                throw new Exception("unknown command " + cmd);
        }
    }

    static bool CheckPass(string recoveryPath, string pass)
    {
        if (!File.Exists(recoveryPath)) return false;
        var lines = File.ReadAllLines(recoveryPath);
        return lines.Length >= 2 && lines[1].Trim() == Sha256("salt:" + pass);
    }

    static void BackupOnce(Dictionary<string, object> cfg)
    {
        string data = (string)cfg["data_dir"];
        string req = Path.Combine(data, "backups", "run-now.json");
        var r = ReadJson(req);
        if (r == null) return;
        string cloud = CloudDir(cfg);
        string date = DateTime.Now.ToString("yyyy-MM-dd");
        string dbOut = Path.Combine(cloud, "db", date + ".db.age");
        Directory.CreateDirectory(Path.GetDirectoryName(dbOut));
        if (!File.Exists(dbOut)) File.WriteAllText(dbOut, "STUB-ENCRYPTED-DB " + date + "\n", Utf8);
        string man = Path.Combine(cloud, "manifest", date + ".json.age");
        Directory.CreateDirectory(Path.GetDirectoryName(man));
        if (!File.Exists(man)) File.WriteAllText(man, "STUB-ENCRYPTED-MANIFEST\n", Utf8);
        WriteJson(Path.Combine(data, "backups", "last_backup.json"), new Dictionary<string, object> {
            { "request_id", r.ContainsKey("request_id") ? r["request_id"] : null },
            { "ok", true }, { "finished_at", DateTime.Now.ToString("yyyy-MM-ddTHH:mm:sszzz") },
            { "db_snapshot", date + ".db.age" }, { "files_added", 0 } });
        File.Delete(req);
    }

    static int Serve(Dictionary<string, object> cfg)
    {
        // 진짜 서버처럼 listen.port에서 듣는다(installer가 internal_port에서 만든다).
        int port = Convert.ToInt32(((Dictionary<string, object>)cfg["listen"])["port"]);
        string secret = File.ReadAllText((string)cfg["proxy_secret_file"]).Trim();
        string version = (string)(Versions().ContainsKey("server_version") ? Versions()["server_version"] : "0.0.0");
        string data = (string)cfg["data_dir"];
        string logDir = cfg.ContainsKey("log_dir") ? (string)cfg["log_dir"] : null;
        var listener = new TcpListener(IPAddress.Loopback, port);
        listener.Start();
        var started = DateTime.Now;
        new Thread(() => {
            while (true)
            {
                try { WriteJson(Path.Combine(data, "run", "status.json"), new Dictionary<string, object> { { "connections", 0 }, { "updated_at", DateTime.Now.ToString("o") }, { "db_bytes", 0 }, { "files_bytes", 0 }, { "version", version } }); } catch { }
                Thread.Sleep(30000);
            }
        }) { IsBackground = true }.Start();
        while (true)
        {
            using (var client = listener.AcceptTcpClient())
            {
                try
                {
                    var stream = client.GetStream();
                    var reader = new StreamReader(stream, Encoding.ASCII);
                    string first = reader.ReadLine() ?? "";
                    string got = null; string line;
                    while (!string.IsNullOrEmpty(line = reader.ReadLine()))
                    {
                        int c = line.IndexOf(':');
                        if (c > 0 && line.Substring(0, c).Trim().Equals("X-Folio-Proxy-Secret", StringComparison.OrdinalIgnoreCase)) got = line.Substring(c + 1).Trim();
                    }
                    bool ok = got == secret;
                    string body = ok ? Json.Serialize(new Dictionary<string, object> { { "ok", true }, { "version", version } }) : "{\"error\":\"forbidden\"}";
                    string resp = (ok ? "HTTP/1.1 200 OK" : "HTTP/1.1 403 Forbidden") + "\r\nContent-Type: application/json\r\nContent-Length: " + body.Length + "\r\nConnection: close\r\n\r\n" + body;
                    var bytes = Encoding.ASCII.GetBytes(resp);
                    stream.Write(bytes, 0, bytes.Length);
                    if (logDir != null)
                    {
                        try
                        {
                            Directory.CreateDirectory(logDir);
                            File.AppendAllText(Path.Combine(logDir, "messenger-" + DateTime.Now.ToString("yyyy-MM-dd") + ".log"),
                                Json.Serialize(new Dictionary<string, object> { { "t", DateTime.Now.ToString("o") }, { "path", first.Split(' ').Length > 1 ? first.Split(' ')[1] : "" }, { "status", ok ? 200 : 403 } }) + "\n", Utf8);
                        }
                        catch { }
                    }
                }
                catch { }
            }
        }
    }
}
