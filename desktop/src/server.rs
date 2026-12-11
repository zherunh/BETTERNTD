//! The local HTTP server: embedded WebUI, engine proxy, LAN access and file transfer.

use serde_json::{json, Value};
use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::net::{IpAddr, SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::Sender;
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use crate::config::{Config, SharedConfig};
use crate::engine::Engine;
use crate::util::*;

const INDEX_HTML: &str = include_str!("../../web/index.html");
const MOBILE_HTML: &str = include_str!("../../web/mobile.html");
const APP_CSS: &str = include_str!("../../web/assets/app.css");
const APP_JS: &str = include_str!("../../web/assets/app.js");
const ICONS_JS: &str = include_str!("../../web/assets/icons.js");
const MOBILE_CSS: &str = include_str!("../../web/assets/mobile.css");
const M2_CSS: &str = include_str!("../../web/assets/m2.css");
const M2_JS: &str = include_str!("../../web/assets/m2.js");
const FAVICON: &[u8] = include_bytes!("../assets/app.ico");

pub const APP_NAME: &str = "番茄书库";
pub const APP_ID: &str = "tomato-desk";
pub const APP_VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Debug, Clone, Copy)]
pub enum FocusMsg {
    /// Bring the UI back to the front (opens the browser again).
    Show,
}

pub struct WebState {
    pub root: PathBuf,
    pub engine: Arc<Engine>,
    pub config: SharedConfig,
    pub lan: AtomicBool,
    /// Runtime tray mode. CLI `--no-tray` disables it without changing stored preferences.
    pub tray: bool,
    pub ui_port: u16,
    pub focus: Sender<FocusMsg>,
    pub quit: AtomicBool,
}

impl WebState {
    pub fn lan_enabled(&self) -> bool {
        self.lan.load(Ordering::SeqCst)
    }

    pub fn cfg(&self) -> Config {
        self.config.lock().unwrap().clone()
    }

    pub fn local_url(&self) -> String {
        format!("http://127.0.0.1:{}/", self.ui_port)
    }

    pub fn lan_url(&self) -> Option<String> {
        if !self.lan_enabled() {
            return None;
        }
        lan_ip().map(|ip| format!("http://{ip}:{}/", self.ui_port))
    }

    pub fn mobile_url(&self) -> Option<String> {
        self.lan_url().map(|u| format!("{}?k={}", u, self.cfg().token))
    }

    /// "local" or "lan": which address the launcher should open.
    pub fn default_open(&self) -> String {
        let v = self.cfg().default_open;
        if v == "lan" {
            "lan".into()
        } else {
            "local".into()
        }
    }

    /// The URL a launch / tray "open" should use, falling back to loopback when
    /// the LAN is off or the machine has no usable network address.
    pub fn open_url(&self) -> String {
        if self.default_open() == "lan" {
            if let Some(url) = self.mobile_url() {
                return url;
            }
        }
        self.local_url()
    }

    pub fn share_info(&self) -> Value {
        let cfg = self.cfg();
        json!({
            "lan": self.lan_enabled(),
            "lan_url": self.lan_url(),
            "mobile_url": self.mobile_url(),
            "token": cfg.token,
            "ui_port": self.ui_port,
            "local_url": self.local_url(),
            "ip": lan_ip(),
        })
    }
}

pub fn start(state: Arc<WebState>) {
    thread::spawn(move || listen_loop(state));
}

fn bind_listener(port: u16, lan: bool) -> io::Result<TcpListener> {
    let addr = if lan { format!("0.0.0.0:{port}") } else { format!("127.0.0.1:{port}") };
    let listener = TcpListener::bind(&addr)?;
    listener.set_nonblocking(true)?;
    Ok(listener)
}

