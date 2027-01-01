<div align="center">
  <img src="app/src-tauri/icons/128x128@2x.png" alt="Telegram Drive Logo" width="112" />

  <h1>Telegram Drive</h1>
  <p><strong>Turn your Telegram account into a private, cross-platform cloud storage drive.</strong></p>

  <p>
    <a href="https://github.com/nfsprogramming/Telegram-Drive/releases"><img src="https://img.shields.io/github/v/release/nfsprogramming/Telegram-Drive?style=flat-square&color=1B274A" alt="Latest Release" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg?style=flat-square" alt="MIT License" /></a>
    <img src="https://img.shields.io/badge/Platforms-Windows%20%7C%20Linux%20%7C%20macOS%20%7C%20Android-F38C2B?style=flat-square" alt="Platforms" />
    <img src="https://img.shields.io/badge/Stack-Tauri%20v2%20%7C%20Rust%20%7C%20React%2019-1B274A?style=flat-square" alt="Stack" />
  </p>
</div>

---

## Overview

**Telegram Drive** is an open-source desktop and Android application built with **Tauri v2**, **Rust**, and **React 19** that uses your own Telegram account (Saved Messages and private channels) as cloud storage via Telegram's MTProto protocol.

There are no third-party servers, cloud relays, or telemetry: the app connects directly from your device to Telegram's datacenters.

---

## Features

