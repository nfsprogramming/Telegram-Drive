use tauri::{State, Emitter};
use grammers_client::types::{Media, Peer};
use grammers_client::InputMessage;
use grammers_tl_types as tl;
use crate::TelegramState;
use crate::models::{FolderMetadata, FileMetadata};
use crate::bandwidth::BandwidthManager;
use crate::commands::utils::{resolve_peer, map_error, require_client, vault_key_for, is_vault_peer, VAULT_MARKER};
use crate::crypto::ChunkDecryptor;

/// Largest rendition of a photo, in bytes.
pub(crate) fn photo_bytes(p: &grammers_client::types::media::Photo) -> u64 {
    let mut size = 0i32;
    if let Some(tl::enums::Photo::Photo(raw)) = &p.raw.photo {
        for s in &raw.sizes {
            match s {
                tl::enums::PhotoSize::Size(ps) => size = size.max(ps.size),
                tl::enums::PhotoSize::Progressive(ps) => size = size.max(*ps.sizes.iter().max().unwrap_or(&0)),
                _ => {}
            }
        }
    }
    size.max(0) as u64
}

pub(crate) fn media_bytes(media: &Media) -> u64 {
    match media {
        Media::Document(d) => d.size().max(0) as u64,
        Media::Photo(p) => photo_bytes(p),
        _ => 0,
    }
}

fn extension_of(name: &str) -> Option<String> {
    std::path::Path::new(name).extension().map(|e| e.to_string_lossy().to_lowercase())
}

/// Display name of a file. Renaming edits the caption (Telegram cannot change the
/// attached filename), so a caption that looks like a filename of the same type
/// takes priority over the original attribute.
fn display_name(message_id: i32, caption: &str, attribute: Option<&str>, mime: &str) -> String {
    let caption = caption.trim();
    let attribute = attribute.filter(|a| !a.is_empty());
    let caption_is_name = !caption.is_empty()
        && !caption.contains('\n')
        && caption.chars().count() <= 255
        && extension_of(caption).is_some()
        && attribute.is_none_or(|a| extension_of(a) == extension_of(caption));
    if caption_is_name {
        return caption.to_string();
    }
    match attribute {
        Some(a) => a.to_string(),
        None => {
            let ext = mime.split('/').next_back().unwrap_or("bin");
            format!("file_{}.{}", message_id, ext)
        }
    }
}

fn filename_attribute(doc: &tl::types::Document) -> Option<&str> {
    doc.attributes.iter().find_map(|a| match a {
        tl::enums::DocumentAttribute::Filename(f) => Some(f.file_name.as_str()),
        _ => None,
    })
}

/// (name, size, mime) for any downloadable message, `None` for links, polls etc.
fn describe(msg: &grammers_client::types::Message) -> Option<(String, u64, String)> {
    match msg.media()? {
        Media::Document(d) => {
            let mime = d.mime_type().unwrap_or("application/octet-stream").to_string();
            let attr = match d.raw.document.as_ref() {
                Some(tl::enums::Document::Document(inner)) => filename_attribute(inner),
                _ => None,
            };
            let name = display_name(msg.id(), msg.text(), attr, &mime);
            Some((name, d.size().max(0) as u64, mime))
        }
        Media::Photo(p) => {
            let original = format!("photo_{}.jpg", msg.id());
            let name = display_name(msg.id(), msg.text(), Some(&original), "image/jpeg");
            Some((name, photo_bytes(&p), "image/jpeg".to_string()))
        }
        _ => None,
    }
}

#[tauri::command]
pub async fn cmd_create_folder(
    name: String,
    state: State<'_, TelegramState>,
) -> Result<FolderMetadata, String> {
    let name = name.trim().to_string();
    if name.is_empty() || name.chars().count() > 120 {
        return Err("Folder name must be between 1 and 120 characters.".to_string());
    }
    let client = require_client(&state).await?;
    log::info!("Creating Telegram Channel: {}", name);

    let result = client.invoke(&tl::functions::channels::CreateChannel {
        broadcast: true,
        megagroup: false,
        title: format!("{} [TD]", name),
        about: "Telegram Drive Storage Folder\n[telegram-drive-folder]".to_string(),
        geo_point: None,
        address: None,
        for_import: false,
        forum: false,
        ttl_period: None,
    }).await.map_err(map_error)?;

    let (chat_id, access_hash) = match result {
        tl::enums::Updates::Updates(u) => {
            match u.chats.first().ok_or("No chat in updates")? {
                tl::enums::Chat::Channel(c) => (c.id, c.access_hash.unwrap_or(0)),
                _ => return Err("Created chat is not a channel".to_string()),
            }
        }
        _ => return Err("Unexpected response from Telegram".to_string()),
    };

    // Explicitly disable auto-delete so files are never expired.
    let _ = client.invoke(&tl::functions::messages::SetHistoryTtl {
        peer: tl::enums::InputPeer::Channel(tl::types::InputPeerChannel { channel_id: chat_id, access_hash }),
        period: 0,
    }).await;

    Ok(FolderMetadata { id: chat_id, name, parent_id: None })
}

#[tauri::command]
pub async fn cmd_delete_folder(
    folder_id: i64,
    state: State<'_, TelegramState>,
) -> Result<bool, String> {
    let client = require_client(&state).await?;
    log::info!("Leaving folder/channel: {}", folder_id);

    let peer = resolve_peer(&client, Some(folder_id), &state.peer_cache).await?;
    let input_channel = match peer {
        Peer::Channel(c) => tl::enums::InputChannel::Channel(tl::types::InputChannel {
            channel_id: c.raw.id,
            access_hash: c.raw.access_hash.ok_or("No access hash for channel")?,
        }),
        _ => return Err("Only channels (folders) can be removed.".to_string()),
    };

    client.invoke(&tl::functions::channels::LeaveChannel { channel: input_channel })
        .await
        .map_err(|e| format!("Failed to leave channel: {}", map_error(e)))?;
    state.peer_cache.write().await.remove(&folder_id);
    state.vault_keys.write().await.remove(&folder_id);
    Ok(true)
}

