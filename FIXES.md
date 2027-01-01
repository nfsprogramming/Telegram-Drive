# Fixes

## The `401 SESSION_REVOKED caused by users.getUsers` error
- Signing in again kept the old, revoked session file for the same account, so the error never went away. The new session now replaces it.
- The app never noticed a revoked session. It now confirms it, discards the session and returns to sign-in. Folders are kept.
- Likely causes of revocation removed: repeated reconnects (for example on theme change or when a dialog opened), and two app instances sharing one session file (now single-instance on desktop).
- Sign out now really ends the Telegram session.
A revoked session cannot be revived: sign in once more.

## Data safety
- Actions on search results (delete, download, rename, move, preview) use the file's own chat, not the open folder.
- Removed fake "success" results when not connected.
- Vaults: wrong password is rejected, upload fails if the vault is locked (it used to upload unencrypted), decrypt errors are shown.
- Upload and download queues are per account and wait until connected.
- Downloads write to a `.part` file first, batch downloads do not overwrite files, filenames are sanitised.
- Vault folders are no longer offered as a move target (the move was always refused).
- Duplicate cleanup only touches documents with equal name, size and type.

## Features that were broken
- Global search (the bundled SQLite has no FTS5).
- Video and audio seeking (no HTTP Range support), and streaming of vault files.
- QR login with two-step verification or an account in another data centre; QR codes now refresh.
- Two-step password retry, background folder sync, offline detection, confirm dialogs, stale names after rename.

## Behaviour changes
- Search covers Saved Messages and the app's folders only, not every chat.
- Total storage is calculated when you press Calculate (it scans every chat).
- The file list refreshes every 2 minutes instead of every 30 seconds.
- The "Share (coming soon)" and "Dev Mode" buttons are gone.

## Second round
- **Vaults:** new uploads use a random salt and a separate key per file, and reject swapped, reordered or removed chunks. Old vault files still open and keep their weaker protection until uploaded again. Older versions of the app cannot open the new files.
- **Streaming port:** if 14201 is taken, a free port is used.
- **Search inside files:** text, PDF and image (English OCR) uploads of up to 5 MB are indexed, offline. Only files uploaded from this device from now on. Vault files are never indexed.
- **Updates:** the app says when a newer release exists on `nfsprogramming/Telegram-Drive` and links to it. It does not install by itself; that needs signing keys (`npx tauri signer generate`), which only the publisher should hold.
- **Android:** added the three native classes in `app/src-tauri/android-src`, and fixed how Rust looks them up. After `npm run tauri android init`, run `node scripts/setup-android.mjs` in `app`.
- **CI:** pushing to `main` no longer publishes. Releases come from `v*` tags.

## Dependency security
- Updated PDF.js (a malicious PDF could run code in the app), Vite and other packages: `npm audit` reports none.
- Updated vulnerable Rust crates, including `quick-xml`, `tokio` and `zbus`. Turned off the local server's unused cookie and HTTP/2 support, which removes the `cookie` and `h2` advisories.
- `cargo audit` still lists advisories in `tao`, `glib` and `rand`, which come in through Tauri and need it to release updates, and warnings about unmaintained libraries.

## Not verified
- Nothing has been run with a real Telegram account.
- Android has not been built or run. The Kotlin was compile-checked against an API 23 library with the Android 8+ lines removed.
- On Android 13+, transfer notifications stay hidden until notifications are allowed for the app; it does not ask by itself.

## Still open
- Removing a folder leaves the channel; it does not delete it.
- Files uploaded to a vault while it was locked, before these fixes, are stored unencrypted. Upload them again and delete the old copies.

## Redesign (navy, sandal, orange)

- Light theme is now the default; a matching dark theme is on the sun/moon button. A theme saved earlier on your device is kept.
- Floating top bar with file-type pills (All, Photos, Videos, Audio, Documents), search and actions.
- Folder cards above the files. Files can be dragged onto them.
- The sidebar is now a floating drawer (menu button or your initial) on desktop and phone.
- Actions for selected files are in a floating bar at the bottom.
