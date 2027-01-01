use tauri::State;
use tauri::Manager;
use grammers_client::Client;
use std::sync::Arc;
use std::sync::atomic::Ordering;
use grammers_mtsender::SenderPool;
use grammers_session::storages::SqliteSession;
use grammers_session::Session;
use tokio::sync::oneshot;
use tokio::time::Duration;
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use grammers_tl_types as tl;

use crate::TelegramState;
use crate::models::{AuthResult};
use crate::commands::utils::{clear_peer_cache, is_session_revoked, map_error};
use grammers_client::SignInError;
use grammers_client::types::PasswordToken;

/// Validates that a session name contains only safe characters [a-zA-Z0-9_-]
/// and is between 1 and 64 characters, preventing path traversal.
fn sanitize_session_name(name: &str) -> Result<String, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed.len() > 64 {
        return Err("Invalid session name length.".to_string());
    }
    if !trimmed.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') {
        return Err("Invalid session name characters.".to_string());
    }
    Ok(trimmed.to_string())
}

/// Stops the network runner, if any. Safe to call repeatedly.
fn stop_runner(state: &TelegramState) {
    let tx = state.runner_shutdown.lock().ok().and_then(|mut g| g.take());
    if let Some(tx) = tx {
        log::info!("Signaling network runner to shut down...");
        let _ = tx.send(());
    }
}

/// Drops the current client together with everything derived from it
/// (runner, login tokens, peer cache and unlocked vault keys).
pub async fn teardown_client(state: &TelegramState) {
    let mut client_guard = state.client.lock().await;
    stop_runner(state);
    *client_guard = None;
    *state.session.lock().await = None;
    *state.login_token.lock().await = None;
    *state.password_token.lock().await = None;
    clear_peer_cache(&state.peer_cache).await;
    // Vault secrets wipe themselves when dropped.
    state.vault_keys.write().await.clear();
}

/// Removes the on-disk files belonging to one session.
fn delete_session_files(app_handle: &tauri::AppHandle, session_name: &str) -> Result<(), String> {
    let safe = sanitize_session_name(session_name)?;
    let dir = app_handle.path().app_data_dir().map_err(|e| e.to_string())?;
    let file = format!("telegram_{}.session", safe);
    for name in [file.clone(), format!("{}-wal", file), format!("{}-shm", file), format!("{}-journal", file)] {
        match std::fs::remove_file(dir.join(&name)) {
            Ok(()) => log::info!("Removed {}", name),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => log::warn!("Could not remove {}: {}", name, e),
        }
    }
    Ok(())
}

/// Returns the client for `session_name`, creating it if needed.
///
/// An existing client for the same session is always reused: two live
/// connections sharing one auth key can make Telegram revoke the session
/// (AUTH_KEY_DUPLICATED).
pub async fn ensure_client_initialized(
    app_handle: &tauri::AppHandle,
    state: &State<'_, TelegramState>,
    api_id: i32,
    session_name: &str,
) -> Result<Client, String> {
    let safe_session = sanitize_session_name(session_name)?;

    // Switching sessions: tear the old one down completely first.
    let same_session = state.active_session.lock().await.as_deref() == Some(safe_session.as_str());
    if !same_session {
        teardown_client(state).await;
    }

    // Held for the whole initialisation so concurrent callers cannot spawn two runners.
    let mut client_guard = state.client.lock().await;
    *state.active_session.lock().await = Some(safe_session.clone());
    *state.api_id.lock().await = Some(api_id);

    if let Some(client) = client_guard.as_ref() {
        return Ok(client.clone());
    }

    stop_runner(state);

    let runner_num = state.runner_count.fetch_add(1, Ordering::SeqCst) + 1;
    log::info!("Initializing Telegram Client #{}", runner_num);

    let app_data_dir = app_handle.path().app_data_dir()
        .map_err(|e| format!("Failed to get app data dir: {}", e))?;
    std::fs::create_dir_all(&app_data_dir)
        .map_err(|e| format!("Failed to create app data dir: {}", e))?;

    let session_filename = format!("telegram_{}.session", safe_session);
    let session_path = app_data_dir.join(&session_filename);
    let session_path_str = session_path.to_string_lossy().to_string();
    log::info!("Opening session file: {}", session_filename);

    let session = match SqliteSession::open(&session_path_str) {
        Ok(s) => s,
        Err(e) => {
            // Never delete here: the failure may be temporary (e.g. a file lock).
            log::warn!("Could not open session ({}). Keeping a backup and starting fresh.", e);
            let backup = app_data_dir.join(format!("{}.bak", session_filename));
            std::fs::rename(&session_path, &backup)
                .map_err(|e| format!("Session file is unreadable and could not be moved: {}", e))?;
            SqliteSession::open(&session_path_str)
                .map_err(|e| format!("Failed to open session after recreation: {}", e))?
        }
    };

    let session = Arc::new(session);
    let pool = SenderPool::new(session.clone(), api_id);
    let client = Client::new(&pool);

    let (shutdown_tx, shutdown_rx) = oneshot::channel::<()>();
    *state.runner_shutdown.lock().map_err(|_| "Runner lock poisoned")? = Some(shutdown_tx);

    let SenderPool { runner, .. } = pool;
    tauri::async_runtime::spawn(async move {
        tokio::select! {
            _ = runner.run() => log::info!("Runner #{} exited", runner_num),
            _ = shutdown_rx => log::info!("Runner #{} shutdown requested", runner_num),
        }
    });

    *state.session.lock().await = Some(session);
    *client_guard = Some(client.clone());
    Ok(client)
}