#[tauri::command]
pub async fn cmd_deduplicate_folder(
    folder_id: Option<i64>,
    state: State<'_, TelegramState>,
) -> Result<usize, String> {
    let client = require_client(&state).await?;
    let peer = resolve_peer(&client, folder_id, &state.peer_cache).await?;
    if is_vault_peer(&peer) {
        return Err("Duplicate cleanup is not available for vaults.".to_string());
    }

    // Deletion is permanent, so only documents count (photos have no real name)
    // and name, size and type must all match. Messages arrive newest first, so
    // the newest copy is kept.
    let mut seen = std::collections::HashSet::new();
    let mut to_delete = Vec::new();
    let mut msgs = client.iter_messages(&peer);
    while let Some(msg) = msgs.next().await.map_err(map_error)? {
        if !matches!(msg.media(), Some(Media::Document(_))) {
            continue;
        }
        if let Some(key) = describe(&msg) {
            if !seen.insert(key) {
                to_delete.push(msg.id());
            }
        }
    }

    for batch in to_delete.chunks(100) {
        client.delete_messages(&peer, batch).await.map_err(map_error)?;
    }
    Ok(to_delete.len())
}


#[derive(Clone, serde::Serialize)]
struct ProgressPayload {
    id: String,
    percent: u8,
    uploaded_bytes: u64,
    total_bytes: u64,
    speed_bytes_per_sec: u64,
}

/// Async reader wrapper that tracks bytes read for progress reporting.
/// Wraps a tokio File and counts how many bytes have been consumed.
struct ProgressReader {
    inner: tokio::io::BufReader<tokio::fs::File>,
    bytes_read: std::sync::Arc<std::sync::atomic::AtomicU64>,
}

impl ProgressReader {
    async fn new(path: &str, _app_handle: &tauri::AppHandle) -> Result<(Self, u64, std::sync::Arc<std::sync::atomic::AtomicU64>), String> {
        #[cfg(target_os = "android")]
        let (file, size) = {
            if path.starts_with("content://") {
                use tauri_plugin_android_fs::{AndroidFsExt, FileAccessMode, FileUri};
                let api = _app_handle.android_fs();
                let file_uri = FileUri::from_uri(path);
                let std_file = api.open_file(&file_uri, FileAccessMode::Read).map_err(|e| e.to_string())?;
                let size = std_file.metadata().map_err(|e| e.to_string())?.len();
                (tokio::fs::File::from_std(std_file), size)
            } else {
                let file = tokio::fs::File::open(path).await.map_err(|e| e.to_string())?;
                let size = file.metadata().await.map_err(|e| e.to_string())?.len();
                (file, size)
            }
        };

        #[cfg(not(target_os = "android"))]
        let (file, size) = {
            let file = tokio::fs::File::open(path).await.map_err(|e| e.to_string())?;
            let size = file.metadata().await.map_err(|e| e.to_string())?.len();
            (file, size)
        };

        let counter = std::sync::Arc::new(std::sync::atomic::AtomicU64::new(0));
        let reader = Self {
            inner: tokio::io::BufReader::new(file),
            bytes_read: counter.clone(),
        };
        Ok((reader, size, counter))
    }
}

impl tokio::io::AsyncRead for ProgressReader {
    fn poll_read(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        buf: &mut tokio::io::ReadBuf<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        let before = buf.filled().len();
        let result = std::pin::Pin::new(&mut self.inner).poll_read(cx, buf);
        if let std::task::Poll::Ready(Ok(())) = &result {
            let after = buf.filled().len();
            let delta = (after - before) as u64;
            self.bytes_read.fetch_add(delta, std::sync::atomic::Ordering::Relaxed);
        }
        result
    }
}