fn listen_loop(state: Arc<WebState>) {
    let port = state.ui_port;
    let mut listener: Option<TcpListener> = None;
    let mut bound_lan: Option<bool> = None;
    loop {
        if state.quit.load(Ordering::SeqCst) {
            return;
        }
        let want_lan = state.lan_enabled();
        if listener.is_none() || bound_lan != Some(want_lan) {
            // Re-bind when the LAN switch changes. Retry on transient AddrInUse.
            drop(listener.take());
            match bind_listener(port, want_lan) {
                Ok(l) => {
                    listener = Some(l);
                    bound_lan = Some(want_lan);
                }
                Err(e) => {
                    log_line(&state.root, &format!("bind {port} ({}): {e}", if want_lan { "0.0.0.0" } else { "127.0.0.1" }));
                    thread::sleep(Duration::from_millis(400));
                    continue;
                }
            }
        }
        let Some(ref l) = listener else {
            thread::sleep(Duration::from_millis(400));
            continue;
        };
        match l.accept() {
            Ok((stream, peer)) => {
                let st = state.clone();
                thread::spawn(move || {
                    if let Err(e) = handle_conn(stream, peer, st.clone()) {
                        log_line(&st.root, &format!("conn {peer}: {e}"));
                    }
                });
            }
            Err(ref e) if e.kind() == io::ErrorKind::WouldBlock => {
                // Keep the accept loop cheap while remaining responsive to LAN
                // bind changes driven by the native UI.
                thread::sleep(Duration::from_millis(40));
            }
            Err(e) => {
                log_line(&state.root, &format!("accept: {e}"));
                thread::sleep(Duration::from_millis(300));
            }
        }
    }
}

fn log_line(root: &Path, msg: &str) {
    let path = root.join("data").join("logs");
    let _ = std::fs::create_dir_all(&path);
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(path.join("desktop.log")) {
        let _ = writeln!(f, "[{}] {}", now_ms(), msg);
    }
}

struct Request {
    method: String,
    target: String,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

impl Request {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }
    fn header_lower(&self) -> Vec<(String, String)> {
        self.headers.iter().map(|(k, v)| (k.to_ascii_lowercase(), v.clone())).collect()
    }
}

enum Body {
    Bytes(Vec<u8>),
    File(PathBuf, u64, u64), // path, offset, length
    Stream(Box<dyn Read + Send>, Option<u64>),
    Empty,
}

struct Response {
    status: u16,
    headers: Vec<(String, String)>,
    body: Body,
}

impl Response {
    fn new(status: u16) -> Self {
        Self { status, headers: Vec::new(), body: Body::Empty }
    }
    fn json(status: u16, value: &Value) -> Self {
        let mut r = Self::new(status);
        r.headers.push(("Content-Type".into(), "application/json; charset=utf-8".into()));
        r.headers.push(("Cache-Control".into(), "no-store".into()));
        r.body = Body::Bytes(serde_json::to_vec(value).unwrap_or_default());
        r
    }
    fn text(status: u16, text: &str) -> Self {
        let mut r = Self::new(status);
        r.headers.push(("Content-Type".into(), "text/plain; charset=utf-8".into()));
        r.body = Body::Bytes(text.as_bytes().to_vec());
        r
    }
    fn html(status: u16, text: String) -> Self {
        let mut r = Self::new(status);
        r.headers.push(("Content-Type".into(), "text/html; charset=utf-8".into()));
        r.headers.push(("Cache-Control".into(), "no-store".into()));
        r.body = Body::Bytes(text.into_bytes());
        r
    }
    fn bytes(content_type: &str, data: Vec<u8>, cache: &str) -> Self {
        let mut r = Self::new(200);
        r.headers.push(("Content-Type".into(), content_type.into()));
        r.headers.push(("Cache-Control".into(), cache.into()));
        r.body = Body::Bytes(data);
        r
    }
}

