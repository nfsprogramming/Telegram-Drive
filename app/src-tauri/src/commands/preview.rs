use tauri::State;
use tauri::Manager;
use grammers_client::types::Media;
use grammers_client::types::photo_sizes::PhotoSize;
use base64::{Engine as _, engine::general_purpose};
use crate::TelegramState;
use crate::bandwidth::BandwidthManager;
use crate::commands::utils::{is_vault_peer, map_error, require_client, resolve_peer, vault_key_for};
use crate::commands::fs::media_bytes;
use crate::crypto::ChunkDecryptor;

const PREVIEW_CACHE_MAX_FILES: usize = 30;
const PREVIEW_CACHE_MAX_TOTAL_BYTES: u64 = 80 * 1024 * 1024;

fn prune_preview_cache(cache_dir: &std::path::Path) {
    let read_dir = match std::fs::read_dir(cache_dir) {
        Ok(entries) => entries,
        Err(_) => return,
    };
    let mut files: Vec<(std::path::PathBuf, std::time::SystemTime, u64)> = Vec::new();
    for entry in read_dir.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        if let Ok(meta) = entry.metadata() {
            let modified = meta.modified().unwrap_or(std::time::SystemTime::UNIX_EPOCH);
            files.push((path, modified, meta.len()));
        }
    }
    files.sort_by_key(|(_, modified, _)| *modified);
    let mut total_bytes: u64 = files.iter().map(|(_, _, len)| *len).sum();
    while files.len() > PREVIEW_CACHE_MAX_FILES || total_bytes > PREVIEW_CACHE_MAX_TOTAL_BYTES {
        if let Some((path, _, len)) = files.first().cloned() {
            let _ = std::fs::remove_file(&path);
            total_bytes = total_bytes.saturating_sub(len);
            files.remove(0);
        } else {
            break;
        }
    }
}

/// Images up to this size are sent to the UI as data URLs.
const MAX_INLINE_BYTES: u64 = 25 * 1024 * 1024;
/// Full images larger than this are not fetched just to draw a thumbnail.
const MAX_THUMBNAIL_SOURCE_BYTES: u64 = 3 * 1024 * 1024;

fn image_mime(ext: &str) -> Option<&'static str> {
    match ext {
        "jpg" | "jpeg" => Some("image/jpeg"),
        "png" => Some("image/png"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "bmp" => Some("image/bmp"),
        "svg" => Some("image/svg+xml"),
        _ => None,
    }
}

fn data_url(mime: &str, bytes: &[u8]) -> String {
    format!("data:{};base64,{}", mime, general_purpose::STANDARD.encode(bytes))
}

/// Cache file name. Message ids are only unique within one chat of one account,
/// so both are part of the key.
async fn cache_key(state: &TelegramState, folder_id: Option<i64>, message_id: i32) -> String {
    let session = state.active_session.lock().await.clone().unwrap_or_default();
    let folder = folder_id.map(|id| id.to_string()).unwrap_or_else(|| "home".to_string());
    format!("{}_{}_{}", session, folder, message_id)
}

async fn download_bytes<D: grammers_client::types::Downloadable>(
    client: &grammers_client::Client,
    target: &D,
) -> Result<Vec<u8>, String> {
    let mut chunks = client.iter_download(target);
    let mut out = Vec::new();
    while let Some(chunk) = chunks.next().await.map_err(map_error)? {
        out.extend_from_slice(&chunk);
    }
    Ok(out)
}