/// Resolves once the frontend has asked for this transfer to be cancelled.
async fn wait_for_cancel(cancelled: &tokio::sync::RwLock<std::collections::HashSet<String>>, id: &str) {
    loop {
        if !id.is_empty() && cancelled.read().await.contains(id) {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    }
}

/// A free path next to `path`: "a.txt" -> "a (1).txt".
fn unused_path(path: &str) -> String {
    let p = std::path::Path::new(path);
    if !p.exists() {
        return path.to_string();
    }
    let stem = p.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    let ext = p.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    (1..10_000)
        .map(|n| p.with_file_name(format!("{} ({}){}", stem, n, ext)))
        .find(|c| !c.exists())
        .map(|c| c.to_string_lossy().to_string())
        .unwrap_or_else(|| path.to_string())
}

/// Delete a partial file with retries (best-effort cleanup)
fn cleanup_partial_file(path: &str) {
    let path = path.to_string();
    std::thread::spawn(move || {
        for attempt in 0..5 {
            match std::fs::remove_file(&path) {
                Ok(()) => {
                    log::info!("Cleaned up partial file: {}", path);
                    return;
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => return,
                Err(e) => {
                    log::warn!("Cleanup attempt {}/5 failed for {}: {}", attempt + 1, path, e);
                    std::thread::sleep(std::time::Duration::from_secs(1));
                }
            }
        }
    });
}

#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub struct FileScanResult {
    pub uri: String,
    pub name: String,
    pub size: u64,
}

#[tauri::command]
pub async fn cmd_scan_folder(uri: String, _app_handle: tauri::AppHandle) -> Result<Vec<FileScanResult>, String> {
    #[cfg(target_os = "android")]
    {
        let ctx = ndk_context::android_context();
        let vm = unsafe { jni::JavaVM::from_raw(ctx.vm().cast()) }.map_err(|e| format!("JNI VM error: {}", e))?;
        let mut env = vm.attach_current_thread().map_err(|e| format!("JNI env error: {}", e))?;
        
        let android_context = unsafe { jni::objects::JObject::from_raw(ctx.context().cast()) };
        let j_uri = env.new_string(&uri).map_err(|e| e.to_string())?;

        let result = call_app_static(
            &mut env,
            &android_context,
            "com.nfsprogramming.telegramdrive.FolderScanner",
            "scanDirectory",
            "(Landroid/content/Context;Ljava/lang/String;)Ljava/lang/String;",
            &[
                jni::objects::JValue::Object(&android_context),
                jni::objects::JValue::Object(&j_uri.into())
            ]
        ).map_err(|e| format!("JNI call error: {}", e))?;

        let j_str: jni::objects::JString = result.l().map_err(|e| e.to_string())?.into();
        let json_str: String = env.get_string(&j_str).map_err(|e| e.to_string())?.into();

        let parsed: Vec<serde_json::Value> = serde_json::from_str(&json_str).unwrap_or_default();
        let mut results = Vec::new();
        for item in parsed {
            results.push(FileScanResult {
                uri: item["uri"].as_str().unwrap_or("").to_string(),
                name: item["name"].as_str().unwrap_or("").to_string(),
                size: item["size"].as_u64().unwrap_or(0),
            });
        }
        return Ok(results);
    }
    
    #[cfg(not(target_os = "android"))]
    {
        use walkdir::WalkDir;
        let mut results = Vec::new();
        let base_path = std::path::Path::new(&uri);
        for entry in WalkDir::new(base_path).into_iter().filter_map(|e| e.ok()) {
            if entry.file_type().is_file() {
                let path = entry.path();
                let rel_path = path.strip_prefix(base_path).unwrap_or(path).to_string_lossy().to_string();
                let name = rel_path.replace("\\", "/");
                let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
                results.push(FileScanResult {
                    uri: path.to_string_lossy().to_string(),
                    name,
                    size,
                });
            }
        }
        Ok(results)
    }
}

#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub struct FileInfoResult {
    pub name: String,
    pub size: u64,
}

#[tauri::command]
pub async fn cmd_get_file_info(uri: String, _app_handle: tauri::AppHandle) -> Result<FileInfoResult, String> {
    #[cfg(target_os = "android")]
    {
        let ctx = ndk_context::android_context();
        let vm = unsafe { jni::JavaVM::from_raw(ctx.vm().cast()) }.map_err(|e| format!("JNI VM error: {}", e))?;
        let mut env = vm.attach_current_thread().map_err(|e| format!("JNI env error: {}", e))?;
        
        let android_context = unsafe { jni::objects::JObject::from_raw(ctx.context().cast()) };
        let j_uri = env.new_string(&uri).map_err(|e| e.to_string())?;

        let result = call_app_static(
            &mut env,
            &android_context,
            "com.nfsprogramming.telegramdrive.FileResolver",
            "getFileInfo",
            "(Landroid/content/Context;Ljava/lang/String;)Ljava/lang/String;",
            &[
                jni::objects::JValue::Object(&android_context),
                jni::objects::JValue::Object(&j_uri.into())
            ]
        ).map_err(|e| format!("JNI call error: {}", e))?;

        let j_str: jni::objects::JString = result.l().map_err(|e| e.to_string())?.into();
        let json_str: String = env.get_string(&j_str).map_err(|e| e.to_string())?.into();

        let parsed: serde_json::Value = serde_json::from_str(&json_str).unwrap_or_default();
        return Ok(FileInfoResult {
            name: parsed["name"].as_str().unwrap_or("file").to_string(),
            size: parsed["size"].as_u64().unwrap_or(0),
        });
    }
    
    #[cfg(not(target_os = "android"))]
    {
        let file = std::path::Path::new(&uri);
        let name = file.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| "file".to_string());
        let size = std::fs::metadata(&uri).map(|m| m.len()).unwrap_or(0);
        Ok(FileInfoResult { name, size })
    }
}

/// Returns a small local file the user just uploaded, for content indexing.
#[tauri::command]
pub async fn cmd_read_for_index(path: String) -> Result<tauri::ipc::Response, String> {
    const MAX: u64 = 5 * 1024 * 1024;
    let allowed = std::path::Path::new(&path)
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| ["pdf", "txt", "md", "csv", "json", "jpg", "jpeg", "png", "webp", "bmp"].contains(&e.to_ascii_lowercase().as_str()));
    let meta = tokio::fs::metadata(&path).await.map_err(|e| e.to_string())?;
    if !allowed || !meta.is_file() || meta.len() > MAX {
        return Err("This file is not indexed.".to_string());
    }
    let bytes = tokio::fs::read(&path).await.map_err(|e| e.to_string())?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