fn handle_conn(mut stream: TcpStream, peer: SocketAddr, state: Arc<WebState>) -> io::Result<()> {
    // The listener is non-blocking and Windows inherits that on accept, which turns
    // large file writes into WSAEWOULDBLOCK. Connections must be blocking.
    let _ = stream.set_nonblocking(false);
    let _ = stream.set_nodelay(true);
    let _ = stream.set_read_timeout(Some(Duration::from_secs(25)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(120)));

    let Some(req) = read_request(&mut stream)? else { return Ok(()); };
    let loopback = is_loopback(peer.ip());

    // ---- LAN gate -------------------------------------------------------
    if !loopback {
        if !state.lan_enabled() {
            return send_simple(&mut stream, 403, "text/plain; charset=utf-8", "内网访问未开启".as_bytes().to_vec());
        }
        let cfg = state.cfg();
        let cookie_key = format!("td_key={}", cfg.token);
        let authorized = req
            .header("Cookie")
            .map(|c| c.split(';').any(|p| p.trim() == cookie_key))
            .unwrap_or(false)
            || req.header("X-TD-Key").map(|v| v.trim() == cfg.token).unwrap_or(false);

        // A key in the query string authorises this visit and sets a cookie.
        let target_path = req.target.split('?').next().unwrap_or("/").to_string();
        let query_key = req
            .target
            .split_once('?')
            .and_then(|(_, q)| query_get(q, "k"));
        let key_ok = query_key.as_deref() == Some(cfg.token.as_str());

        if !authorized && !key_ok {
            if req.method == "POST" && target_path == "/pair" {
                let body = String::from_utf8_lossy(&req.body);
                let code = query_get(&body.replace('\r', "").replace('\n', "&"), "code")
                    .unwrap_or_default();
                if code.trim() == cfg.token {
                    let cookie = format!("td_key={}; Path=/; Max-Age=2592000; HttpOnly; SameSite=Lax", cfg.token);
                    let mut r = Response::new(302);
                    r.headers.push(("Location".into(), "/".into()));
                    r.headers.push(("Set-Cookie".into(), cookie));
                    return write_response(&mut stream, r, false);
                }
                return login_page(&mut stream, true);
            }
            if target_path == "/" || target_path == "/index.html" {
                return login_page(&mut stream, false);
            }
            return send_simple(
                &mut stream,
                401,
                "application/json; charset=utf-8",
                "{\"error\":\"需要访问码\"}".as_bytes().to_vec(),
            );
        }

        if !authorized && key_ok && req.method == "GET" {
            let mut rest: Vec<String> = Vec::new();
            if let Some((_, q)) = req.target.split_once('?') {
                for pair in q.split('&') {
                    if !pair.starts_with("k=") {
                        rest.push(pair.to_string());
                    }
                }
            }
            let location = if rest.is_empty() {
                target_path.clone()
            } else {
                format!("{}?{}", target_path, rest.join("&"))
            };
            let cookie = format!("td_key={}; Path=/; Max-Age=2592000; HttpOnly; SameSite=Lax", cfg.token);
            let mut r = Response::new(302);
            r.headers.push(("Location".into(), location));
            r.headers.push(("Set-Cookie".into(), cookie));
            return write_response(&mut stream, r, false);
        }
    }

    let head_only = req.method == "HEAD";
    let resp = route(&req, &state, peer);
    write_response(&mut stream, resp, head_only)
}

fn is_loopback(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4.is_loopback(),
        IpAddr::V6(v6) => {
            v6.is_loopback()
                || v6
                    .to_ipv4_mapped()
                    .map(|v4| v4.is_loopback())
                    .unwrap_or(false)
        }
    }
}