#[tauri::command]
pub async fn cmd_connect(
    app_handle: tauri::AppHandle,
    state: State<'_, TelegramState>,
    api_id: i32,
    session_name: String,
) -> Result<bool, String> {
    ensure_client_initialized(&app_handle, &state, api_id, &session_name).await?;
    Ok(true)
}

/// Asks Telegram whether the current session is still authorized.
/// Returns "valid", "revoked" or "unknown" (e.g. offline). The frontend only
/// discards a session when this says "revoked".
#[tauri::command]
pub async fn cmd_session_status(state: State<'_, TelegramState>) -> Result<String, String> {
    let client = { state.client.lock().await.clone() };
    let Some(client) = client else { return Ok("unknown".to_string()) };

    let status = match client.invoke(&tl::functions::updates::GetState {}).await {
        Ok(_) => "valid",
        Err(e) if is_session_revoked(&e.to_string()) => "revoked",
        Err(e) => {
            log::warn!("Session check inconclusive: {}", e);
            "unknown"
        }
    };
    Ok(status.to_string())
}

/// Forgets a session that is dead or no longer referenced by any account.
#[tauri::command]
pub async fn cmd_discard_session(
    app_handle: tauri::AppHandle,
    state: State<'_, TelegramState>,
    session_name: String,
) -> Result<(), String> {
    let safe = sanitize_session_name(&session_name)?;
    let is_active = state.active_session.lock().await.as_deref() == Some(safe.as_str());
    if is_active {
        teardown_client(&state).await;
        *state.active_session.lock().await = None;
    }
    delete_session_files(&app_handle, &safe)
}

#[tauri::command]
pub async fn cmd_logout(
    app_handle: tauri::AppHandle,
    state: State<'_, TelegramState>,
) -> Result<bool, String> {
    log::info!("Logging out...");

    // Sign out while the network runner is still alive, otherwise the request
    // never leaves the machine and the session stays listed in Telegram.
    let client_opt = { state.client.lock().await.clone() };
    if let Some(client) = client_opt {
        match tokio::time::timeout(Duration::from_secs(10), client.sign_out()).await {
            Ok(Ok(_)) => log::info!("Signed out from Telegram."),
            Ok(Err(e)) => log::warn!("Sign out failed: {}", e),
            Err(_) => log::warn!("Sign out timed out."),
        }
    }

    teardown_client(&state).await;
    state.cancelled_transfers.write().await.clear();
    *state.api_id.lock().await = None;

    let session_name = state.active_session.lock().await.take();
    if let Some(name) = session_name {
        delete_session_files(&app_handle, &name)?;
    }
    Ok(true)
}

