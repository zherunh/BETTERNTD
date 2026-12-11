//! Tomato Desk — a tray launcher that serves the WebUI and drives Tomato-Novel-Downloader.
//!
//! There is no native window: the interface is the embedded WebUI, opened in the
//! default browser. Closing the browser does not stop the service; it keeps living
//! in the tray and keeps downloads running.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod config;
mod engine;
mod server;
mod tray;
mod util;

use config::Config;
use engine::Engine;
use server::{FocusMsg, WebState};
use std::net::TcpStream;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::channel;
use std::sync::Arc;
use std::time::Duration;

fn main() {
    let mut args = std::env::args().skip(1);
    let mut serve_only = false;
    let mut no_open = false;
    let mut force_lan = false;
    let mut no_tray = false;
    let mut port_override: Option<u16> = None;
    let mut root_override: Option<PathBuf> = None;

    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--serve-only" | "--headless" => serve_only = true,
            "--no-open" => no_open = true,
            "--open" => {} // kept for compatibility: opening the UI is the default now
            "--lan" => force_lan = true,
            "--no-tray" => no_tray = true,
            "--port" => port_override = args.next().and_then(|v| v.parse().ok()),
            "--root" => root_override = args.next().map(PathBuf::from),
            "--help" | "-h" => {
                print_help();
                return;
            }
            _ => {}
        }
    }

    let root = root_override.unwrap_or_else(find_root);
    let _ = std::fs::create_dir_all(root.join("data"));
    let _ = std::fs::create_dir_all(root.join("downloads"));
    let _ = std::fs::create_dir_all(root.join("data").join("logs"));

    let mut cfg = Config::load(&root);
    if let Some(p) = port_override {
        cfg.port = p;
    }
    if force_lan {
        cfg.lan = true;
        cfg.save(&root);
    }

    // Already running? Wake it (it opens the UI) and leave.
    if let Some(existing) = probe_existing(cfg.port) {
        if existing {
            let _ = ureq::agent()
                .post(&format!("http://127.0.0.1:{}/local/focus", cfg.port))
                .timeout(Duration::from_secs(2))
                .send_string("{}");
            return;
        }
    }

    let mut port = cfg.port;
    if !util::port_free(port) {
        port = (18424..=18560)
            .find(|p| util::port_free(*p))
            .unwrap_or(cfg.port);
        cfg.port = port;
        cfg.save(&root);
    }

    let engine = Arc::new(Engine::new(&root));
    let (focus_tx, focus_rx) = channel();
    let state = Arc::new(WebState {
        root: root.clone(),
        engine: engine.clone(),
        config: Arc::new(std::sync::Mutex::new(cfg.clone())),
        lan: AtomicBool::new(cfg.lan),
        tray: !serve_only && !no_tray,
        ui_port: port,
        focus: focus_tx,
        quit: AtomicBool::new(false),
    });

    server::start(state.clone());
    log(&state.root, &format!("start · port={port} lan={} tray={}", cfg.lan, state.tray));

    println!("番茄书库 · Tomato Desk v{}", server::APP_VERSION);
    println!("  界面      {}", state.local_url());
    if cfg.lan {
        if let Some(url) = state.mobile_url() {
            println!("  手机访问  {url}");
        }
    }
    println!("  书库      {}", engine.library_root().display());
    println!("  内核      {}", engine.exe.display());

    // Warm the engine up in the background so the browser is not held back by it.
    {
        let eng = engine.clone();
        let root = root.clone();
        std::thread::spawn(move || match eng.ensure_started(None) {
            Ok(p) => log(&root, &format!("engine ready · {p}")),
            Err(e) => log(&root, &format!("engine failed · {e}")),
        });
    }

    // Focus requests (a second double-click on the exe) just re-open the UI.
    {
        let focus_state = state.clone();
        std::thread::spawn(move || {
            while let Ok(FocusMsg::Show) = focus_rx.recv() {
                let _ = util::open_url(&focus_state.open_url());
            }
        });
    }

    if !serve_only && !no_open {
        let _ = util::open_url(&state.open_url());
    }

    let tray = if state.tray { tray::build() } else { None };
    let mut actions: Vec<tray::Action> = Vec::new();

    loop {
        if state.quit.load(Ordering::SeqCst) {
            break;
        }
        if tray.is_some() {
            tray::pump();
            tray::poll(&mut actions);
            for action in actions.drain(..) {
                match action {
                    tray::Action::Open => {
                        let _ = util::open_url(&state.open_url());
                    }
                    tray::Action::Local => {
                        let _ = util::open_url(&state.local_url());
                    }
                    tray::Action::Lan => {
                        if let Some(url) = state.mobile_url() {
                            let _ = util::open_url(&url);
                        }
                    }
                    tray::Action::Library => {
                        let library = engine.library_root();
                        let _ = std::fs::create_dir_all(&library);
                        util::open_path(&library);
                    }
                    tray::Action::Quit => {
                        state.quit.store(true, Ordering::SeqCst);
                    }
                }
            }
            std::thread::sleep(Duration::from_millis(40));
        } else {
            std::thread::sleep(Duration::from_millis(400));
        }
    }

    drop(tray);
    engine.stop();
    log(&state.root, "stop");
}

fn log(root: &std::path::Path, msg: &str) {
    use std::io::Write;
    let dir = root.join("data").join("logs");
    let _ = std::fs::create_dir_all(&dir);
    if let Ok(mut f) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join("desktop.log"))
    {
        let _ = writeln!(f, "[{}] {}", util::now_ms(), msg);
    }
}

fn find_root() -> PathBuf {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            if dir.join("work").is_dir() {
                return dir.to_path_buf();
            }
        }
    }
    if let Ok(dir) = std::env::current_dir() {
        if dir.join("work").is_dir() || dir.join("web").is_dir() {
            return dir;
        }
    }
    let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    manifest
        .parent()
        .map(|p| p.to_path_buf())
        .unwrap_or(manifest)
}

fn probe_existing(port: u16) -> Option<bool> {
    if TcpStream::connect_timeout(
        &format!("127.0.0.1:{port}").parse().unwrap(),
        Duration::from_millis(600),
    )
    .is_err()
    {
        return None;
    }
    let url = format!("http://127.0.0.1:{port}/health");
    match ureq::agent().get(&url).timeout(Duration::from_secs(2)).call() {
        Ok(resp) => {
            let text = resp.into_string().unwrap_or_default();
            let app = serde_json::from_str::<serde_json::Value>(&text)
                .ok()
                .and_then(|v| v.get("app").and_then(|x| x.as_str()).map(|s| s.to_string()))
                .unwrap_or_default();
            Some(app == "tomato-desk")
        }
        Err(ureq::Error::Status(_, _)) => Some(false),
        Err(_) => None,
    }
}

fn print_help() {
    println!(
        "番茄书库 · Tomato Desk

用法：
  TomatoDesk.exe                 打开浏览器界面，常驻托盘（默认）
  TomatoDesk.exe --no-open       只常驻托盘，不打开浏览器
  TomatoDesk.exe --serve-only    只跑 WebUI 与内核，无托盘、不开浏览器
  TomatoDesk.exe --lan           本次以内网方式监听（手机 / 平板）
  TomatoDesk.exe --no-tray       本次不使用托盘
  TomatoDesk.exe --port 18424    指定 WebUI 端口
  TomatoDesk.exe --root <目录>   指定项目根目录

启动时打开本机地址还是内网地址，在界面「设置 → 启动与访问」里切换。"
    );
}