- **Cloud Storage via Telegram**: Store files in Saved Messages or private `[TD]` folder channels (subject to Telegram's single-message limits: 2 GB standard, 4 GB Premium).
- **Encrypted Vault Folders**: Create password-protected vault folders (`🔒`) encrypted locally with **Argon2id** and **AES-256-GCM** using a random salt and per-file key before upload, with chunk-swap/reorder/truncation protection and auto-lock timeouts. Legacy vault files remain readable.
- **Offline Content Search**: Uploaded text, PDF, and image files (up to 5 MB) are indexed locally using `sql.js`, `pdfjs-dist`, and offline English OCR via `tesseract.js`. Vault files are never indexed.
- **Media Streaming Engine**: Stream video and audio through an embedded local Actix-web HTTP Range server (auto-fallback to a free port if `14201` is busy) with seeking and vault decryption support.
- **Built-in Previews & PDF Viewer**: Image lightbox, audio/video player, and a theme-matched PDF viewer rendered at full `devicePixelRatio` with bundled offline CMaps and standard fonts.
- **Fast File Management**: Virtualized grid and list views (`@tanstack/react-virtual`), drag-and-drop to folders, long-press selection on touch devices, rename, duplicate, move, bulk delete with confirmation dialogs, and duplicate cleanup.
- **Multi-Account & Auth**: Phone/code, QR login, and 2FA support; hot-swap between saved accounts; displays the signed-in user's real Telegram profile photo (cached locally, with initial fallback); single-instance lock on desktop to avoid session revocation.
- **Transfers & Storage**: Persistent per-account upload/download queues with auto-hide after completion, cancel/retry support, `.part` atomic download staging, daily bandwidth tracking (`Used Today`), and an on-demand `Total Storage Used` bar against a 1 TB display scale.
- **Deep Linking (`tgdrive://`)**: Open files and folders directly via custom URL scheme.
- **Android Integration**: Foreground transfer service (`TransferService`), content URI file resolver (`FileResolver`), folder tree scanner (`FolderScanner`), hardware back-button handling, and adaptive launcher icon.
- **Theme & Motion**: Light theme (navy `#1B274A`, sandal `#E7D7BA`, orange `#F38C2B`) by default with a matching dark theme toggle, fluid sliding category pill switcher, and animated transfer/selection bars.
- **Update Notifications**: Checks GitHub Releases on `nfsprogramming/Telegram-Drive` and links to newer versions.

---

## Architecture

```text
┌────────────────────────────────────────────────────────┐
│                   React 19 Frontend                    │
│  TypeScript, Tailwind CSS v4, Framer Motion, TanStack  │
│  Offline search: sql.js, PDF.js, Tesseract.js (eng)    │
└───────────────────────────┬────────────────────────────┘
                            │ Tauri IPC Commands
┌───────────────────────────▼────────────────────────────┐
│                    Tauri v2 / Rust                     │
│  - MTProto Client (grammers)                           │
│  - Chunked Transfer & Atomic .part Downloads           │
│  - Local Streaming Server (Actix-web, HTTP Range)      │
│  - Vault Encryption (Argon2id + AES-256-GCM)           │
│  - Bandwidth Tracker & Local Avatar/Thumbnail Cache    │
│  - Android JNI Bridge & Foreground Transfer Service    │
└───────────────────────────┬────────────────────────────┘
                            │ Direct MTProto (TLS)
┌───────────────────────────▼────────────────────────────┐
│                 Telegram Datacenters                   │
└────────────────────────────────────────────────────────┘
```

---

## Tech Stack

| Layer | Technology |
| :--- | :--- |
| **Desktop & Mobile Shell** | Tauri v2, Rust 2021 |
| **Telegram MTProto** | `grammers-client`, `grammers-session`, `grammers-mtsender`, `grammers-tl-types` |
| **Frontend** | React 19, TypeScript 5.8, Vite 7, Tailwind CSS v4 |
| **State & UI** | TanStack Query v5, TanStack Virtual v3, Framer Motion, Headless UI, Lucide React, Sonner |
| **Local Streaming** | Actix-web 4, Tokio, `tokio-util` |
| **Encryption** | `argon2`, `aes-gcm`, `zeroize` |
| **Offline Indexing & PDF** | `sql.js`, `pdfjs-dist` (with offline CMaps/standard fonts), `tesseract.js` + `@tesseract.js-data/eng` |
| **Android Native Bridge** | `jni`, `ndk-context`, `tauri-plugin-android-fs`, Kotlin (`FileResolver`, `FolderScanner`, `TransferService`) |

---

## Project Structure

```text
.
├── .github/
│   └── workflows/              # main.yml (manual publish) & release.yml (tag-triggered)
├── app/
│   ├── public/                 # logo.svg, logo.png (tesseract/ & pdfjs/ generated at build)
│   ├── scripts/
│   │   ├── copy-ocr-assets.mjs # Copies Tesseract.js & PDF.js assets into public/
│   │   └── setup-android.mjs   # Installs Kotlin classes, ProGuard rules & manifest entries
│   ├── src/
│   │   ├── components/         # AuthWizard, Dashboard, ErrorBoundary, FileTypeIcon, UpdateBanner
│   │   │   └── dashboard/      # TopBar, Hero, Sidebar, FileExplorer, PdfViewer, MediaPlayer, etc.
│   │   ├── context/            # ThemeContext, ConfirmContext
│   │   ├── contexts/           # DropZoneContext
│   │   ├── hooks/              # Connection, upload, download, long-press, queue, shortcuts, etc.
│   │   ├── services/           # accounts, db (sql.js), indexer, ocr, pdfTextExtractor
│   │   ├── api.ts              # Tauri invoke wrapper & session-revoked detection
│   │   ├── fileTypes.ts        # Category filters & extension helpers
│   │   └── App.tsx             # Root providers, router & toaster
│   └── src-tauri/
│       ├── android-src/        # Kotlin sources & ProGuard keep rules for Android
│       ├── capabilities/       # Tauri v2 capability permissions
│       ├── icons/              # Generated desktop, Android & iOS app icons
│       ├── Cargo.toml
│       ├── tauri.conf.json
│       └── src/
│           ├── commands/       # auth, fs, network, preview, streaming, utils, vault
│           ├── bandwidth.rs    # Daily transfer tracker (250 GB/day limit)
│           ├── crypto.rs       # Argon2id + AES-256-GCM chunked vault encryption
│           ├── lib.rs          # Tauri app builder, plugins, IPC handler & shutdown
│           ├── main.rs         # Desktop entry point
│           ├── models.rs       # Shared serde structs
│           └── server.rs       # Local Actix-web HTTP Range streaming server
├── docker/                     # Nginx config for static landing page container
├── website/                    # Static landing site
├── CHANGELOG.md
├── Dockerfile
├── docker-compose.yml
├── FIXES.md
└── LICENSE
```

---

## Prerequisites

- **Node.js**: 18+ (tested with Node 26 / npm 11)
- **Rust**: Stable toolchain (`rustup default stable`)
- **Platform build tools**:
  - **Windows**: Microsoft C++ Build Tools (Visual Studio Installer)
  - **Linux (Ubuntu/Debian)**: `libwebkit2gtk-4.1-dev build-essential curl wget file libssl-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev libfuse2`
  - **macOS**: Xcode Command Line Tools
  - **Android**: JDK 17, Android SDK, NDK (e.g. r27), and Rust Android targets (`aarch64-linux-android`, `armv7-linux-androideabi`, `i686-linux-android`, `x86_64-linux-android`)

---

## Installation & Development

```bash
git clone https://github.com/nfsprogramming/Telegram-Drive.git
cd Telegram-Drive/app
npm ci
npm run tauri dev
```

`npm run dev` and `npm run build` automatically run `scripts/copy-ocr-assets.mjs` to copy offline Tesseract.js and PDF.js font/CMap assets into `app/public/`.

---

## Configuration

No `.env` file is required to run the desktop or mobile app. On first launch, the setup wizard asks for your own Telegram API credentials:

1. Sign in to [my.telegram.org](https://my.telegram.org) and open **API development tools**.
2. Create an app and copy your `api_id` and `api_hash`.
3. Enter them in Telegram Drive, then sign in with your phone number (or QR code) and optional 2FA password.

Credentials and session files are stored locally on your device.

---

## Building for Production

### Desktop (Windows / Linux / macOS)

```bash
cd app
npm run tauri build
```

Outputs are written under `app/src-tauri/target/release/` (and `bundle/msi/`, `bundle/nsis/` on Windows).

### Android APK

```bash
cd app
# First time after generating the Android project:
npm run tauri android init
node scripts/setup-android.mjs

# Build release APK (universal, unsigned):
npm run tauri android build -- --apk true
```

To install a release APK on a device, align it with `zipalign` and sign it with `apksigner` using your keystore. Never commit `.keystore` or `.jks` files.

### Static Landing Page (Docker)

The Docker setup verifies the frontend build and serves the static `website/` directory with a non-root Nginx container:

```bash
cp .env.example .env
docker compose up --build -d
```

Open [http://localhost:8080](http://localhost:8080).

---

## Testing & Verification

```bash
# Frontend type-check and production build
cd app
npm run build

# Rust backend unit tests
cd src-tauri
cargo test --lib
```

---

## Downloads

Pre-built binaries and releases are published on the [GitHub Releases](https://github.com/nfsprogramming/Telegram-Drive/releases) page.

---

## Known Limitations

- Single-file size is bounded by Telegram's limit (2 GB standard, 4 GB Premium); multi-message chunk splitting is not implemented.
- Removing a folder leaves the underlying Telegram channel; it does not delete the channel.
- In-file search indexes only text, PDF, and image (English OCR) files up to 5 MB uploaded from this device; vault files are never indexed.
- The app checks for new releases and opens the release page, but does not auto-install updates.
- On Android 13+, transfer progress notifications require notification permission to be granted in system settings (the app does not prompt automatically).
- Android OCR is skipped (`ocr.ts` runs only on desktop).
- Desktop `Total Storage Used` is calculated on demand because it scans every chat.

---

## Contributing

1. Fork the repository.
2. Create a feature branch (`git checkout -b feature/your-feature`).
3. Run `npm run build` (in `app/`) and `cargo test --lib` (in `app/src-tauri/`).
4. Commit your changes and open a Pull Request.

---

## License

Licensed under the [MIT License](LICENSE). Copyright (c) 2026 Nifras (nfsprogramming).