/// Returns a data URL for images. Other types are not previewable.
#[tauri::command]
pub async fn cmd_get_preview(
    message_id: i32,
    folder_id: Option<i64>,
    app_handle: tauri::AppHandle,
    state: State<'_, TelegramState>,
    bw_state: State<'_, BandwidthManager>,
) -> Result<String, String> {
    let client = require_client(&state).await?;
    let peer = resolve_peer(&client, folder_id, &state.peer_cache).await?;
    let vault_key = vault_key_for(&state, folder_id, &peer).await?;

    let cache_dir = app_handle.path().app_cache_dir().map_err(|e| e.to_string())?.join("previews");
    let _ = std::fs::create_dir_all(&cache_dir);

    let messages = client.get_messages_by_id(&peer, &[message_id]).await.map_err(map_error)?;
    let msg = messages.into_iter().flatten().next().ok_or("File not found")?;
    let media = msg.media().ok_or("This message has no file")?;

    let ext = match &media {
        Media::Photo(_) => "jpg".to_string(),
        Media::Document(d) => std::path::Path::new(d.name())
            .extension()
            .map(|e| e.to_string_lossy().to_lowercase())
            .filter(|e| image_mime(e).is_some())
            .or_else(|| {
                d.mime_type()
                    .and_then(|m| m.strip_prefix("image/"))
                    .map(|m| m.replace("jpeg", "jpg").replace("svg+xml", "svg"))
            })
            .unwrap_or_default(),
        _ => String::new(),
    };
    let Some(mime) = image_mime(&ext) else {
        return Err("Preview not supported for this file type. Download it instead.".to_string());
    };
    let size = media_bytes(&media);
    if size > MAX_INLINE_BYTES {
        return Err("This image is too large to preview. Download it instead.".to_string());
    }

    // Decrypted vault content is never written to the cache.
    let cache_path = cache_dir.join(format!("{}.{}", cache_key(&state, folder_id, message_id).await, ext));
    if vault_key.is_none() {
        if let Ok(bytes) = std::fs::read(&cache_path) {
            return Ok(data_url(mime, &bytes));
        }
    }

    bw_state.can_transfer(size)?;
    let mut bytes = download_bytes(&client, &media).await?;
    bw_state.add_down(size);

    if let Some(key) = vault_key {
        let mut decryptor = ChunkDecryptor::new(key, size);
        let mut plain = decryptor.push(&bytes)?;
        plain.extend(decryptor.finish()?);
        bytes = plain;
    } else {
        // Write then rename so an interrupted write is never cached as complete.
        let tmp = cache_path.with_extension("part");
        if std::fs::write(&tmp, &bytes).is_ok() {
            let _ = std::fs::rename(&tmp, &cache_path);
        }
        prune_preview_cache(&cache_dir);
    }
    Ok(data_url(mime, &bytes))
}

#[tauri::command]
pub async fn cmd_clean_cache(
    app_handle: tauri::AppHandle,
) -> Result<(), String> {
    let base_cache = app_handle
        .path()
        .app_cache_dir()
        .map_err(|e: tauri::Error| e.to_string())?;
    for subdir in ["previews", "thumbnails"] {
        let dir = base_cache.join(subdir);
        if dir.exists() {
            let _ = std::fs::remove_dir_all(dir);
        }
    }
    Ok(())
}

/// Small thumbnail for file cards: a data URL, or "" when there is none.
/// Uses app_cache_dir so cmd_clean_cache purges thumbnails too.
#[tauri::command]
pub async fn cmd_get_thumbnail(
    message_id: i32,
    folder_id: Option<i64>,
    app_handle: tauri::AppHandle,
    state: State<'_, TelegramState>,
) -> Result<String, String> {
    let client = require_client(&state).await?;
    let peer = resolve_peer(&client, folder_id, &state.peer_cache).await?;
    if is_vault_peer(&peer) {
        return Ok(String::new());
    }

    let cache_dir = app_handle.path().app_cache_dir().map_err(|e| e.to_string())?.join("thumbnails");
    let _ = std::fs::create_dir_all(&cache_dir);
    let cache_path = cache_dir.join(cache_key(&state, folder_id, message_id).await);
    if let Ok(bytes) = std::fs::read(&cache_path) {
        return Ok(data_url("image/jpeg", &bytes));
    }

    let messages = client.get_messages_by_id(&peer, &[message_id]).await.map_err(map_error)?;
    let Some(media) = messages.into_iter().flatten().next().and_then(|m| m.media()) else {
        return Ok(String::new());
    };

    let thumbs = match &media {
        Media::Photo(p) => p.thumbs(),
        Media::Document(d) => d.thumbs(),
        _ => Vec::new(),
    };
    // Telegram's server-made thumbnail closest to 30 KB, instead of the original.
    let thumb = thumbs
        .iter()
        .filter(|t| matches!(t, PhotoSize::Size(_) | PhotoSize::Progressive(_)))
        .min_by_key(|t| t.size().abs_diff(30 * 1024));

    let (bytes, mime) = match (thumb, &media) {
        (Some(t), _) => (download_bytes(&client, t).await?, "image/jpeg"),
        (None, Media::Document(d))
            if d.mime_type().unwrap_or("").starts_with("image/")
                && media_bytes(&media) <= MAX_THUMBNAIL_SOURCE_BYTES =>
        {
            let mime = match d.mime_type() {
                Some("image/png") => "image/png",
                Some("image/gif") => "image/gif",
                Some("image/webp") => "image/webp",
                _ => "image/jpeg",
            };
            (download_bytes(&client, &media).await?, mime)
        }
        _ => return Ok(String::new()),
    };

    // Only JPEG results are cached, since the cache stores no type information.
    if mime == "image/jpeg" && !bytes.is_empty() {
        let _ = std::fs::write(&cache_path, &bytes);
    }
    Ok(data_url(mime, &bytes))
}