pub async fn cmd_start_foreground_service() -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        if let Ok(ctx) = std::panic::catch_unwind(|| ndk_context::android_context()) {
            if let Ok(vm) = unsafe { jni::JavaVM::from_raw(ctx.vm().cast()) } {
                if let Ok(mut env) = vm.attach_current_thread() {
                    let android_context = unsafe { jni::objects::JObject::from_raw(ctx.context().cast()) };
                    call_transfer_service_method(
                        &mut env,
                        &android_context,
                        "startService",
                        "(Landroid/content/Context;)V",
                        &[jni::objects::JValue::Object(&android_context)]
                    );
                }
            }
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn cmd_stop_foreground_service() -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        if let Ok(ctx) = std::panic::catch_unwind(|| ndk_context::android_context()) {
            if let Ok(vm) = unsafe { jni::JavaVM::from_raw(ctx.vm().cast()) } {
                if let Ok(mut env) = vm.attach_current_thread() {
                    let android_context = unsafe { jni::objects::JObject::from_raw(ctx.context().cast()) };
                    call_transfer_service_method(
                        &mut env,
                        &android_context,
                        "stopService",
                        "(Landroid/content/Context;)V",
                        &[jni::objects::JValue::Object(&android_context)]
                    );
                }
            }
        }
    }
    Ok(())
}

/// Calls a static method on one of the app's own Kotlin classes. JNI's default
/// lookup from a native thread only sees system classes, so the app's class
/// loader is needed.
#[cfg(target_os = "android")]
fn call_app_static<'local>(
    env: &mut jni::JNIEnv<'local>,
    android_context: &jni::objects::JObject,
    class_name: &str,
    method_name: &str,
    sig: &str,
    args: &[jni::objects::JValue],
) -> Result<jni::objects::JValueOwned<'local>, jni::errors::Error> {
    let result = (|| {
        let loader = env.call_method(android_context, "getClassLoader", "()Ljava/lang/ClassLoader;", &[])?.l()?;
        let name = env.new_string(class_name)?;
        let class = env.call_method(loader, "loadClass", "(Ljava/lang/String;)Ljava/lang/Class;", &[jni::objects::JValue::Object(&name)])?.l()?;
        env.call_static_method(jni::objects::JClass::from(class), method_name, sig, args)
    })();
    // A pending Java exception would crash the next JNI call.
    if result.is_err() && env.exception_check().unwrap_or(false) {
        let _ = env.exception_clear();
    }
    result
}

#[cfg(target_os = "android")]
fn call_transfer_service_method(
    env: &mut jni::JNIEnv,
    android_context: &jni::objects::JObject,
    method_name: &str,
    sig: &str,
    args: &[jni::objects::JValue],
) {
    let _ = call_app_static(env, android_context, "com.nfsprogramming.telegramdrive.TransferService", method_name, sig, args);
}

pub fn update_foreground_progress(_active_count: i32, _title: &str, _text: &str, _percent: i32) {
    #[cfg(target_os = "android")]
    {
        if let Ok(ctx) = std::panic::catch_unwind(|| ndk_context::android_context()) {
            unsafe {
                if let Ok(vm) = jni::JavaVM::from_raw(ctx.vm().cast()) {
                    if let Ok(mut env) = vm.attach_current_thread() {
                        let android_context = jni::objects::JObject::from_raw(ctx.context().cast());
                        if let Ok(j_title) = env.new_string(_title) {
                            if let Ok(j_text) = env.new_string(_text) {
                                call_transfer_service_method(
                                    &mut env,
                                    &android_context,
                                    "updateProgress",
                                    "(Landroid/content/Context;ILjava/lang/String;Ljava/lang/String;I)V",
                                    &[
                                        jni::objects::JValue::Object(&android_context),
                                        jni::objects::JValue::Int(_active_count),
                                        jni::objects::JValue::Object(&j_title.into()),
                                        jni::objects::JValue::Object(&j_text.into()),
                                        jni::objects::JValue::Int(_percent),
                                    ]
                                );
                            }
                        }
                    }
                }
            }
        }
    }
}


#[tauri::command]
pub async fn cmd_cancel_transfer(
    transfer_id: String,
    state: State<'_, TelegramState>,
) -> Result<bool, String> {
    log::info!("Cancelling transfer: {}", transfer_id);
    state.cancelled_transfers.write().await.insert(transfer_id);
    Ok(true)
}

