# 漫境 MangaCloud

**纯手机端直连网盘漫画与插画阅读器** —— 无需任何 NAS 或自建后台服务器，安装 App 后直接由手机连接你的网盘读图；图片全程在内存中流式解码与 LRU 缓存，**零机身存储占用**。

---

## 核心特性

- **纯手机直连，零服务器依赖**
  - iOS `.ipa` 与 Android `.apk` 内置 Capacitor 原生网络引擎（`CapacitorHttp`），直接与网盘 API / WebDAV / AList 通信，不依赖电脑或 NAS 后端。
  - 网盘连接凭证仅保存在手机本机应用沙盒内（支持在设置中一键清除），漫画文件不落盘。
- **支持主流网盘与自建协议**
  - **夸克网盘**：支持扫码登录与 Cookie 直连，内置防风控请求节流与退避保护
  - **百度网盘**：支持扫码登录、OpenAPI Access Token 与 Cookie 直连
  - **Google Drive**：支持 Drive v3 Token 直连及 AList 挂载
  - **AList / OpenList**：统一挂载夸克、百度、阿里云盘、115 网盘等
  - **WebDAV**：兼容群晖、威联通、飞牛、极空间、坚果云、Nginx/Caddy WebDAV（支持 `/dav` 子路径及 2/3 级目录）
- **画师 / 年份分卷 / 最新日期优先**
  - 适配 `根目录 / 作者名 / 年份文件夹 / YYYY.MM.DD_xxx.ext` 目录结构（同时兼容两级 `作者名 / 图片` 文件夹）。
  - 自动提取文件名前缀日期（如 `2026.12.24`），默认按**最新日期倒序**排列，看完一卷可无缝跳转下一卷。
- **流畅阅读与触觉管理体验**
  - 11 页虚拟内存窗口（iOS WebKit GPU 位图回收）+ 防风控预测预加载 + 72 MB RAM LRU 缓存。
  - 支持竖屏条漫、日漫单页（右到左）、国漫单页（左到右）、双页跨页、OLED 纯黑 / 护眼纸张背景、自动滚屏、双击放大。
  - **长按物理震动（Taptic Engine）进入多图管理**：缩小网格多选、批量收藏或直接从云端网盘删除图片。
- **全格式原画直出**
  - 原生支持 `WEBP`（含动图）、`GIF`、`APNG`、`AVIF`、`HEIC/HEIF`、`JPG/JPEG`、`PNG`、`JXL`、`BMP`、`TIFF`、`SVG`。

---

## 安装与构建

### 1. 直接下载云端编译包（GitHub Actions）

本仓库推送代码至 `main` 分支后会自动触发：

- **iOS 无签名 IPA**：[Build iOS IPA (Unsigned)](../../actions/workflows/build-ios-ipa.yml)（基于 `macos-26` / Xcode 26 SDK 编译，产出 `MangaCloud-iOS-Unsigned.ipa`，可使用巨魔商店 TrollStore / SideStore / AltStore / 自签工具安装）。
- **Android APK**：[Build Android APK](../../actions/workflows/build-apk.yml)（产出 `MangaCloud-Android-APK`）。

### 2. 本地网页开发 / Docker 运行（可选）

```bash
npm install
npm run dev
```

或在浏览器构建静态包与 Capacitor 同步：

```bash
npm run build
npx cap sync ios   # 需 macOS + Xcode
npx cap sync android
```