#[tauri::command]
pub async fn cmd_auth_request_code(
    app_handle: tauri::AppHandle,
    phone: String,
    api_id: i32,
    api_hash: String,
    session_name: String,
    state: State<'_, TelegramState>,
) -> Result<String, String> {
    
    if api_hash.trim().is_empty() {
        return Err("API Hash cannot be empty.".to_string());
    }
    let session_name = sanitize_session_name(&session_name)?;

    let client_handle = ensure_client_initialized(&app_handle, &state, api_id, &session_name).await?;
    
    log::info!("Requesting login code for session '{}'", session_name);
    let phone: String = phone.chars().filter(|c| c.is_ascii_digit() || *c == '+').collect();
    
    let mut last_error = String::new();
    
    // Retry up to 2 times for AUTH_RESTART or 500
    for i in 1..=2 {
        match client_handle.request_login_code(&phone, &api_hash).await {
            Ok(token) => {
                let mut token_guard = state.login_token.lock().await;
                *token_guard = Some(token);
                return Ok("code_sent".to_string());
            },
            Err(e) => {
                let err_msg = e.to_string();
                log::warn!("Error requesting code (Attempt {}): {}", i, err_msg);
                
                if err_msg.contains("AUTH_RESTART") || err_msg.contains("500") {
                    log::info!("AUTH_RESTART error detected. Retrying...");
                    last_error = err_msg;
                    // Prepare for retry
                    continue;
                }
                
                // Other errors, fail immediately
                return Err(map_error(e));
            }
        }
    }

    Err(format!("Telegram Error after retry: {}", last_error))
}

#[tauri::command]
pub async fn cmd_auth_sign_in(
    code: String,
    state: State<'_, TelegramState>,
) -> Result<AuthResult, String> {
    log::info!("Signing in with code...");
    
    let client = {
        let guard = state.client.lock().await;
        guard.as_ref().ok_or("Client not initialized")?.clone()
    };

    let token_guard = state.login_token.lock().await;
    let login_token = token_guard.as_ref().ok_or("No login session found (restart flow)")?;

    match client.sign_in(login_token, &code).await {
        Ok(_user) => {
             log::info!("Successfully logged in.");
             Ok(AuthResult {
                success: true,
                next_step: Some("dashboard".to_string()),
                error: None,
            })
        }
        Err(SignInError::PasswordRequired(token)) => {
            let mut pw_guard = state.password_token.lock().await;
            *pw_guard = Some(token);

            Ok(AuthResult {
                success: false,
                next_step: Some("password".to_string()),
                error: None,
            })
        }
        Err(SignInError::InvalidCode) => Err("That code is incorrect or has expired. Please try again.".to_string()),
        Err(SignInError::SignUpRequired { .. }) => Err("This phone number has no Telegram account. Create one in the Telegram app first.".to_string()),
        Err(e) => {
           log::error!("Sign in error: {}", e);
           Err(format!("Sign in failed: {}", e))
        }
    }
}

#[tauri::command]
pub async fn cmd_auth_check_password(
    password: String,
    state: State<'_, TelegramState>,
) -> Result<AuthResult, String> {
    let client = {
        let guard = state.client.lock().await;
        guard.as_ref().ok_or("Client not initialized")?.clone()
    };

    // Clone rather than take, so a mistyped password can be retried.
    let pw_token = state.password_token.lock().await.clone().ok_or("No password session found (restart the login)")?;

    match client.check_password(pw_token, password.as_str()).await {
        Ok(_user) => {
            log::info!("2FA Success.");
            *state.password_token.lock().await = None;
            Ok(AuthResult { success: true, next_step: Some("dashboard".to_string()), error: None })
        }
        Err(SignInError::InvalidPassword) => {
            // The server-side SRP parameters are single use: fetch fresh ones.
            if let Ok(token) = fetch_password_token(&client).await {
                *state.password_token.lock().await = Some(token);
            }
            Err("Incorrect password. Please try again.".to_string())
        }
        Err(e) => Err(format!("2FA Failed: {}", e)),
    }
}

