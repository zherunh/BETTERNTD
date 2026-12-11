//! Bridge to the Tomato-Novel-Downloader engine process.

use serde_json::Value;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU16, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

const HOST: &str = "127.0.0.1";
pub const DEFAULT_PORT: u16 = 18423;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub struct Engine {
    pub exe: PathBuf,
    pub data_dir: PathBuf,
    pub work_dir: PathBuf,
    child: Mutex<Option<Child>>,
    port: AtomicU16,
    attached: AtomicBool,
    locked: AtomicBool,
    agent: ureq::Agent,
}

impl Engine {
    pub fn new(root: &Path) -> Self {
        let exe = discover_exe(root).unwrap_or_else(|| root.join("work").join("TomatoNovelDownloader.exe"));
        let data_dir = root.join("data").join("engine");
        let work_dir = root.join("downloads");
        let agent = ureq::AgentBuilder::new()
            .timeout_connect(Duration::from_secs(2))
            .build();
        Self {
            exe,
            data_dir,
            work_dir,
            child: Mutex::new(None),
            port: AtomicU16::new(0),
            attached: AtomicBool::new(false),
            locked: AtomicBool::new(false),
            agent,
        }
    }

    pub fn port(&self) -> u16 {
        self.port.load(Ordering::SeqCst)
    }

    pub fn is_attached(&self) -> bool {
        self.attached.load(Ordering::SeqCst)
    }

    pub fn is_locked(&self) -> bool {
        self.locked.load(Ordering::SeqCst)
    }

    pub fn alive(&self) -> bool {
        let p = self.port();
        if p == 0 {
            return false;
        }
        if self.is_attached() {
            return probe(p, Duration::from_millis(1200)).is_some();
        }
        let mut guard = self.child.lock().unwrap();
        match guard.as_mut() {
            Some(child) => matches!(child.try_wait(), Ok(None)),
            None => false,
        }
    }

    pub fn library_root(&self) -> PathBuf {
        if let Some(st) = self.status() {
            for key in ["library_root", "save_dir"] {
                if let Some(s) = st.get(key).and_then(|v| v.as_str()) {
                    if !s.trim().is_empty() {
                        return PathBuf::from(s);
                    }
                }
            }
        }
        self.work_dir.clone()
    }

    pub fn status(&self) -> Option<Value> {
        let port = self.port();
        if port == 0 {
            return None;
        }
        match self.get_json(port, "/api/status", Duration::from_secs(3)) {
            Ok((200, v)) => Some(v),
            Ok((401, _)) => {
                self.locked.store(true, Ordering::SeqCst);
                None
            }
            _ => None,
        }
    }

    /// Start the engine unless one is already running; returns the API port.
    pub fn ensure_started(&self, progress: Option<&dyn Fn(&str)>) -> Result<u16, String> {
        if self.alive() {
            return Ok(self.port());
        }
        // Attach to an engine started outside this app first.
        for p in [DEFAULT_PORT, DEFAULT_PORT + 1, DEFAULT_PORT + 2, 18424] {
            if let Some(st) = probe(p, Duration::from_millis(900)) {
                let _ = st;
                self.port.store(p, Ordering::SeqCst);
                self.attached.store(true, Ordering::SeqCst);
                self.locked.store(is_locked(p), Ordering::SeqCst);
                return Ok(p);
            }
        }

        let _ = std::fs::create_dir_all(&self.data_dir);
        let _ = std::fs::create_dir_all(&self.work_dir);
        if !self.exe.exists() {
            return Err(format!(
                "没有找到下载内核：{}\n请把 TomatoNovelDownloader-*.exe 放进 work 文件夹。",
                self.exe.display()
            ));
        }

        let port = (DEFAULT_PORT..=18550u16)
            .find(|p| crate::util::port_free(*p))
            .ok_or_else(|| "没有可用的本地端口".to_string())?;

        if let Some(cb) = progress {
            cb("正在启动下载内核…");
        }

        let mut cmd = Command::new(&self.exe);
        cmd.arg("--server")
            .arg("--data-dir")
            .arg(&self.data_dir)
            .current_dir(&self.work_dir)
            .env("TOMATO_WEB_ADDR", format!("{HOST}:{port}"))
            .env("TOMATO_WEB_ALLOWED_HOSTS", format!("{HOST}:{port},localhost:{port}"))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let child = cmd
            .spawn()
            .map_err(|e| format!("下载内核启动失败：{e}"))?;
        *self.child.lock().unwrap() = Some(child);
        self.port.store(port, Ordering::SeqCst);
        self.attached.store(false, Ordering::SeqCst);
        self.locked.store(false, Ordering::SeqCst);

        let started = Instant::now();
        let deadline = started + Duration::from_secs(55);
        loop {
            if started.elapsed() > Duration::from_millis(800) {
                let mut guard = self.child.lock().unwrap();
                if let Some(c) = guard.as_mut() {
                    if let Ok(Some(_)) = c.try_wait() {
                        *guard = None;
                        return Err(format!(
                            "下载内核启动后立即退出了。{}",
                            self.log_tail()
                        ));
                    }
                }
            }
            if let Ok((code, _)) = self.get_json(port, "/api/status", Duration::from_millis(1500)) {
                if code == 200 || code == 401 {
                    self.locked.store(code == 401, Ordering::SeqCst);
                    return Ok(port);
                }
            }
            if Instant::now() > deadline {
                self.stop();
                return Err(format!("下载服务在 55 秒内没有就绪。{}", self.log_tail()));
            }
            if let Some(cb) = progress {
                let secs = started.elapsed().as_secs();
                cb(&format!("正在启动下载服务… {}s", secs));
            }
            std::thread::sleep(Duration::from_millis(500));
        }
    }

