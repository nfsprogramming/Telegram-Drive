<div align="center">
  <img src="app/src-tauri/icons/128x128@2x.png" alt="Telegram Drive Logo" width="112" />

  <h1>Telegram Drive</h1>
  <p><strong>Turn your Telegram account into an unlimited, secure, and private cloud storage drive.</strong></p>

  <p>
    <a href="https://github.com/nfsprogramming/Telegram-Drive/releases"><img src="https://img.shields.io/github/v/release/nfsprogramming/Telegram-Drive?style=flat-square&color=C62524" alt="Latest Release" /></a>
    <a href="https://github.com/nfsprogramming/Telegram-Drive/stargazers"><img src="https://img.shields.io/github/stars/nfsprogramming/Telegram-Drive?style=flat-square&color=C62524" alt="Stars" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg?style=flat-square" alt="MIT License" /></a>
    <img src="https://img.shields.io/badge/Platforms-Windows%20%7C%20Linux%20%7C%20macOS%20%7C%20Android-4caf50.svg?style=flat-square" alt="Platforms" />
    <img src="https://img.shields.io/badge/Stack-Tauri%20v2%20%7C%20Rust%20%7C%20React%2019-e5732c.svg?style=flat-square" alt="Stack" />
  </p>
</div>

---

## Overview

**Telegram Drive** is an open-source cross-platform application that leverages Telegram's MTProto API and cloud infrastructure as a virtual drive. Built with **Tauri v2**, **Rust**, and **React 19**, it gives you unlimited file storage with no subscription fees, peer-to-cloud security, and native client performance.

Your files are uploaded directly to private channels or your Saved Messages in your own Telegram account. No third-party servers, middleware, or analytics services sit between you and your data.

---

## Interface

<div align="center">
  <img src="website/dashboard.png" alt="Telegram Drive Dashboard" width="900" style="border-radius: 8px; box-shadow: 0 4px 24px rgba(0,0,0,0.4);" />
</div>

---

## Core Features

- **Unlimited Cloud Storage**: Utilize Telegram's unthrottled cloud file hosting (files up to 2 GB each for standard accounts, up to 4 GB for Premium).
- **Zero-Knowledge Encrypted Vaults**: Create password-protected encrypted folders encrypted locally via **Argon2id** and **AES-GCM** before uploading.
- **Auto-Lock Security**: Configurable session timeouts automatically lock active vaults when inactive.
- **High-Throughput Virtual Explorer**: Virtual scrolling grid and list views capable of smoothly rendering thousands of files with near-instant search.
- **Media Streaming Engine**: Stream video and audio directly through an integrated local Actix-web streaming server without waiting for full downloads.
- **Multi-Account Hot-Swapping**: Switch between multiple Telegram accounts effortlessly.
- **Deep Linking (`tgdrive://`)**: Open files, folders, and shared items across desktop and mobile devices.
- **Android Integration**: Native mobile support with foreground service notification progress, back-button navigation handling, and content resolver streaming.
- **In-App Previews**: Built-in viewing for images, video, audio, PDFs, and client-side OCR extraction via Tesseract.js.
- **Dark & Light Mode**: Modern glassmorphic theme system with smooth transitions.

---

## Technical Architecture

```
┌────────────────────────────────────────────────────────┐
│                   React 19 Frontend                    │
│   (TypeScript, Tailwind CSS v4, TanStack Virtual)      │
└───────────────────────────┬────────────────────────────┘
                            │ Tauri IPC Commands
┌───────────────────────────▼────────────────────────────┐
│                    Tauri v2 / Rust                     │
│  - MTProto Client (Grammers)                           │
│  - Chunked Transfer & Resilient Retries                │
│  - Local Streaming Server (Actix-web)                  │
│  - Vault Encryption (Argon2 / AES-GCM)                 │
│  - Android JNI Bridge & Transfer Foreground Service    │
└───────────────────────────┬────────────────────────────┘
                            │ Direct MTProto (TLS)
┌───────────────────────────▼────────────────────────────┐
│              Telegram Datacenters (CDN)                │
└────────────────────────────────────────────────────────┘
```

---

## Tech Stack