#[tauri::command]
pub async fn cmd_upload_file(
    path: String,
    folder_id: Option<i64>,
    transfer_id: Option<String>,
    app_handle: tauri::AppHandle,
    state: State<'_, TelegramState>,
    bw_state: State<'_, BandwidthManager>,
) -> Result<i32, String> {
    let size = {
        #[cfg(target_os = "android")]
        {
            if path.starts_with("content://") {
                use tauri_plugin_android_fs::{AndroidFsExt, FileAccessMode, FileUri};
                let api = app_handle.android_fs();
                let file_uri = FileUri::from_uri(&path);
                let std_file = api.open_file(&file_uri, FileAccessMode::Read).map_err(|e| e.to_string())?;
                std_file.metadata().map_err(|e| e.to_string())?.len()
            } else {
                std::fs::metadata(&path).map_err(|e| e.to_string())?.len()
            }
        }
        #[cfg(not(target_os = "android"))]
        {
            std::fs::metadata(&path).map_err(|e| e.to_string())?.len()
        }
    };
    if size == 0 {
        return Err("Telegram does not accept empty files.".to_string());
    }
    if size > 4 * 1024 * 1024 * 1024 {
        return Err("File is larger than Telegram's 4 GB limit.".to_string());
    }
    bw_state.can_transfer(size)?;

    let tid = transfer_id.unwrap_or_default();
    // A retry reuses the id, so forget any earlier cancellation.
    state.cancelled_transfers.write().await.remove(&tid);

    let client = require_client(&state).await?;
    // Resolve the destination and its encryption key before sending any bytes.
    let peer = resolve_peer(&client, folder_id, &state.peer_cache).await?;
    let vault_key = vault_key_for(&state, folder_id, &peer).await?;

    // Emit start progress
    if !tid.is_empty() {
        let _ = app_handle.emit("upload-progress", ProgressPayload {
            id: tid.clone(), percent: 0, uploaded_bytes: 0, total_bytes: size, speed_bytes_per_sec: 0,
        });
    }

    // Create progress-tracking reader
    let (reader, file_size, bytes_counter) = ProgressReader::new(&path, &app_handle).await?;
    
    // Attempt to extract real file name from content:// URI or fallback to standard path.
    let file_name = {
        #[cfg(target_os = "android")]
        {
            if path.starts_with("content://") {
                let ctx = ndk_context::android_context();
                let vm = unsafe { jni::JavaVM::from_raw(ctx.vm().cast()) }.map_err(|e| format!("JNI VM error: {}", e))?;
                let mut env = vm.attach_current_thread().map_err(|e| format!("JNI env error: {}", e))?;
                
                let android_context = unsafe { jni::objects::JObject::from_raw(ctx.context().cast()) };
                let j_uri = env.new_string(&path).map_err(|e| e.to_string())?;

                if let Ok(result) = call_app_static(
            &mut env,
            &android_context,
            "com.nfsprogramming.telegramdrive.FileResolver",
                    "getFileInfo",
                    "(Landroid/content/Context;Ljava/lang/String;)Ljava/lang/String;",
                    &[
                        jni::objects::JValue::Object(&android_context),
                        jni::objects::JValue::Object(&j_uri.into())
                    ]
                ) {
                    if let Ok(j_str) = result.l() {
                        let j_str_obj: jni::objects::JString = j_str.into();
                        let file_name_result = if let Ok(json_str) = env.get_string(&j_str_obj) {
                            let rust_str: String = json_str.into();
                            let parsed: serde_json::Value = serde_json::from_str(&rust_str).unwrap_or_default();
                            parsed["name"].as_str().unwrap_or("file").to_string()
                        } else { "file".to_string() };
                        file_name_result
                    } else { "file".to_string() }
                } else { "file".to_string() }
            } else {
                std::path::Path::new(&path).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| "file".to_string())
            }
        }
        #[cfg(not(target_os = "android"))]
        {
            std::path::Path::new(&path).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| "file".to_string())
        }
    };

    // Spawn a progress reporter task that emits events every 250ms
    let cancelled = state.cancelled_transfers.clone();
    let progress_tid = tid.clone();
    let progress_handle = app_handle.clone();
    let progress_counter = bytes_counter.clone();
    let progress_task = if !tid.is_empty() {
        Some(tokio::spawn(async move {
            let mut last_bytes: u64 = 0;
            let mut last_time = std::time::Instant::now();
            loop {
                tokio::time::sleep(std::time::Duration::from_millis(250)).await;
                let current = progress_counter.load(std::sync::atomic::Ordering::Relaxed);
                let now = std::time::Instant::now();
                let dt = now.duration_since(last_time).as_secs_f64();
                let speed = if dt > 0.0 { ((current - last_bytes) as f64 / dt) as u64 } else { 0 };
                let percent = if file_size > 0 { ((current as f64 / file_size as f64) * 100.0).min(99.0) as u8 } else { 0 };

                let _ = progress_handle.emit("upload-progress", ProgressPayload {
                    id: progress_tid.clone(), percent, uploaded_bytes: current, total_bytes: file_size, speed_bytes_per_sec: speed,
                });
                
                update_foreground_progress(1, "Uploading...", &format!("{}%", percent), percent as i32);

                last_bytes = current;
                last_time = now;

                if current >= file_size { break; }
                // Check cancellation
                if cancelled.read().await.contains(&progress_tid) { break; }
            }
        }))
    } else {
        None
    };

    let client_clone = client.clone();
    let mut upload = tokio::spawn(async move {
        let mut reader = reader;
        if let Some(key) = vault_key {
            let (mut encrypted_reader, final_size) = crate::crypto::encrypt_stream(reader, key, file_size)
                .map_err(std::io::Error::other)?;
            client_clone.upload_stream(&mut encrypted_reader, final_size as usize, file_name).await
        } else {
            client_clone.upload_stream(&mut reader, file_size as usize, file_name).await
        }
    });

    // Cancelling aborts the upload immediately instead of after the last byte.
    let upload_result = tokio::select! {
        result = &mut upload => Some(result),
        _ = wait_for_cancel(&state.cancelled_transfers, &tid) => None,
    };
    if let Some(t) = progress_task { t.abort(); }

    let Some(upload_result) = upload_result else {
        upload.abort();
        state.cancelled_transfers.write().await.remove(&tid);
        return Err("Transfer cancelled".to_string());
    };
    let upload_result = upload_result.map_err(|e| format!("Upload task failed: {}", e))?;

    let uploaded_file = upload_result.map_err(map_error)?;
    let mut message = InputMessage::new().text("");
    if is_vault_peer(&peer) {
        message = message.mime_type(crate::crypto::V2_MIME);
    }
    let message = message.file(uploaded_file);

    let sent_msg = client.send_message(&peer, message).await.map_err(map_error)?;

    bw_state.add_up(size);

    // Emit completion
    if !tid.is_empty() {
        let _ = app_handle.emit("upload-progress", ProgressPayload {
            id: tid, percent: 100, uploaded_bytes: size, total_bytes: size, speed_bytes_per_sec: 0,
        });
    }

    Ok(sent_msg.id())
}

