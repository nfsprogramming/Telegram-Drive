use grammers_client::Client;
use grammers_client::types::Peer;
use tauri::State;
use crate::bandwidth::BandwidthManager;
use std::collections::HashMap;
use std::sync::Arc;
use tokio::sync::RwLock;

/// Cache key for the user's own peer (Saved Messages).
const SELF_PEER_KEY: i64 = i64::MIN;

/// Marker in a channel title that identifies an encrypted vault.
pub const VAULT_MARKER: char = '\u{1F512}';

pub const NOT_CONNECTED: &str = "Not connected to Telegram yet. Please try again in a moment.";

/// Returns the live client, or a clear error. Commands must never pretend to succeed.
pub async fn require_client(state: &crate::TelegramState) -> Result<Client, String> {
    state.client.lock().await.clone().ok_or_else(|| NOT_CONNECTED.to_string())
}

/// True when Telegram says this session can never be used again.
pub fn is_session_revoked(error: &str) -> bool {
    [
        "SESSION_REVOKED",
        "SESSION_EXPIRED",
        "AUTH_KEY_UNREGISTERED",
        "AUTH_KEY_INVALID",
        "AUTH_KEY_DUPLICATED",
        "USER_DEACTIVATED",
    ]
    .iter()
    .any(|code| error.contains(code))
}

/// Resolve a folder_id to a Telegram Peer, using the cache for O(1) lookups.
///
/// - `folder_id == None` -> the user's own peer (Saved Messages)
/// - Cache miss -> scans all dialogs, then updates the cache
pub async fn resolve_peer(
    client: &Client,
    folder_id: Option<i64>,
    peer_cache: &Arc<RwLock<HashMap<i64, Peer>>>,
) -> Result<Peer, String> {
    let key = folder_id.unwrap_or(SELF_PEER_KEY);
    if let Some(peer) = peer_cache.read().await.get(&key) {
        return Ok(peer.clone());
    }

    let Some(fid) = folder_id else {
        let me = Peer::User(client.get_me().await.map_err(map_error)?);
        peer_cache.write().await.insert(SELF_PEER_KEY, me.clone());
        return Ok(me);
    };

    // Collect first: holding the write lock across network calls would block
    // every other command until the scan finished.
    log::debug!("Peer cache miss for folder_id={}, scanning dialogs...", fid);
    let mut seen = Vec::new();
    let mut dialogs = client.iter_dialogs();
    while let Some(dialog) = dialogs.next().await.map_err(map_error)? {
        let id = match &dialog.peer {
            Peer::Channel(c) => Some(c.raw.id),
            Peer::User(u) => Some(u.raw.id()),
            _ => None,
        };
        if let Some(id) = id {
            seen.push((id, dialog.peer.clone()));
        }
    }
    let mut cache = peer_cache.write().await;
    cache.extend(seen);
    cache.get(&fid).cloned().ok_or_else(|| format!("Folder/Chat {} not found", fid))
}

pub fn is_vault_peer(peer: &Peer) -> bool {
    matches!(peer, Peer::Channel(c) if c.title().contains(VAULT_MARKER))
}

/// The encryption key to use for `peer`: `None` for normal folders, and an error
/// for a locked vault so that nothing is ever stored or saved unencrypted.
pub async fn vault_key_for(
    state: &crate::TelegramState,
    folder_id: Option<i64>,
    peer: &Peer,
) -> Result<Option<Arc<crate::crypto::VaultKey>>, String> {
    let key = match folder_id {
        Some(id) => state.vault_keys.read().await.get(&id).cloned(),
        None => None,
    };
    if key.is_none() && is_vault_peer(peer) {
        return Err("This vault is locked. Unlock it with its password first.".to_string());
    }
    Ok(key)
}

/// Clear the peer cache (called on logout)
pub async fn clear_peer_cache(peer_cache: &Arc<RwLock<HashMap<i64, Peer>>>) {
    peer_cache.write().await.clear();
}

#[tauri::command]
pub fn cmd_log(message: String) {
    log::info!("[FRONTEND] {}", message);
}

#[tauri::command]
pub async fn cmd_clear_peer_cache(state: State<'_, crate::TelegramState>) -> Result<(), String> {
    // Account switch: drop the client, its runner, caches and vault keys.
    crate::commands::auth::teardown_client(&state).await;
    Ok(())
}

#[tauri::command]
pub fn cmd_get_bandwidth(bw_state: State<'_, BandwidthManager>) -> crate::bandwidth::BandwidthStats {
    bw_state.get_stats()
}

pub fn map_error(e: impl std::fmt::Display) -> String {
    let err_str = e.to_string();
    if err_str.contains("FLOOD_WAIT") {
        // Expected format: ... (value: 1234)
        if let Some(start) = err_str.find("(value: ") {
             let rest = &err_str[start + 8..];
             if let Some(end) = rest.find(')') {
                 if let Ok(seconds) = rest[..end].parse::<i64>() {
                     return format!("FLOOD_WAIT_{}", seconds);
                 }
             }
        }
        // Fallback if parsing fails but we know it's a flood wait
        return "FLOOD_WAIT_60".to_string();
    }
    err_str
}
