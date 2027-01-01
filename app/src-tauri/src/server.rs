use actix_web::{get, web, App, HttpRequest, HttpServer, HttpResponse, Responder};
use actix_cors::Cors;
use crate::commands::TelegramState;
use crate::commands::utils::{require_client, resolve_peer, vault_key_for};
use crate::commands::fs::media_bytes;
use crate::crypto::{ChunkDecryptor, FileCipher, CHUNK_SIZE};
use grammers_client::types::Media;

/// Matches the largest request size Telegram allows.
const MAX_CHUNK_SIZE: i32 = 512 * 1024;

use std::sync::Arc;

/// Holds the per-session streaming token for Actix validation
pub struct StreamTokenData {
    pub token: String,
}

#[derive(serde::Deserialize)]
struct StreamQuery {
    token: Option<String>,
}

/// Constant-time byte slice comparison to prevent timing side-channel attacks on token validation.
fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff: u8 = 0;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

/// Parses a single "bytes=a-b" range into an inclusive (start, end).
/// `Ok(None)` means "send everything", `Err` means unsatisfiable.
fn parse_range(header: Option<&str>, size: u64) -> Result<Option<(u64, u64)>, ()> {
    let Some(spec) = header.and_then(|h| h.strip_prefix("bytes=")) else { return Ok(None) };
    if spec.contains(',') {
        return Ok(None);
    }
    let Some((from, to)) = spec.split_once('-') else { return Ok(None) };
    let (start, end) = if from.is_empty() {
        let Ok(suffix) = to.parse::<u64>() else { return Ok(None) };
        if suffix == 0 {
            return Err(());
        }
        (size.saturating_sub(suffix), size.saturating_sub(1))
    } else {
        let Ok(start) = from.parse::<u64>() else { return Ok(None) };
        let end = if to.is_empty() {
            size.saturating_sub(1)
        } else {
            let Ok(end) = to.parse::<u64>() else { return Ok(None) };
            end.min(size.saturating_sub(1))
        };
        (start, end)
    };
    if start >= size || start > end {
        return Err(());
    }
    Ok(Some((start, end)))
}

#[get("/stream/{folder_id}/{message_id}")]
async fn stream_media(
    req: HttpRequest,
    path: web::Path<(String, i32)>,
    query: web::Query<StreamQuery>,
    data: web::Data<Arc<TelegramState>>,
    token_data: web::Data<StreamTokenData>,
) -> impl Responder {
    let (folder_id_str, message_id) = path.into_inner();

    // Validate session token in constant time
    match &query.token {
        Some(t) if constant_time_eq(t.as_bytes(), token_data.token.as_bytes()) => {}
        _ => {
            log::error!("Stream request: invalid or missing token for msg {}", message_id);
            return HttpResponse::Forbidden().body("Invalid or missing stream token");
        }
    }

    let folder_id = match folder_id_str.as_str() {
        "me" | "home" | "null" => None,
        other => match other.parse::<i64>() {
            Ok(id) => Some(id),
            Err(_) => return HttpResponse::BadRequest().body("Invalid folder ID"),
        },
    };

    let client = match require_client(&data).await {
        Ok(c) => c,
        Err(e) => return HttpResponse::ServiceUnavailable().body(e),
    };
    let peer = match resolve_peer(&client, folder_id, &data.peer_cache).await {
        Ok(p) => p,
        Err(e) => {
            log::error!("Stream request: peer resolution failed for msg {}: {}", message_id, e);
            return HttpResponse::BadRequest().body("Peer resolution failed");
        }
    };
    let vault_key = match vault_key_for(&data, folder_id, &peer).await {
        Ok(k) => k,
        Err(e) => return HttpResponse::Forbidden().body(e),
    };
    let msg = match client.get_messages_by_id(&peer, &[message_id]).await {
        Ok(messages) => messages.into_iter().flatten().next(),
        Err(e) => {
            log::error!("Stream request: error fetching message {}: {}", message_id, e);
            return HttpResponse::InternalServerError().body("Failed to fetch message");
        }
    };
    let Some(media) = msg.and_then(|m| m.media()) else {
        return HttpResponse::NotFound().body("Message or media not found");
    };

    let stored_size = media_bytes(&media);
    // Vault files start with a header that decides the key and the real size.
    let cipher = match &vault_key {
        Some(key) => {
            let head = match client.iter_download(&media).next().await {
                Ok(head) => head.unwrap_or_default(),
                Err(e) => {
                    log::error!("Stream request: could not read msg {}: {}", message_id, e);
                    return HttpResponse::InternalServerError().body("Failed to read file");
                }
            };
            match FileCipher::open(key, &head, stored_size) {
                Ok(c) => Some(c),
                Err(e) => return HttpResponse::InternalServerError().body(e),
            }
        }
        None => None,
    };
    let size = cipher.as_ref().map_or(stored_size, FileCipher::plaintext_len);
    let mime = mime_type_from_media(&media);

    let range_header = req.headers().get("Range").and_then(|v| v.to_str().ok());
    let range = match parse_range(range_header, size) {
        Ok(r) => r,
        Err(()) => {
            return HttpResponse::RangeNotSatisfiable()
                .insert_header(("Content-Range", format!("bytes */{}", size)))
                .finish()
        }
    };
    let (start, end) = range.unwrap_or((0, size.saturating_sub(1)));
    let length = if size == 0 { 0 } else { end - start + 1 };

    // Where to begin in the stored file, and how much output to discard first.
    // Vault files can only be decrypted from a chunk boundary.
    let chunk = start / CHUNK_SIZE as u64;
    let (stored_offset, mut skip) = match &cipher {
        Some(c) => (c.chunk_offset(chunk), start % CHUNK_SIZE as u64),
        None => (start, 0),
    };
    let part = MAX_CHUNK_SIZE as u64;
    let mut download = client.iter_download(&media).skip_chunks((stored_offset / part) as i32);
    let mut stored_skip = (stored_offset % part) as usize;
    let mut decryptor = vault_key.zip(cipher).map(|(key, c)| ChunkDecryptor::resume(key, c, chunk));

    let stream = async_stream::stream! {
        let mut remaining = length;
        let mut finished = false;
        while remaining > 0 && !finished {
            let data = match download.next().await {
                Ok(Some(mut bytes)) => {
                    let cut = stored_skip.min(bytes.len());
                    bytes.drain(..cut);
                    stored_skip -= cut;
                    match decryptor.as_mut() {
                        Some(d) => d.push(&bytes),
                        None => Ok(bytes),
                    }
                }
                Ok(None) => {
                    finished = true;
                    match decryptor.as_mut() {
                        Some(d) => d.finish(),
                        None => Ok(Vec::new()),
                    }
                }
                Err(e) => Err(e.to_string()),
            };
            let mut data = match data {
                Ok(d) => d,
                Err(e) => {
                    log::error!("Stream error on msg {}: {}", message_id, e);
                    yield Err(actix_web::error::ErrorInternalServerError("stream failed"));
                    break;
                }
            };
            let cut = (skip.min(data.len() as u64)) as usize;
            data.drain(..cut);
            skip -= cut as u64;
            data.truncate(remaining.min(data.len() as u64) as usize);
            remaining -= data.len() as u64;
            if !data.is_empty() {
                yield Ok::<_, actix_web::Error>(web::Bytes::from(data));
            }
        }
    };

    let mut response = if range.is_some() { HttpResponse::PartialContent() } else { HttpResponse::Ok() };
    if range.is_some() {
        response.insert_header(("Content-Range", format!("bytes {}-{}/{}", start, end, size)));
    }
    response
        .insert_header(("Content-Type", mime))
        .insert_header(("Accept-Ranges", "bytes"))
        .insert_header(("Cache-Control", "private, no-store"))
        .no_chunking(length)
        .streaming(stream)
}