#[tauri::command]
pub async fn cmd_delete_file(
    message_id: i32,
    folder_id: Option<i64>,
    state: State<'_, TelegramState>,
) -> Result<bool, String> {
    let client = require_client(&state).await?;
    let peer = resolve_peer(&client, folder_id, &state.peer_cache).await?;
    client.delete_messages(&peer, &[message_id]).await.map_err(map_error)?;
    Ok(true)
}

/// Downloads one file. With `keep_existing`, an existing file at `save_path` is
/// left alone and a numbered name is used. Returns the path actually written.
#[tauri::command]
pub async fn cmd_download_file(
    message_id: i32,
    save_path: String,
    folder_id: Option<i64>,
    transfer_id: Option<String>,
    keep_existing: Option<bool>,
    app_handle: tauri::AppHandle,
    state: State<'_, TelegramState>,
    bw_state: State<'_, BandwidthManager>,
) -> Result<String, String> {
    let tid = transfer_id.unwrap_or_default();
    state.cancelled_transfers.write().await.remove(&tid);

    let client = require_client(&state).await?;
    let peer = resolve_peer(&client, folder_id, &state.peer_cache).await?;
    let vault_key = vault_key_for(&state, folder_id, &peer).await?;

    let messages = client.get_messages_by_id(&peer, &[message_id]).await.map_err(map_error)?;
    let msg = messages.into_iter().flatten().next().ok_or("Message not found")?;
    let media = msg.media().ok_or("No media in message")?;

    let total_size = media_bytes(&media);
    bw_state.can_transfer(total_size)?;

    // Write to a temporary file so a failure never destroys an existing file or
    // leaves a truncated one that looks complete.
    let is_content_uri = save_path.starts_with("content://");
    let final_path = if keep_existing.unwrap_or(false) && !is_content_uri {
        unused_path(&save_path)
    } else {
        save_path.clone()
    };
    let write_path = if is_content_uri { final_path.clone() } else { format!("{}.part", final_path) };

    let mut file = {
        #[cfg(target_os = "android")]
        {
            if is_content_uri {
                use tauri_plugin_android_fs::{AndroidFsExt, FileAccessMode, FileUri};
                let api = app_handle.android_fs();
                api.open_file(&FileUri::from_uri(&write_path), FileAccessMode::Write).map_err(|e| e.to_string())?
            } else {
                std::fs::File::create(&write_path).map_err(|e| e.to_string())?
            }
        }
        #[cfg(not(target_os = "android"))]
        {
            std::fs::File::create(&write_path).map_err(|e| e.to_string())?
        }
    };

    let emit = |percent: u8, done: u64, speed: u64| {
        if !tid.is_empty() {
            let _ = app_handle.emit("download-progress", ProgressPayload {
                id: tid.clone(), percent, uploaded_bytes: done, total_bytes: total_size, speed_bytes_per_sec: speed,
            });
        }
    };
    emit(0, 0, 0);

    let mut downloaded: u64 = 0;
    let transfer = async {
        let mut chunks = client.iter_download(&media);
        let mut decryptor = vault_key.map(|key| ChunkDecryptor::new(key, total_size));
        let mut received: u64 = 0;
        let mut last_emit = std::time::Instant::now();
        let mut last_bytes: u64 = 0;

        while let Some(chunk) = chunks.next().await.map_err(|e| format!("Download error: {}", map_error(e)))? {
            received += chunk.len() as u64;
            let data = match decryptor.as_mut() {
                Some(d) => d.push(&chunk)?,
                None => chunk,
            };
            std::io::Write::write_all(&mut file, &data).map_err(|e| e.to_string())?;
            downloaded += data.len() as u64;

            let dt = last_emit.elapsed().as_secs_f64();
            if dt >= 0.25 {
                let speed = ((received - last_bytes) as f64 / dt) as u64;
                let percent = (received * 100).checked_div(total_size).unwrap_or(0).min(99) as u8;
                emit(percent, received, speed);
                update_foreground_progress(1, "Downloading...", &format!("{}%", percent), percent as i32);
                last_emit = std::time::Instant::now();
                last_bytes = received;
            }
        }
        if let Some(mut d) = decryptor {
            let tail = d.finish()?;
            std::io::Write::write_all(&mut file, &tail).map_err(|e| e.to_string())?;
            downloaded += tail.len() as u64;
        }
        std::io::Write::flush(&mut file).map_err(|e| e.to_string())
    };

    let outcome: Result<(), String> = tokio::select! {
        result = transfer => result,
        _ = wait_for_cancel(&state.cancelled_transfers, &tid) => Err("Transfer cancelled".to_string()),
    };
    drop(file);

    let outcome = outcome.and_then(|()| {
        if is_content_uri {
            Ok(())
        } else {
            std::fs::rename(&write_path, &final_path).map_err(|e| e.to_string())
        }
    });
    if let Err(e) = outcome {
        state.cancelled_transfers.write().await.remove(&tid);
        if !is_content_uri {
            cleanup_partial_file(&write_path);
        }
        return Err(e);
    }

    bw_state.add_down(total_size);
    emit(100, downloaded, 0);
    Ok(final_path)
}