| Layer | Technology | Role |
| :--- | :--- | :--- |
| **Shell & Desktop Backend** | Tauri v2, Rust 2021 | Cross-platform runtime, native window management, system APIs |
| **Telegram Protocol** | Grammers (`client`, `session`, `mtsender`, `tl-types`) | Asynchronous MTProto engine connecting directly to Telegram datacenters |
| **Frontend Framework** | React 19, TypeScript, Vite | Fast, responsive single-page desktop and mobile UI |
| **Styling** | Tailwind CSS v4, PostCSS | Glassmorphic, dark-mode first design tokens |
| **Local Streaming Server** | Actix-web, Tokio | High-performance HTTP range-request server for streaming video and audio |
| **Encryption** | `argon2`, `aes-gcm` | Client-side key derivation and authenticated payload encryption |
| **Android Bridge** | JNI, `ndk-context` | Android foreground notification service and content URI resolution |
| **Document Processing** | PDF.js, Tesseract.js | In-memory PDF preview and client-side optical character recognition |

---

## Project Structure

```
.
├── .github/
│   └── workflows/          # CI/CD workflows for multi-platform builds and releases
├── app/
│   ├── public/             # Static logos and assets
│   ├── src/                # React 19 frontend
│   │   ├── components/     # UI components, explorer, modals, media viewer
│   │   ├── context/        # Theme and confirmation dialog state
│   │   ├── hooks/          # Download, upload, connection, and back-button hooks
│   │   ├── services/       # OCR, PDF extraction, indexing, local DB
│   │   ├── types.ts        # Shared TypeScript interfaces
│   │   └── App.tsx         # Main application coordinator
│   └── src-tauri/          # Rust Tauri backend
│       ├── Cargo.toml      # Rust crate dependencies
│       ├── tauri.conf.json # Tauri configuration & window settings
│       └── src/
│           ├── commands/   # Tauri IPC command handlers (fs, auth, vault, preview)
│           ├── crypto.rs   # AES-GCM / Argon2 vault encryption
│           ├── server.rs   # Actix local HTTP streaming server
│           └── lib.rs      # App builder and JNI lifecycle
├── website/                # Standalone landing page
├── .gitignore              # Stack-tailored exclusions
├── LICENSE                 # MIT License
└── README.md
```

---

## Getting Started

### Prerequisites

- **Node.js**: `v18.0.0` or higher
- **Rust**: Latest stable toolchain (`rustup default stable`)
- **System Build Tools**:
  - **Windows**: Microsoft C++ Build Tools (via Visual Studio Installer)
  - **Linux (Ubuntu/Debian)**: `libwebkit2gtk-4.1-dev build-essential curl wget file libssl-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev`
  - **macOS**: Xcode Command Line Tools

### Installation & Development

1. **Clone the repository**:
   ```bash
   git clone https://github.com/nfsprogramming/Telegram-Drive.git
   cd Telegram-Drive/app
   ```

2. **Install frontend dependencies**:
   ```bash
   npm install
   ```

3. **Run in development mode**:
   ```bash
   npm run tauri dev
   ```

### Building for Production

- **Desktop (Current OS)**:
  ```bash
  npm run tauri build
  ```
  Binaries and installers will be generated under `app/src-tauri/target/release/bundle/`.

- **Android APK**:
  ```bash
  npm run tauri android build -- --apk true
  ```

---

## Configuration & Telegram API Credentials

To connect to Telegram, the application prompts for your Telegram API credentials:
1. Obtain your `api_id` and `api_hash` by logging in to [my.telegram.org](https://my.telegram.org) under **API development tools**.
2. Enter your `api_id`, `api_hash`, and your phone number in the application setup wizard.
3. Confirm the authentication code sent via Telegram.
4. Your session string is stored locally in your operating system's secure local storage; it is never transmitted to any external server.

---

## Security & Privacy Model

- **Peer-to-Cloud**: Direct communication between your local device and Telegram's MTProto endpoints.
- **Local Key Storage**: API tokens and active session strings remain strictly on your local machine.
- **Client-Side Encryption**: Files in encrypted vaults are encrypted locally prior to transmission; only you hold the decryption password.
- **No Telemetry**: No user tracking, telemetry, or remote crash reporting.

---

## Contributing

Contributions and feedback are welcome!
1. Fork the repository.
2. Create your feature branch (`git checkout -b feature/amazing-feature`).
3. Commit your changes (`git commit -m "Add amazing feature"`).
4. Push to your branch (`git push origin feature/amazing-feature`).
5. Open a Pull Request.

---

## License

This project is licensed under the [MIT License](LICENSE) - see the [LICENSE](LICENSE) file for details.