    pub fn stop(&self) {
        let mut guard = self.child.lock().unwrap();
        if let Some(mut child) = guard.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        self.port.store(0, Ordering::SeqCst);
        self.attached.store(false, Ordering::SeqCst);
    }

    pub fn restart(&self) -> Result<u16, String> {
        if self.is_attached() && self.child.lock().unwrap().is_none() {
            return Err("当前连接的是外部启动的下载服务，请手动重启它。".into());
        }
        let port = self.port();
        self.stop();
        let result = self.ensure_started(None);
        if result.is_err() {
            // Try to keep the old port for the next attempt.
            if port != 0 {
                self.port.store(port, Ordering::SeqCst);
            }
        }
        result
    }

    pub fn log_tail(&self) -> String {
        let log = self.data_dir.join("logs").join("latest.log");
        let text = std::fs::read_to_string(&log).unwrap_or_default();
        let lines: Vec<&str> = text.lines().rev().take(6).collect();
        if lines.is_empty() {
            String::new()
        } else {
            format!("\n\n最近日志：\n{}", lines.into_iter().rev().collect::<Vec<_>>().join("\n"))
        }
    }

    fn get_json(&self, port: u16, path: &str, timeout: Duration) -> Result<(u16, Value), String> {
        let url = format!("http://{HOST}:{port}{path}");
        let req = self.agent.get(&url).timeout(timeout);
        match req.call() {
            Ok(resp) => {
                let status = resp.status();
                let text = resp.into_string().unwrap_or_default();
                let value = serde_json::from_str(&text).unwrap_or(Value::Null);
                Ok((status, value))
            }
            Err(ureq::Error::Status(code, resp)) => {
                let text = resp.into_string().unwrap_or_default();
                let value = serde_json::from_str(&text).unwrap_or(Value::Null);
                Ok((code, value))
            }
            Err(e) => Err(e.to_string()),
        }
    }


    /// Raw request used by the HTTP proxy so downloads can stream through.
    pub fn proxy(
        &self,
        method: &str,
        path: &str,
        body: Option<Vec<u8>>,
        headers: &[(String, String)],
    ) -> Result<ureq::Response, String> {
        let port = self.port();
        if port == 0 {
            return Err("下载服务没有启动".into());
        }
        let url = format!("http://{HOST}:{port}{path}");
        let timeout = if path.starts_with("/download") {
            Duration::from_secs(600)
        } else {
            Duration::from_secs(60)
        };
        let mut req = match method {
            "GET" => self.agent.get(&url),
            "POST" => self.agent.post(&url),
            "DELETE" => self.agent.delete(&url),
            "PUT" => self.agent.put(&url),
            "HEAD" => self.agent.head(&url),
            _ => return Err(format!("不支持的方法：{method}")),
        };
        for (k, v) in headers {
            let lk = k.to_ascii_lowercase();
            if matches!(
                lk.as_str(),
                "host" | "connection" | "accept-encoding" | "content-length" | "origin" | "referer" | "cookie"
            ) {
                continue;
            }
            req = req.set(k, v);
        }
        req = req.set("Host", &format!("{HOST}:{port}"));
        req = req.set("Origin", &format!("http://{HOST}:{port}"));
        req = req.set("Referer", &format!("http://{HOST}:{port}/"));
        req = req.timeout(timeout);
        let resp = match body {
            Some(bytes) => req.send_bytes(&bytes),
            None => req.call(),
        };
        match resp {
            Ok(r) => Ok(r),
            Err(ureq::Error::Status(_, r)) => Ok(r),
            Err(e) => Err(e.to_string()),
        }
    }

}

fn is_locked(port: u16) -> bool {
    let url = format!("http://{HOST}:{port}/api/status");
    matches!(
        ureq::agent().get(&url).timeout(Duration::from_millis(1500)).call(),
        Err(ureq::Error::Status(401, _))
    )
}

fn probe(port: u16, timeout: Duration) -> Option<Value> {
    let url = format!("http://{HOST}:{port}/api/status");
    match ureq::agent().get(&url).timeout(timeout).call() {
        Ok(resp) => resp.into_string().ok().and_then(|s| serde_json::from_str(&s).ok()),
        Err(_) => None,
    }
}

pub fn discover_exe(root: &Path) -> Option<PathBuf> {
    let work = root.join("work");
    let mut candidates: Vec<PathBuf> = Vec::new();
    for dir in [work.clone(), root.to_path_buf()] {
        if let Ok(entries) = std::fs::read_dir(&dir) {
            for e in entries.flatten() {
                let path = e.path();
                if path.extension().and_then(|x| x.to_str()).map(|x| x.eq_ignore_ascii_case("exe")) != Some(true) {
                    continue;
                }
                let name = path.file_name().and_then(|x| x.to_str()).unwrap_or("").to_ascii_lowercase();
                if name.contains("tomato") && name.contains("downloader") {
                    candidates.push(path);
                }
            }
        }
    }
    candidates.sort_by(|a, b| version_key(b).cmp(&version_key(a)));
    candidates.into_iter().next()
}

fn version_key(path: &Path) -> (u32, u32, u32, String) {
    let name = path.file_name().and_then(|x| x.to_str()).unwrap_or("");
    let mut nums = [0u32; 3];
    let mut idx = 0usize;
    for part in name.split(|c: char| !c.is_ascii_digit()) {
        if part.is_empty() {
            continue;
        }
        if let Ok(n) = part.parse::<u32>() {
            if idx < 3 {
                nums[idx] = n;
                idx += 1;
            }
        }
    }
    (nums[0], nums[1], nums[2], name.to_string())
}
