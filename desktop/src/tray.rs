//! System tray: the only desktop surface left. The UI itself is the embedded WebUI.

use tray_icon::menu::{Menu, MenuEvent, MenuItem, PredefinedMenuItem};
use tray_icon::{Icon, TrayIcon, TrayIconBuilder, TrayIconEvent};

pub const TOOLTIP: &str = "番茄书库 · Tomato Desk";

pub struct TrayHandle {
    _icon: TrayIcon,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Action {
    /// Open whichever address the user picked as default.
    Open,
    Local,
    Lan,
    Library,
    Quit,
}

pub fn build() -> Option<TrayHandle> {
    let (rgba, w, h) = decode_logo()?;
    let icon = Icon::from_rgba(rgba, w, h).ok()?;

    let menu = Menu::new();
    let open = MenuItem::with_id("open", "打开番茄书库", true, None);
    let local = MenuItem::with_id("local", "本机地址", true, None);
    let lan = MenuItem::with_id("lan", "内网地址", true, None);
    let library = MenuItem::with_id("library", "打开书库文件夹", true, None);
    let quit = MenuItem::with_id("quit", "退出番茄书库", true, None);
    let sep1 = PredefinedMenuItem::separator();
    let sep2 = PredefinedMenuItem::separator();
    let _ = menu.append(&open);
    let _ = menu.append(&sep1);
    let _ = menu.append(&local);
    let _ = menu.append(&lan);
    let _ = menu.append(&sep2);
    let _ = menu.append(&library);
    let _ = menu.append(&quit);

    let tray = TrayIconBuilder::new()
        .with_menu(Box::new(menu))
        .with_tooltip(TOOLTIP)
        .with_icon(icon)
        .with_menu_on_left_click(true)
        .build()
        .ok()?;
    Some(TrayHandle { _icon: tray })
}

/// Drain menu / tray events queued by the message pump. Cheap: no allocation when idle.
pub fn poll(out: &mut Vec<Action>) {
    out.clear();
    while let Ok(ev) = MenuEvent::receiver().try_recv() {
        match ev.id.0.as_str() {
            "open" => out.push(Action::Open),
            "local" => out.push(Action::Local),
            "lan" => out.push(Action::Lan),
            "library" => out.push(Action::Library),
            "quit" => out.push(Action::Quit),
            _ => {}
        }
    }
    while let Ok(ev) = TrayIconEvent::receiver().try_recv() {
        if let TrayIconEvent::DoubleClick { .. } = ev {
            out.push(Action::Open);
        }
    }
}

/// Dispatch pending Windows messages for this thread. The tray window lives here,
/// so the shell cannot deliver clicks without this pump.
#[cfg(windows)]
pub fn pump() {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        DispatchMessageW, PeekMessageW, TranslateMessage, MSG, PM_REMOVE,
    };
    let mut msg: MSG = unsafe { std::mem::zeroed() };
    loop {
        let more = unsafe { PeekMessageW(&mut msg, std::ptr::null_mut(), 0, 0, PM_REMOVE) };
        if more == 0 {
            break;
        }
        unsafe {
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }
}

#[cfg(not(windows))]
pub fn pump() {}

fn decode_logo() -> Option<(Vec<u8>, u32, u32)> {
    let data = include_bytes!("../assets/logo.png");
    let decoder = png::Decoder::new(std::io::Cursor::new(data));
    let mut reader = decoder.read_info().ok()?;
    let mut buf = vec![0; reader.output_buffer_size()];
    let info = reader.next_frame(&mut buf).ok()?;
    let bytes = &buf[..info.buffer_size()];
    let mut rgba = Vec::with_capacity((info.width * info.height * 4) as usize);
    match info.color_type {
        png::ColorType::Rgba => rgba.extend_from_slice(bytes),
        png::ColorType::Rgb => {
            for px in bytes.chunks_exact(3) {
                rgba.extend_from_slice(&[px[0], px[1], px[2], 255]);
            }
        }
        _ => return None,
    }
    Some((rgba, info.width, info.height))
}
