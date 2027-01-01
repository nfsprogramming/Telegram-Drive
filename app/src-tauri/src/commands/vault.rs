use tauri::State;
use crate::commands::TelegramState;
use crate::commands::utils::{map_error, require_client, resolve_peer};
use crate::crypto::{FileCipher, VaultKey, ENCRYPTED_CHUNK_SIZE, HEADER_LEN};
use std::sync::Arc;
use grammers_client::types::Media;

#[tauri::command]
pub async fn cmd_unlock_vault(
    folder_id: i64,
    password: &str,
    state: State<'_, TelegramState>,
) -> Result<(), String> {
    if password.is_empty() {
        return Err("Vault password cannot be empty.".to_string());
    }
    let key = Arc::new(VaultKey::new(password, folder_id)?);

    // Refuse a wrong password now; accepting it would encrypt new uploads with a
    // second key and make downloads of the old files fail.
    verify_key(folder_id, &key, &state).await?;
    
    // Store the derived key in memory
    let mut keys = state.vault_keys.write().await;
    keys.insert(folder_id, key);
    
    Ok(())
}

#[tauri::command]
pub async fn cmd_lock_vault(
    folder_id: i64,
    state: State<'_, TelegramState>,
) -> Result<(), String> {
    let mut keys = state.vault_keys.write().await;
    // The secrets are wiped once the last transfer using them finishes.
    keys.remove(&folder_id);
    
    Ok(())
}

#[tauri::command]
pub async fn cmd_is_vault_unlocked(
    folder_id: i64,
    state: State<'_, TelegramState>,
) -> Result<bool, String> {
    let keys = state.vault_keys.read().await;
    Ok(keys.contains_key(&folder_id))
}

/// Tries the key against the first chunk of recent files. An empty vault accepts
/// any password (the first upload defines it).
async fn verify_key(folder_id: i64, key: &VaultKey, state: &TelegramState) -> Result<(), String> {
    let client = require_client(state).await?;
    let peer = resolve_peer(&client, Some(folder_id), &state.peer_cache).await?;
    let mut messages = client.iter_messages(&peer);
    let mut tried = 0;

    while let Some(msg) = messages.next().await.map_err(map_error)? {
        let Some(media @ Media::Document(_)) = msg.media() else { continue };
        let stored_len = crate::commands::fs::media_bytes(&media);
        let mut download = client.iter_download(&media);
        let mut head = Vec::new();
        while head.len() < HEADER_LEN + ENCRYPTED_CHUNK_SIZE {
            match download.next().await.map_err(map_error)? {
                Some(bytes) => head.extend_from_slice(&bytes),
                None => break,
            }
        }
        if FileCipher::open(key, &head, stored_len)?.verify(&head) {
            return Ok(());
        }
        tried += 1;
        if tried >= 5 {
            break;
        }
    }

    if tried == 0 { Ok(()) } else { Err("Wrong vault password.".to_string()) }
}