fn login_page(stream: &mut TcpStream, wrong: bool) -> io::Result<()> {
    let err = if wrong {
        "<p class=\"err\">访问码不对，再试一次。</p>".to_string()
    } else {
        String::new()
    };
    let html = format!(
        r#"<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>番茄书库 · 内网访问</title>
<style>
:root{{color-scheme:dark}}*{{box-sizing:border-box}}
body{{margin:0;min-height:100vh;display:grid;place-items:center;background:#14231c;color:#ecefe4;
font:15px/1.6 -apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;padding:24px}}
.card{{width:min(420px,100%);background:#1b2d24;border:1px solid rgba(236,239,228,.14);border-radius:20px;padding:28px}}
h1{{ margin:0 0 6px;font-size:20px;font-weight:600;letter-spacing:.02em}}
p{{margin:0 0 18px;color:#9fb0a4;font-size:13px}}
input{{width:100%;padding:14px 16px;border-radius:12px;border:1px solid rgba(236,239,228,.18);
background:#0f1a15;color:#ecefe4;font-size:16px;letter-spacing:.16em}}
button{{margin-top:12px;width:100%;padding:13px;border:0;border-radius:12px;background:#d4643c;color:#fff;
font-size:15px;font-weight:600}}
.err{{color:#e9a08a;font-size:13px}}
.tip{{margin-top:16px;font-size:12px;color:#7f9186}}
</style>
<body><div class="card"><h1>番茄书库</h1>
<p>这台电脑上开着书库。输入电脑上显示的访问码，就能在这台手机上浏览和下载。</p>{err}
<form method="post" action="/pair"><input name="code" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="访问码" autofocus>
<button type="submit">进入书库</button></form>
<div class="tip">访问码在电脑端「手机 / 内网访问」里，也可以直接扫二维码。</div></div></body></html>"#
    );
    let mut r = Response::html(401, html);
    r.headers.push(("Cache-Control".into(), "no-store".into()));
    write_response(stream, r, false)
}

fn read_request(stream: &mut TcpStream) -> io::Result<Option<Request>> {
    let mut buf: Vec<u8> = Vec::with_capacity(8192);
    let mut chunk = [0u8; 4096];
    let header_end;
    loop {
        match stream.read(&mut chunk) {
            Ok(0) => return Ok(None),
            Ok(n) => {
                buf.extend_from_slice(&chunk[..n]);
                if let Some(pos) = find_subslice(&buf, b"\r\n\r\n") {
                    header_end = pos;
                    break;
                }
                if buf.len() > 128 * 1024 {
                    send_simple(stream, 431, "text/plain; charset=utf-8", b"request too large".to_vec())?;
                    return Ok(None);
                }
            }
            Err(ref e) if e.kind() == io::ErrorKind::TimedOut || e.kind() == io::ErrorKind::WouldBlock => {
                return Ok(None)
            }
            Err(e) => return Err(e),
        }
    }

    let head = String::from_utf8_lossy(&buf[..header_end]).to_string();
    let mut lines = head.split("\r\n");
    let request_line = lines.next().unwrap_or("");
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("GET").to_string();
    let target = parts.next().unwrap_or("/").to_string();

    let mut headers = Vec::new();
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            headers.push((k.trim().to_string(), v.trim().to_string()));
        }
    }

    let content_length = headers
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case("Content-Length"))
        .and_then(|(_, v)| v.parse::<usize>().ok())
        .unwrap_or(0);
    if content_length > 16 * 1024 * 1024 {
        send_simple(stream, 413, "text/plain; charset=utf-8", b"body too large".to_vec())?;
        return Ok(None);
    }

    let mut body = buf[header_end + 4..].to_vec();
    while body.len() < content_length {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => body.extend_from_slice(&chunk[..n]),
            Err(_) => break,
        }
    }
    body.truncate(content_length);

    Ok(Some(Request { method, target, headers, body }))
}

fn find_subslice(hay: &[u8], needle: &[u8]) -> Option<usize> {
    hay.windows(needle.len()).position(|w| w == needle)
}

fn route(req: &Request, state: &WebState, peer: SocketAddr) -> Response {
    let target = &req.target;
    let path_raw = target.split('?').next().unwrap_or("/");
    let query = target.split_once('?').map(|(_, q)| q).unwrap_or("");
    let path = percent_decode(path_raw);

    match path.as_str() {
        "/" | "/index.html" => html_page(req),
        "/mobile" | "/mobile.html" => {
            let mut r = Response::bytes("text/html; charset=utf-8", MOBILE_HTML.as_bytes().to_vec(), "no-cache");
            r.headers.push(("Vary".into(), "User-Agent".into()));
            r
        }
        "/favicon.ico" => Response::bytes("image/x-icon", FAVICON.to_vec(), "public, max-age=86400"),
        "/health" => Response::json(200, &json!({
            "ok": true,
            "app": APP_ID,
            "version": APP_VERSION,
            "engine": state.engine.port(),
            "lan": state.lan_enabled(),
        })),
        _ => {
            if let Some(asset) = path.strip_prefix("/assets/") {
                return asset_response(asset);
            }
            if path == "/local/info" {
                return local_info(state);
            }
            if path == "/local/qr.svg" {
                return qr_response(state, query);
            }
            if path.starts_with("/local/") {
                return local_command(&path[7..], req, state);
            }
            if path.starts_with("/files/") {
                return serve_file(&path[7..], req, state, peer);
            }
            if path.starts_with("/api/") || path.starts_with("/download/") || path.starts_with("/download-zip/") {
                return proxy(req, state);
            }
            if path == "/pair" {
                return Response::text(400, "bad request");
            }
            Response::text(404, "not found")
        }
    }
}

fn asset_response(name: &str) -> Response {
    let name = name.trim_start_matches('/');
    match name {
        "app.css" => Response::bytes("text/css; charset=utf-8", APP_CSS.as_bytes().to_vec(), "no-cache"),
        "app.js" => Response::bytes("application/javascript; charset=utf-8", APP_JS.as_bytes().to_vec(), "no-cache"),
        "icons.js" => Response::bytes("application/javascript; charset=utf-8", ICONS_JS.as_bytes().to_vec(), "no-cache"),
        "mobile.css" => Response::bytes("text/css; charset=utf-8", MOBILE_CSS.as_bytes().to_vec(), "no-cache"),
        "m2.css" => Response::bytes("text/css; charset=utf-8", M2_CSS.as_bytes().to_vec(), "no-cache"),
        "m2.js" => Response::bytes("application/javascript; charset=utf-8", M2_JS.as_bytes().to_vec(), "no-cache"),
        _ => Response::text(404, "not found"),
    }
}

/// 一套服务端两套页面：手机/平板（UA 判定）拿 mobile.html，电脑拿 index.html。
/// `?ui=mobile|desktop` 可以把选择记进 cookie，手机也能临时切电脑版。
fn html_page(req: &Request) -> Response {
    let query = req
        .target
        .split_once('?')
        .map(|(_, q)| q)
        .unwrap_or("");
    let from_query = query_get(query, "ui")
        .map(|v| v.trim().to_ascii_lowercase())
        .filter(|v| v == "mobile" || v == "desktop");
    let from_cookie = req
        .header("Cookie")
        .and_then(|c| cookie_value(c, "ui"))
        .map(|v| v.trim().to_ascii_lowercase());

    let pref = from_query.clone().or(from_cookie);
    let mobile = match pref.as_deref() {
        Some("mobile") => true,
        Some("desktop") => false,
        _ => is_mobile_ua(req.header("User-Agent").unwrap_or("")),
    };

    let html = if mobile { MOBILE_HTML } else { INDEX_HTML };
    let mut r = Response::bytes("text/html; charset=utf-8", html.as_bytes().to_vec(), "no-cache");
    r.headers.push(("Vary".into(), "User-Agent, Cookie".into()));
    if let Some(v) = from_query {
        r.headers.push((
            "Set-Cookie".into(),
            format!("ui={}; Path=/; Max-Age=31536000; SameSite=Lax", v),
        ));
    }
    r
}

fn cookie_value(header: &str, key: &str) -> Option<String> {
    header.split(';').find_map(|part| {
        let part = part.trim();
        let (k, v) = part.split_once('=')?;
        (k.trim() == key).then(|| v.trim().to_string())
    })
}

fn is_mobile_ua(ua: &str) -> bool {
    let ua = ua.to_ascii_lowercase();
    const HINTS: [&str; 9] = [
        "iphone",
        "ipod",
        "ipad",
        "android",
        "harmonyos",
        "micromessenger",
        "windows phone",
        "mobile",
        "silk",
    ];
    HINTS.iter().any(|h| ua.contains(h))
}

fn local_info(state: &WebState) -> Response {
    let eng = &state.engine;
    let st = eng.status();
    let share = state.share_info();
    let library = st.as_ref()
        .and_then(|v| {
            ["library_root", "save_dir"].into_iter().find_map(|key| {
                v.get(key).and_then(|x| x.as_str()).filter(|s| !s.trim().is_empty())
            })
        })
        .map(PathBuf::from)
        .unwrap_or_else(|| eng.work_dir.clone());
    let backend_alive = st.is_some() || eng.is_locked();
    let value = json!({
        "app": APP_NAME,
        "app_id": APP_ID,
        "version": APP_VERSION,
        "ui_url": state.local_url(),
        "ui_port": state.ui_port,
        "backend_port": eng.port(),
        "backend_alive": backend_alive,
        "backend_version": st.as_ref().and_then(|v| v.get("version")).and_then(|v| v.as_str()).unwrap_or(""),
        "attached": eng.is_attached(),
        "locked": eng.is_locked(),
        "library_root": library.to_string_lossy(),
        "downloads": library.to_string_lossy(),
        "work_dir": eng.work_dir.to_string_lossy(),
        "data_dir": eng.data_dir.to_string_lossy(),
        "config_file": eng.data_dir.join("config.yml").to_string_lossy(),
        "engine_exe": eng.exe.to_string_lossy(),
        "root": state.root.to_string_lossy(),
        "tray": state.tray,
        "platform": "windows",
        "lan": share["lan"],
        "lan_url": share["lan_url"],
        "mobile_url": share["mobile_url"],
        "token": share["token"],
        "ip": share["ip"],
        "default_open": state.default_open(),
        "open_url": state.open_url(),
        "native": false,
    });
    Response::json(200, &value)
}

fn qr_response(state: &WebState, query: &str) -> Response {
    let url = query_get(query, "u").or_else(|| state.mobile_url());
    let Some(url) = url else {
        return Response::json(400, &json!({"error":"内网访问还没有开启"}));
    };
    match qrcode::QrCode::new(url.as_bytes()) {
        Ok(code) => {
            let svg = code
                .render::<qrcode::render::svg::Color>()
                .min_dimensions(240, 240)
                .dark_color(qrcode::render::svg::Color("#14231C"))
                .light_color(qrcode::render::svg::Color("#F6F2E7"))
                .build();
            let mut r = Response::bytes("image/svg+xml", svg.into_bytes(), "no-store");
            r.headers.push(("Content-Disposition".into(), "inline".into()));
            r
        }
        Err(e) => Response::json(500, &json!({"error": e.to_string()})),
    }
}

fn local_command(name: &str, req: &Request, state: &WebState) -> Response {
    match name {
        "focus" => {
            let _ = state.focus.send(FocusMsg::Show);
            Response::json(200, &json!({"ok": true}))
        }
        "restart" if req.method == "POST" => {
            let engine = state.engine.clone();
            thread::spawn(move || {
                let _ = engine.restart();
            });
            Response::json(200, &json!({"ok": true}))
        }
        "quit" if req.method == "POST" => {
            state.quit.store(true, Ordering::SeqCst);
            let engine = state.engine.clone();
            thread::spawn(move || {
                engine.stop();
                std::thread::sleep(Duration::from_millis(150));
                std::process::exit(0);
            });
            Response::json(200, &json!({"ok": true}))
        }
        "prefs" if req.method == "POST" => {
            let body: Value = serde_json::from_slice(&req.body).unwrap_or(Value::Null);
            if let Some(v) = body.get("default_open").and_then(|x| x.as_str()) {
                let mode = if v == "lan" { "lan" } else { "local" };
                let mut cfg = state.config.lock().unwrap();
                cfg.default_open = mode.into();
                cfg.save(&state.root);
            }
            if let Some(b) = body.get("lan").and_then(|x| x.as_bool()) {
                state.lan.store(b, Ordering::SeqCst);
                let mut cfg = state.config.lock().unwrap();
                cfg.lan = b;
                cfg.save(&state.root);
            }
            Response::json(200, &json!({
                "ok": true,
                "info": state.share_info(),
                "default_open": state.default_open(),
                "open_url": state.open_url(),
            }))
        }
        "lan" if req.method == "POST" => {
            let body: Value = serde_json::from_slice(&req.body).unwrap_or(Value::Null);
            let enabled = body.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false);
            state.lan.store(enabled, Ordering::SeqCst);
            {
                let mut cfg = state.config.lock().unwrap();
                cfg.lan = enabled;
                cfg.save(&state.root);
            }
            Response::json(200, &json!({"ok": true, "info": state.share_info()}))
        }
        "open-folder" if req.method == "POST" => {
            let body: Value = serde_json::from_slice(&req.body).unwrap_or(Value::Null);
            let which = body.get("which").and_then(|v| v.as_str()).unwrap_or("");
            let target = match which {
                "downloads" | "library" => state.engine.library_root(),
                "work" => state.engine.work_dir.clone(),
                "logs" => state.engine.data_dir.join("logs"),
                "data" => state.engine.data_dir.clone(),
                "root" => state.root.clone(),
                _ => return Response::json(400, &json!({"error":"unknown folder"})),
            };
            if !target.exists() {
                let _ = std::fs::create_dir_all(&target);
            }
            let ok = open_path(&target);
            Response::json(200, &json!({"ok": ok, "path": target.to_string_lossy()}))
        }
        "reveal" if req.method == "POST" => {
            let body: Value = serde_json::from_slice(&req.body).unwrap_or(Value::Null);
            let rel = body.get("path").and_then(|v| v.as_str()).unwrap_or("");
            match safe_join(&state.engine.library_root(), rel) {
                Some(p) if p.exists() => {
                    let ok = reveal_path(&p);
                    Response::json(200, &json!({"ok": ok, "path": p.to_string_lossy()}))
                }
                _ => Response::json(404, &json!({"error":"path not found"})),
            }
        }
        "select-folder" if req.method == "POST" => {
            let initial = state.engine.library_root();
            let picked = rfd::FileDialog::new()
                .set_title("选择保存位置")
                .set_directory(&initial)
                .pick_folder();
            Response::json(200, &json!({"path": picked.map(|p| p.to_string_lossy().to_string()).unwrap_or_default()}))
        }
        _ => Response::json(404, &json!({"error":"not found"})),
    }
}

fn proxy(req: &Request, state: &WebState) -> Response {
    let headers = req.header_lower();
    let body = if req.body.is_empty() { None } else { Some(req.body.clone()) };
    let resp = match state.engine.proxy(&req.method, &req.target, body, &headers) {
        Ok(r) => r,
        Err(e) => {
            return Response::json(502, &json!({"error": format!("下载服务没有响应：{e}")}));
        }
    };
    let status = resp.status();
    let mut out = Response::new(status);
    let mut content_length: Option<u64> = None;
    for name in resp.headers_names() {
        let lower = name.to_ascii_lowercase();
        if matches!(
            lower.as_str(),
            "connection" | "keep-alive" | "transfer-encoding" | "content-encoding" | "content-length" | "date" | "server"
        ) {
            continue;
        }
        if lower == "content-length" {
            continue;
        }
        if let Some(v) = resp.header(&name) {
            out.headers.push((name.clone(), v.to_string()));
        }
    }
    if let Some(v) = resp.header("content-length") {
        content_length = v.parse::<u64>().ok();
    }
    if !out.headers.iter().any(|(k, _)| k.eq_ignore_ascii_case("Cache-Control")) {
        out.headers.push(("Cache-Control".into(), "no-store".into()));
    }
    if req.method == "HEAD" {
        if let Some(len) = content_length {
            out.headers.push(("Content-Length".into(), len.to_string()));
        }
        out.body = Body::Empty;
        return out;
    }
    let stream = Box::new(resp.into_reader());
    out.body = Body::Stream(stream, content_length);
    out
}

fn serve_file(rel: &str, req: &Request, state: &WebState, _peer: SocketAddr) -> Response {
    let base = state.engine.library_root();
    let Some(path) = safe_join(&base, rel) else {
        return Response::text(403, "forbidden");
    };
    let meta = match std::fs::metadata(&path) {
        Ok(m) => m,
        Err(_) => return Response::text(404, "not found"),
    };
    if !meta.is_file() {
        return Response::text(404, "not found");
    }
    let size = meta.len();
    let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("file");
    let ctype = content_type(&path);

    let mut start = 0u64;
    let mut end = size.saturating_sub(1);
    let mut partial = false;
    if let Some(range) = req.header("Range") {
        if let Some(spec) = range.strip_prefix("bytes=") {
            let spec = spec.split(',').next().unwrap_or("");
            let (s, e) = spec.split_once('-').unwrap_or(("", ""));
            if s.is_empty() {
                // suffix range: -N
                if let Ok(n) = e.parse::<u64>() {
                    let n = n.min(size);
                    start = size - n;
                    end = size.saturating_sub(1);
                    partial = true;
                }
            } else if let Ok(sv) = s.parse::<u64>() {
                start = sv;
                end = if e.is_empty() { size.saturating_sub(1) } else { e.parse::<u64>().unwrap_or(size.saturating_sub(1)).min(size.saturating_sub(1)) };
                partial = start <= end && start < size;
            }
        }
    }
    if size == 0 {
        partial = false;
        start = 0;
        end = 0;
    }
    let len = if size == 0 { 0 } else { end - start + 1 };

    let mut r = Response::new(if partial { 206 } else { 200 });
    r.headers.push(("Content-Type".into(), ctype.into()));
    r.headers.push(("Content-Disposition".into(), attachment_header(name)));
    r.headers.push(("Accept-Ranges".into(), "bytes".into()));
    r.headers.push(("Cache-Control".into(), "no-cache".into()));
    if partial {
        r.headers.push(("Content-Range".into(), format!("bytes {start}-{end}/{size}")));
    }
    r.headers.push(("Content-Length".into(), len.to_string()));
    r.body = if req.method == "HEAD" { Body::Empty } else { Body::File(path, start, len) };
    r
}

fn write_response(stream: &mut TcpStream, resp: Response, head_only: bool) -> io::Result<()> {
    let mut head = format!("HTTP/1.1 {} {}\r\n", resp.status, status_text(resp.status));
    head.push_str(&format!("Server: TomatoDesk/{}\r\n", APP_VERSION));
    head.push_str("Connection: close\r\n");
    head.push_str("X-Content-Type-Options: nosniff\r\n");

    let existing_length = resp
        .headers
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case("content-length"))
        .map(|(_, v)| v.clone());
    let mut chunked = false;
    let length_value: Option<String> = match &resp.body {
        Body::Bytes(b) => Some(b.len().to_string()),
        Body::File(_, _, len) => Some(len.to_string()),
        Body::Stream(_, Some(len)) => Some(len.to_string()),
        Body::Stream(_, None) => {
            chunked = true;
            None
        }
        Body::Empty => Some(existing_length.clone().unwrap_or_else(|| "0".into())),
    };
    if chunked {
        head.push_str("Transfer-Encoding: chunked\r\n");
    } else if let Some(len) = &length_value {
        head.push_str(&format!("Content-Length: {len}\r\n"));
    }
    for (k, v) in &resp.headers {
        if k.eq_ignore_ascii_case("content-length") || k.eq_ignore_ascii_case("transfer-encoding") {
            continue;
        }
        head.push_str(&format!("{k}: {v}\r\n"));
    }
    head.push_str("\r\n");
    stream.write_all(head.as_bytes())?;
    if head_only {
        return linger_close(stream);
    }
    match resp.body {
        Body::Bytes(b) => {
            stream.write_all(&b)?;
        }
        Body::File(path, offset, len) => {
            let mut f = File::open(path)?;
            f.seek(SeekFrom::Start(offset))?;
            let mut limited = f.take(len);
            copy_to(&mut limited, stream, None)?;
        }
        Body::Stream(mut reader, len) => {
            if chunked {
                copy_to(&mut reader, stream, None)?;
                stream.write_all(b"0\r\n\r\n")?;
            } else {
                copy_to(&mut reader, stream, len)?;
            }
        }
        Body::Empty => {}
    }
    linger_close(stream)
}

/// Half-close, then drain whatever the client still has in flight so Windows
/// does not turn the close into a RST while the peer is still reading.
fn linger_close(stream: &mut TcpStream) -> io::Result<()> {
    let _ = stream.flush();
    let _ = stream.shutdown(std::net::Shutdown::Write);
    let _ = stream.set_read_timeout(Some(Duration::from_millis(250)));
    let mut buf = [0u8; 512];
    loop {
        match stream.read(&mut buf) {
            Ok(0) => break,
            Ok(_) => continue,
            Err(_) => break,
        }
    }
    Ok(())
}

fn copy_to<R: Read + ?Sized>(reader: &mut R, stream: &mut TcpStream, len: Option<u64>) -> io::Result<()> {
    let mut remaining = len.unwrap_or(u64::MAX);
    let mut buf = vec![0u8; 64 * 1024];
    loop {
        if remaining == 0 {
            break;
        }
        let want = if remaining == u64::MAX { buf.len() } else { (remaining as usize).min(buf.len()) };
        match reader.read(&mut buf[..want]) {
            Ok(0) => break,
            Ok(n) => {
                stream.write_all(&buf[..n])?;
                if remaining != u64::MAX {
                    remaining -= n as u64;
                }
            }
            Err(ref e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        }
    }
    Ok(())
}

fn send_simple(stream: &mut TcpStream, status: u16, ctype: &str, body: Vec<u8>) -> io::Result<()> {
    let mut r = Response::new(status);
    r.headers.push(("Content-Type".into(), ctype.into()));
    r.body = Body::Bytes(body);
    write_response(stream, r, false)
}

fn status_text(code: u16) -> &'static str {
    match code {
        200 => "OK",
        201 => "Created",
        204 => "No Content",
        206 => "Partial Content",
        301 => "Moved Permanently",
        302 => "Found",
        304 => "Not Modified",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        413 => "Payload Too Large",
        431 => "Request Header Fields Too Large",
        500 => "Internal Server Error",
        502 => "Bad Gateway",
        503 => "Service Unavailable",
        _ => "OK",
    }
}