fn mime_type_from_media(media: &Media) -> String {
    match media {
        Media::Document(d) => match d.mime_type() {
            Some(crate::crypto::V2_MIME) => mime_guess::from_path(d.name()).first_or_octet_stream().essence_str().to_string(),
            mime => mime.unwrap_or("application/octet-stream").to_string(),
        },
        Media::Photo(_) => "image/jpeg".to_string(),
        _ => "application/octet-stream".to_string(),
    }
}

/// Binds the preferred port, or any free one if another program holds it.
pub fn bind_local(preferred: u16) -> std::io::Result<std::net::TcpListener> {
    std::net::TcpListener::bind(("127.0.0.1", preferred)).or_else(|e| {
        log::warn!("Port {} unavailable ({}), using a free port instead", preferred, e);
        std::net::TcpListener::bind(("127.0.0.1", 0))
    })
}

pub fn start_server(state: Arc<TelegramState>, listener: std::net::TcpListener, token: String) -> std::io::Result<actix_web::dev::Server> {
    let port = listener.local_addr()?.port();
    let state_data = web::Data::new(state);
    let token_data = web::Data::new(StreamTokenData { token });
    
    log::info!("Starting Streaming Server on port {}", port);
    
    let server = HttpServer::new(move || {
        let cors = Cors::default()
            .allowed_origin("tauri://localhost")
            .allowed_origin("http://localhost:1420")
            .allowed_origin("https://tauri.localhost")
            .allowed_origin("http://tauri.localhost")
            .allowed_methods(vec!["GET", "OPTIONS"])
            .allow_any_header()
            .expose_headers(vec!["Accept-Ranges", "Content-Length", "Content-Range"]);

        App::new()
            .wrap(cors)
            .app_data(state_data.clone())
            .app_data(token_data.clone())
            .service(stream_media)
    })
    .client_request_timeout(std::time::Duration::from_secs(10))
    .listen(listener)?
    .run();

    log::info!("Streaming Server started successfully on http://127.0.0.1:{}", port);

    Ok(server)
}

#[cfg(test)]
mod tests {
    use super::constant_time_eq;

    #[test]
    fn test_constant_time_eq() {
        assert!(constant_time_eq(b"abcdef123456", b"abcdef123456"));
        assert!(!constant_time_eq(b"abcdef123456", b"abcdef123457"));
        assert!(!constant_time_eq(b"short", b"longer"));
    }

    #[test]
    fn busy_port_falls_back_to_a_free_one() {
        let held = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let busy = held.local_addr().unwrap().port();
        let other = super::bind_local(busy).unwrap().local_addr().unwrap().port();
        assert_ne!(other, busy);
    }

    #[test]
    fn test_parse_range() {
        use super::parse_range;
        assert_eq!(parse_range(None, 100), Ok(None));
        assert_eq!(parse_range(Some("bytes=0-"), 100), Ok(Some((0, 99))));
        assert_eq!(parse_range(Some("bytes=10-19"), 100), Ok(Some((10, 19))));
        assert_eq!(parse_range(Some("bytes=-10"), 100), Ok(Some((90, 99))));
        assert_eq!(parse_range(Some("bytes=90-500"), 100), Ok(Some((90, 99))));
        assert_eq!(parse_range(Some("bytes=100-"), 100), Err(()));
    }
}