async fn fetch_password_token(client: &Client) -> Result<PasswordToken, String> {
    let password: tl::types::account::Password = client
        .invoke(&tl::functions::account::GetPassword {})
        .await
        .map_err(map_error)?
        .into();
    Ok(PasswordToken::new(password))
}

/// The account behind the scanned QR code has two-factor auth enabled.
async fn qr_needs_password(client: &Client, state: &TelegramState) -> Result<AuthResult, String> {
    *state.password_token.lock().await = Some(fetch_password_token(client).await?);
    Ok(AuthResult { success: true, next_step: Some("password".to_string()), error: None })
}

/// QR Login -- Step 1: Export a login token and return the `tg://login?token=...` URL.
/// The frontend renders this as a QR code for the user to scan with their phone.
#[tauri::command]
pub async fn cmd_auth_qr_login(
    app_handle: tauri::AppHandle,
    api_id: i32,
    api_hash: String,
    session_name: String,
    state: State<'_, TelegramState>,
) -> Result<String, String> {
    if api_hash.trim().is_empty() {
        return Err("API Hash cannot be empty.".to_string());
    }
    let session_name = sanitize_session_name(&session_name)?;

    let client = ensure_client_initialized(&app_handle, &state, api_id, &session_name).await?;

    log::info!("Requesting QR login token...");

    let result = client.invoke(&tl::functions::auth::ExportLoginToken {
        api_id,
        api_hash: api_hash.clone(),
        except_ids: vec![],
    }).await;

    let result = match result {
        Ok(r) => r,
        Err(e) if e.to_string().contains("SESSION_PASSWORD_NEEDED") => {
            qr_needs_password(&client, &state).await?;
            return Ok("__password__".to_string());
        }
        Err(e) => return Err(format!("QR login failed: {}", map_error(e))),
    };

    match result {
        tl::enums::auth::LoginToken::Token(t) => {
            let encoded = URL_SAFE_NO_PAD.encode(&t.token);
            log::info!("QR login URL generated, expires at {}", t.expires);
            Ok(format!("tg://login?token={}", encoded))
        }
        tl::enums::auth::LoginToken::Success(_) => Ok("__authorized__".to_string()),
        tl::enums::auth::LoginToken::MigrateTo(m) => {
            // The account lives in another data centre: finish the login there.
            log::info!("QR login: migrating to DC {}", m.dc_id);
            let session = state.session.lock().await.clone().ok_or("Client not initialized")?;
            session.set_home_dc_id(m.dc_id);
            match client.invoke(&tl::functions::auth::ImportLoginToken { token: m.token }).await {
                Ok(tl::enums::auth::LoginToken::Success(_)) => Ok("__authorized__".to_string()),
                Ok(_) => Err("QR login did not complete. Please refresh the code.".to_string()),
                Err(e) if e.to_string().contains("SESSION_PASSWORD_NEEDED") => {
                    qr_needs_password(&client, &state).await?;
                    Ok("__password__".to_string())
                }
                Err(e) => Err(format!("QR login failed: {}", map_error(e))),
            }
        }
    }
}

/// QR Login -- Step 2: Poll for scan completion.
/// Checks if the session became authorized after the user scanned the QR code.
///
/// IMPORTANT: We must NOT call auth.exportLoginToken here for polling.
/// Each call to exportLoginToken generates a NEW token and invalidates the
/// previous one, causing the scanned QR code to fail with "Invalid code".
/// Instead, we check is_authorized() which succeeds once the phone app
/// accepts the token via auth.acceptLoginToken.
#[tauri::command]
pub async fn cmd_auth_qr_poll(
    state: State<'_, TelegramState>,
) -> Result<AuthResult, String> {
    let client = {
        let guard = state.client.lock().await;
        guard.as_ref().ok_or("Client not initialized")?.clone()
    };

    let waiting = AuthResult { success: false, next_step: Some("waiting".to_string()), error: None };
    match client.invoke(&tl::functions::updates::GetState {}).await {
        Ok(_) => {
            log::info!("QR login: session authorized!");
            Ok(AuthResult { success: true, next_step: Some("dashboard".to_string()), error: None })
        }
        Err(e) if e.to_string().contains("SESSION_PASSWORD_NEEDED") => qr_needs_password(&client, &state).await,
        Err(e) => {
            log::debug!("QR poll: not authorized yet ({})", e);
            Ok(waiting)
        }
    }
}

