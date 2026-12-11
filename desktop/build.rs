fn main() {
    #[cfg(windows)]
    {
        let manifest = std::env::var("CARGO_MANIFEST_DIR").unwrap_or_else(|_| ".".into());
        let icon = std::path::Path::new(&manifest).join("assets/app.ico");
        let mut res = winresource::WindowsResource::new();
        res.set_icon(&icon.to_string_lossy());
        res.set("ProductName", "番茄书库");
        res.set("FileDescription", "番茄书库 · Tomato Desk");
        res.set("ProductVersion", "1.1.0");
        res.set("FileVersion", "1.1.0");
        res.set("LegalCopyright", "MIT License");
        if let Err(e) = res.compile() {
            println!("cargo:warning=icon resource skipped: {e}");
        }
    }
    println!("cargo:rerun-if-changed=assets/app.ico");
}