#[tauri::command]
pub async fn cmd_move_files(
    message_ids: Vec<i32>,
    source_folder_id: Option<i64>,
    target_folder_id: Option<i64>,
    state: State<'_, TelegramState>,
) -> Result<bool, String> {
    if source_folder_id == target_folder_id { return Ok(true); }
    let client = require_client(&state).await?;

    let source_peer = resolve_peer(&client, source_folder_id, &state.peer_cache).await?;
    let target_peer = resolve_peer(&client, target_folder_id, &state.peer_cache).await?;
    // Forwarding copies bytes as they are, so it cannot encrypt or decrypt.
    if is_vault_peer(&source_peer) || is_vault_peer(&target_peer) {
        return Err("Files cannot be moved into or out of a vault. Download and upload them instead.".to_string());
    }

    let mut failed = 0;
    for batch in message_ids.chunks(100) {
        let forwarded = client.forward_messages(&target_peer, batch, &source_peer).await
            .map_err(|e| format!("Forward failed: {}", map_error(e)))?;
        // Only delete originals that are confirmed to exist at the destination.
        let copied: Vec<i32> = batch.iter().zip(&forwarded).filter(|(_, m)| m.is_some()).map(|(id, _)| *id).collect();
        failed += batch.len() - copied.len();
        if !copied.is_empty() {
            client.delete_messages(&source_peer, &copied).await
                .map_err(|e| format!("Copied, but deleting the originals failed: {}", map_error(e)))?;
        }
    }

    if failed > 0 {
        return Err(format!("{} file(s) could not be moved and were left where they are.", failed));
    }
    Ok(true)
}

#[tauri::command]
pub async fn cmd_duplicate_files(
    message_ids: Vec<i32>,
    folder_id: Option<i64>,
    state: State<'_, TelegramState>,
) -> Result<bool, String> {
    let client = require_client(&state).await?;
    let peer = resolve_peer(&client, folder_id, &state.peer_cache).await?;
    let forwarded = client.forward_messages(&peer, &message_ids, &peer).await
        .map_err(|e| format!("Duplicate failed: {}", map_error(e)))?;
    if forwarded.iter().any(|m| m.is_none()) {
        return Err("Telegram did not copy every file.".to_string());
    }
    Ok(true)
}


#[tauri::command]
pub async fn cmd_get_files(
    folder_id: Option<i64>,
    state: State<'_, TelegramState>,
) -> Result<Vec<FileMetadata>, String> {
    let client = require_client(&state).await?;
    let peer = resolve_peer(&client, folder_id, &state.peer_cache).await?;
    let is_vault = is_vault_peer(&peer);

    let mut files = Vec::new();
    let mut msgs = client.iter_messages(&peer);
    while let Some(msg) = msgs.next().await.map_err(map_error)? {
        let Some((name, size, mime)) = describe(&msg) else { continue };
        let size = if is_vault { crate::crypto::plaintext_size(size, &mime) } else { size };
        // The vault marker type says nothing about the content, so go by the name.
        let mime = if mime == crate::crypto::V2_MIME {
            mime_guess::from_path(&name).first_or_octet_stream().essence_str().to_string()
        } else {
            mime
        };
        files.push(FileMetadata {
            id: msg.id() as i64,
            folder_id,
            file_ext: extension_of(&name),
            name,
            size,
            mime_type: Some(mime),
            created_at: msg.date().to_rfc3339(),
            icon_type: "file".into(),
        });
    }
    Ok(files)
}

#[tauri::command]
pub async fn cmd_rename_file(
    message_id: i32,
    folder_id: Option<i64>,
    new_name: String,
    state: State<'_, TelegramState>,
) -> Result<bool, String> {
    let new_name = new_name.trim().to_string();
    if new_name.is_empty() || new_name.chars().count() > 255 || new_name.contains(['/', '\\', '\n']) {
        return Err("Names must be 1-255 characters without slashes.".to_string());
    }
    let client = require_client(&state).await?;
    let peer = resolve_peer(&client, folder_id, &state.peer_cache).await?;

    let messages = client.get_messages_by_id(&peer, &[message_id]).await.map_err(map_error)?;
    let msg = messages.into_iter().flatten().next().ok_or("File not found")?;
    let (current, _, _) = describe(&msg).ok_or("Only files can be renamed")?;

    // Keep the file type: the name is only recognised with a matching extension.
    let new_name = match extension_of(&current) {
        Some(ext) if extension_of(&new_name).as_deref() != Some(ext.as_str()) => format!("{}.{}", new_name, ext),
        Some(_) => new_name,
        None => return Err("This file has no extension and cannot be renamed.".to_string()),
    };

    match client.edit_message(&peer, message_id, InputMessage::new().text(new_name)).await {
        Ok(_) => Ok(true),
        Err(e) => {
            log::error!("Failed to rename file: {}", e);
            let text = map_error(e);
            if text.contains("MESSAGE_NOT_MODIFIED") {
                Ok(true)
            } else if text.contains("MESSAGE_AUTHOR_REQUIRED") || text.contains("MESSAGE_EDIT_TIME_EXPIRED") {
                Err("Telegram does not allow renaming this file (for example, forwarded or older messages).".to_string())
            } else {
                Err(format!("Rename failed: {}", text))
            }
        }
    }
}