#[tauri::command]
pub async fn cmd_get_me(
    state: State<'_, TelegramState>,
) -> Result<crate::models::UserInfo, String> {
    let client = {
        state.client.lock().await.clone()
    }.ok_or_else(|| "Not connected".to_string())?;

    let me = client.get_me().await.map_err(map_error)?;
    let id = me.raw.id();

    let (phone, username, first_name) = match me.raw {
        tl::enums::User::User(u) => {
            (u.phone.unwrap_or_default(), u.username, u.first_name)
        },
        _ => (String::new(), None, None),
    };

    log::info!("cmd_get_me: id={}", id);

    Ok(crate::models::UserInfo {
        id,
        phone: if phone.is_empty() || phone.starts_with('+') { phone } else { format!("+{}", phone) },
        username,
        first_name: first_name.unwrap_or_default(),
    })
}

/// Fetches the signed-in user's current Telegram profile photo as a JPEG data URL.
/// Returns "" if the user has no profile photo. Cached per session in app_cache_dir.
#[tauri::command]
pub async fn cmd_get_profile_photo(
    app_handle: tauri::AppHandle,
    state: State<'_, TelegramState>,
) -> Result<String, String> {
    let client = state.client.lock().await.clone().ok_or_else(|| "Not connected".to_string())?;
    let session_name = state.active_session.lock().await.clone().unwrap_or_else(|| "default".to_string());
    let safe_name = sanitize_session_name(&session_name).unwrap_or_else(|_| "default".to_string());
    let cache_dir = app_handle.path().app_cache_dir().map_err(|e| e.to_string())?.join("avatars");
    let _ = std::fs::create_dir_all(&cache_dir);
    let cache_path = cache_dir.join(format!("{}.jpg", safe_name));

    let me = client.get_me().await.map_err(map_error)?;
    let self_peer = grammers_client::types::Peer::User(me);
    let mut photos = client.iter_profile_photos(&self_peer);
    let photo = match photos.next().await.map_err(map_error)? {
        Some(p) => p,
        None => {
            let _ = std::fs::remove_file(&cache_path);
            return Ok(String::new());
        }
    };

    let thumbs = photo.thumbs();
    let thumb = thumbs
        .iter()
        .filter(|t| matches!(t, grammers_client::types::photo_sizes::PhotoSize::Size(_) | grammers_client::types::photo_sizes::PhotoSize::Progressive(_)))
        .min_by_key(|t| t.size().abs_diff(24 * 1024));

    let bytes = if let Some(t) = thumb {
        let mut chunks = client.iter_download(t);
        let mut out = Vec::new();
        while let Some(chunk) = chunks.next().await.map_err(map_error)? {
            out.extend_from_slice(&chunk);
        }
        out
    } else if let Ok(cached) = std::fs::read(&cache_path) {
        cached
    } else {
        return Ok(String::new());
    };

    if bytes.is_empty() {
        return Ok(String::new());
    }
    let _ = std::fs::write(&cache_path, &bytes);
    Ok(format!("data:image/jpeg;base64,{}", base64::engine::general_purpose::STANDARD.encode(&bytes)))
}

#[cfg(test)]
mod tests {
    use super::sanitize_session_name;

    #[test]
    fn test_sanitize_session_name() {
        assert_eq!(sanitize_session_name("default_1"), Ok("default_1".to_string()));
        assert_eq!(sanitize_session_name("user-session"), Ok("user-session".to_string()));
        assert!(sanitize_session_name("").is_err());
        assert!(sanitize_session_name("../evil").is_err());
        assert!(sanitize_session_name("a/b").is_err());
        assert!(sanitize_session_name("a\\b").is_err());
        assert!(sanitize_session_name(&"a".repeat(65)).is_err());
    }
}
