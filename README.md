
# 番茄书库 · Tomato Desk

番茄小说桌面下载管理器，运行于 Windows 平台。启动后通过本地 Web 界面进行操作；支持同一局域网内的移动设备访问，并可将已下载的书籍直接传输至手机。

主程序约 1.5 MB，仅包含一个可执行文件与 `work/` 引擎目录，解压后即可使用，无需 Node.js 或其他运行时环境。

当前版本 **v1.1.0**（Windows 10/11 x64）。

![书库](docs/screens/webui-library.png)

## 项目概述

本程序由系统托盘守护进程与本地 Web 界面两部分组成。下载内核基于 [Tomato-Novel-Downloader](https://github.com/zhongbai2333/Tomato-Novel-Downloader)，本项目仅负责其生命周期管理与界面封装，未修改其源码。

主要特性：

- **无原生窗口**：启动后通过浏览器访问 `http://127.0.0.1:18424`，程序本体驻留于系统托盘。
- **下载进程独立于浏览器**：关闭浏览器标签页不会终止下载任务，仅可通过托盘菜单中的「退出」终止程序。
- **移动端支持**：在设置中启用内网访问后，可通过扫码或在移动端输入访问码进行连接。
- **文件分发**：移动端可直接下载已完成的书籍文件至本地设备，电脑端 `downloads/` 目录中的原始文件不受影响。
- **非阅读器**：书籍下载完成后，可通过系统默认阅读器打开。

## 安装

**前往 [Releases](../../releases) 下载最新的安装包。**

**注意事项：**

- 首次启用内网访问时，Windows 防火墙将弹出授权提示，请允许「专用网络」访问。
- 可执行文件未进行代码签名，Windows SmartScreen 可能显示「未知发布者」警告，点击「更多信息 → 仍要运行」即可。

## 系统要求

- Windows x64 架构。
- 端口 **18423**（下载引擎）与 **18424**（Web 界面）需处于空闲状态。

## 访问地址配置

在「设置 → 启动与访问」中可选择启动时打开的地址类型：

- **本机地址**（默认）：`http://127.0.0.1:18424/`，仅限本机访问。
- **内网地址**：`http://<局域网 IP>:18424/?k=访问码`，允许同一局域网内的设备（含手机、平板）访问。

同一设置项中包含「内网访问」开关。切换后立即生效，并写入 `data/desktop.json`，下次启动时沿用上次选择。

## 移动端支持

服务端根据请求的 User-Agent 字段分发页面：手机与平板设备访问时返回移动端页面 `mobile.html`，桌面设备返回 `index.html`。两套前端共用同一后端接口，功能一致。

**连接步骤：**

1. 确保电脑与移动设备处于同一 Wi-Fi 网络。
2. 在「设置 → 启动与访问」中开启内网访问（亦可在移动端「手机」页面中切换）。
3. 使用手机扫描页面上显示的二维码，或手动输入所示地址并填写访问码。
4. 在移动端书库中点击「下载」，文件将保存至移动设备本地；电脑端对应文件不会被移动或删除。

## 托盘菜单

| 菜单项 | 说明 |
|--------|------|
| 打开番茄书库 | 按「启动与访问」中配置的默认地址打开 |
| 本机地址 / 内网地址 | 指定本次打开的地址类型 |
| 打开书库文件夹 | 在文件管理器中打开 `downloads/` 目录 |
| 退出番茄书库 | 终止下载引擎并退出程序 |

## 项目结构

```
TomatoDesk.exe                主程序（Rust，托盘守护 + HTTP 服务）
work/                         TND 下载引擎
  TomatoNovelDownloader-Win64-v2.4.15.exe
web/                          前端资源（构建时嵌入可执行文件）
  index.html                  桌面版页面
  mobile.html                 移动端页面（根据 UA 分发）
  assets/app.css              桌面版样式
  assets/mobile.css           桌面版窄窗口适配样式
  assets/app.js               桌面版逻辑
  assets/m2.css               移动端样式（Neumorphism，含横屏适配）
  assets/m2.js                移动端逻辑
desktop/                      Rust 源码
  src/{main,server,tray,engine,config,util}.rs
  assets/app.ico              程序图标
build.ps1                     构建脚本（配置 MSVC 环境 + 复制产物）
docs/screens/                 README 截图资源
log/                          版本变更日志
LICENSE                       MIT 许可证（本项目）
NOTICE.txt                    许可与第三方声明（随程序分发）
data/                         运行时生成：配置、日志、引擎数据
downloads/                    已下载书籍存储目录
```

首次运行时自动创建 `data/` 与 `downloads/` 目录。

**常用文件说明：**

| 路径 | 用途 |
|------|------|
| `data/desktop.json` | 程序配置（端口、内网开关、访问码、启动地址） |
| `data/logs/desktop.log` | 程序运行日志 |
| `data/engine/logs/latest.log` | 下载引擎日志 |
| `data/engine/` | TND 引擎配置与缓存 |
| `downloads/` | 书库根目录，同时作为引擎工作目录 |

## 从源码构建

**前置要求：** 

Windows 10/11 x64、Rust 工具链（MSVC）、

VS 2022 Build Tools（含 C++ 与 Windows SDK）。

**方式一：使用构建脚本（推荐）**

项目根目录下的 `build.ps1` 脚本将自动定位 MSVC 与 SDK、执行构建、并将产物复制至根目录：

```powershell
.\build.ps1
```

**方式二：手动构建**

```powershell
cd desktop
cargo build --release
# 产物路径：desktop/target/release/TomatoDesk.exe
```

将构建产物复制至项目根目录，与 `web/`、`work/` 同级放置即可运行。修改 `web/` 下的 HTML/CSS/JS 文件后需重新执行 `cargo build`，因为前端资源在编译时嵌入可执行文件。

**开发调试模式：**

```powershell
cargo run -- --serve-only --no-open   # 仅启动 HTTP 服务，不注册托盘、不打开浏览器
cargo run -- --no-open                # 注册托盘但不打开浏览器
cargo run                             # 注册托盘并打开浏览器
```

**可用参数：** `--port N`、`--lan`、`--no-open`、`--no-tray`、`--serve-only`、`--root PATH`、`--help`。

## 引擎版本升级

将新版 `TomatoNovelDownloader-Win64-*.exe` 放入 `work/` 目录并移除旧版本即可。程序将自动识别文件名中同时包含 `tomato` 与 `downloader` 的可执行文件，并按版本号选择最新的一个。若引擎接口发生变更，可能需要同步调整 `desktop/src/engine.rs` 中的适配逻辑。

## 常见问题

**双击无响应 / 浏览器未自动打开**

检查 `data/logs/desktop.log` 中的错误信息。最常见原因为端口 18424 已被其他程序占用，可通过 `--port` 参数更换端口。亦可通过托盘菜单确认程序是否已在运行（重复启动时会自动复用已有实例）。

**我书籍封面哪去了？**

本程序不自动下载书籍封面，书库中使用程序化生成的占位封面；正文中的插图仍由引擎按配置处理。

**书籍文件的存储位置**

下载完成的书籍存放于 `downloads/` 目录，即「书库」页面所展示的根目录。文件格式为 `.epub` 或 `.txt`，可通过系统默认阅读器打开。

**迁移至新设备**

将整个程序目录复制至新设备即可。`data/desktop.json` 中保存了端口、内网开关和访问码等配置。切换网络环境后内网 IP 地址将变更，访问码保持不变。

**移动端无法连接**

请依次确认：(1) 电脑与移动设备处于同一 Wi-Fi 网络；(2) 内网访问已开启；(3) Windows 防火墙已放行「专用网络」；(4) 访问地址中包含 `?k=访问码` 参数，缺少该参数将仅显示登录页面。

**杀毒软件告警**

本程序的行为模式为「启动子进程 + 监听本地端口 + 常驻系统托盘」，可能被部分杀毒软件的启发式检测规则误判为可疑行为。建议将程序目录加入白名单。源代码位于 `desktop/src/`，可自行审查。

## 限制

- 仅提供 Windows x64 构建，下载引擎亦无其他平台版本。

## 致谢与声明

本项目基于 [zhongbai2333/Tomato-Novel-Downloader](https://github.com/zhongbai2333/Tomato-Novel-Downloader)（MIT）

下载内核以官方 Release v2.4.15 形式原样放置于 `work/` 目录，未进行修改或重新编译；

- 本项目与番茄小说及其运营方无任何关联，亦未获得其授权。