/// Searches the drive only: Saved Messages plus the given folders. Results from
/// other chats are dropped so delete/move can never touch unrelated messages.
#[tauri::command]
pub async fn cmd_search_global(
    query: String,
    folder_ids: Vec<i64>,
    state: State<'_, TelegramState>,
) -> Result<Vec<FileMetadata>, String> {
    let client = require_client(&state).await?;
    let my_id = match resolve_peer(&client, None, &state.peer_cache).await? {
        Peer::User(u) => u.raw.id(),
        _ => return Err("Could not identify the current user".to_string()),
    };

    let result = client.invoke(&tl::functions::messages::SearchGlobal {
        q: query,
        filter: tl::enums::MessagesFilter::InputMessagesFilterDocument,
        min_date: 0,
        max_date: 0,
        offset_rate: 0,
        offset_peer: tl::enums::InputPeer::Empty,
        offset_id: 0,
        limit: 100,
        folder_id: None,
        broadcasts_only: false,
        groups_only: false,
        users_only: false,
    }).await.map_err(map_error)?;

    let messages = match result {
        tl::enums::messages::Messages::Messages(m) => m.messages,
        tl::enums::messages::Messages::Slice(m) => m.messages,
        _ => Vec::new(),
    };

    let mut files = Vec::new();
    for message in messages {
        let tl::enums::Message::Message(m) = message else { continue };
        let folder_id = match m.peer_id {
            tl::enums::Peer::User(u) if u.user_id == my_id => None,
            tl::enums::Peer::Channel(c) if folder_ids.contains(&c.channel_id) => Some(c.channel_id),
            _ => continue,
        };
        let Some(tl::enums::MessageMedia::Document(d)) = m.media else { continue };
        let Some(tl::enums::Document::Document(doc)) = d.document else { continue };
        let name = display_name(m.id, &m.message, filename_attribute(&doc), &doc.mime_type);
        let created_at = chrono::DateTime::from_timestamp(m.date as i64, 0)
            .map(|d| d.to_rfc3339())
            .unwrap_or_default();
        files.push(FileMetadata {
            id: m.id as i64,
            folder_id,
            file_ext: extension_of(&name),
            name,
            size: doc.size.max(0) as u64,
            mime_type: Some(doc.mime_type.clone()),
            created_at,
            icon_type: "file".into(),
        });
    }
    Ok(files)
}

#[tauri::command]
pub async fn cmd_scan_folders(
    state: State<'_, TelegramState>,
) -> Result<Vec<FolderMetadata>, String> {
    let client_opt = { state.client.lock().await.clone() };
    if client_opt.is_none() { 
        return Ok(Vec::new());
    }
    let client = client_opt.unwrap();
    
    let mut folders = Vec::new();
    let mut dialogs = client.iter_dialogs();
    
    log::info!("Starting Folder Scan...");

    while let Some(dialog) = dialogs.next().await.map_err(|e| e.to_string())? {
        // Populate peer cache for every dialog we encounter (free priming)
        match &dialog.peer {
            Peer::Channel(c) => {
                let id = c.raw.id;
                state.peer_cache.write().await.insert(id, dialog.peer.clone());

                let name = c.raw.title.clone();
                let access_hash = c.raw.access_hash.unwrap_or(0);
                
                log::debug!("[SCAN] Processing Channel: '{}' (ID: {})", name, id);

                // Strategy 1: Title
                if name.to_lowercase().contains("[td]") {
                    log::info!(" -> MATCH via Title: {}", name);
                    let display_name = name.replace(" [TD]", "").replace(" [td]", "").replace("[TD]", "").replace("[td]", "").trim().to_string();
                    folders.push(FolderMetadata { id, name: display_name, parent_id: None });
                    continue; 
                }

                // Strategy 2: About
                let input_chan = tl::enums::InputChannel::Channel(tl::types::InputChannel {
                    channel_id: c.raw.id,
                    access_hash,
                });
                
                match client.invoke(&tl::functions::channels::GetFullChannel {
                    channel: input_chan,
                }).await {
                    Ok(tl::enums::messages::ChatFull::Full(f)) => {
                        if let tl::enums::ChatFull::Full(cf) = f.full_chat {
                             if cf.about.contains("[telegram-drive-folder]") {
                                 log::info!(" -> MATCH via About: {}", name);
                                 folders.push(FolderMetadata { id, name: name.clone(), parent_id: None });
                             }
                        }
                    },
                    Err(e) => log::warn!(" -> Failed to get full info: {}", e),
                }
            },
            Peer::User(u) => {
                state.peer_cache.write().await.insert(u.raw.id(), dialog.peer.clone());
                log::debug!("[SCAN] Cached User Peer: {}", u.raw.id());
            },
            peer => {
                log::debug!("[SCAN] Skipped Peer: {:?}", peer);
            }
        }
    }
    
    log::info!("Scan complete. Found {} folders. Peer cache size: {}.", folders.len(), state.peer_cache.read().await.len());

    Ok(folders)
}

#[tauri::command]
pub async fn cmd_get_total_storage(
    state: State<'_, TelegramState>,
) -> Result<u64, String> {
    let client = require_client(&state).await?;
    let mut peers = vec![resolve_peer(&client, None, &state.peer_cache).await?];

    let mut dialogs = client.iter_dialogs();
    while let Some(dialog) = dialogs.next().await.map_err(map_error)? {
        if let Peer::Channel(c) = &dialog.peer {
            let title = c.title();
            if title.to_lowercase().contains("[td]") || title.contains(VAULT_MARKER) {
                peers.push(dialog.peer.clone());
            }
        }
    }

    // Errors are returned rather than shown as a misleadingly small total.
    let mut total: u64 = 0;
    for peer in peers {
        let mut msgs = client.iter_messages(&peer);
        while let Some(msg) = msgs.next().await.map_err(map_error)? {
            if let Some(media) = msg.media() {
                total += media_bytes(&media);
            }
        }
    }
    Ok(total)
}

#[cfg(test)]
mod tests {
    use super::display_name;

    #[test]
    fn renamed_caption_wins_but_random_text_does_not() {
        assert_eq!(display_name(1, "new.pdf", Some("old.pdf"), "application/pdf"), "new.pdf");
        assert_eq!(display_name(1, "see this", Some("old.pdf"), "application/pdf"), "old.pdf");
        assert_eq!(display_name(1, "v1.2", Some("old.pdf"), "application/pdf"), "old.pdf");
        assert_eq!(display_name(7, "", None, "video/mp4"), "file_7.mp4");
    }
}
