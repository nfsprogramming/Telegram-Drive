//! Vault file encryption.
//!
//! Current format (v2): a 20 byte header (`TDV2` + 16 byte random salt), then
//! 1 MiB chunks, each `nonce | ciphertext | tag`. Every file has its own key, and
//! each chunk authenticates the header, its position and whether it is the last,
//! so swapped, reordered or removed chunks are rejected.
//!
//! Legacy format (v1): the same chunks with no header, keyed by password and
//! folder id. Still readable; never written any more.

use aes_gcm::{
    aead::{Aead, AeadCore, KeyInit, OsRng, Payload},
    Aes256Gcm, Key, Nonce,
};
use argon2::Argon2;
use rand::RngCore;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncReadExt, AsyncWriteExt, DuplexStream};
use zeroize::Zeroizing;

pub const CHUNK_SIZE: usize = 1024 * 1024;
/// Nonce (12 bytes) + authentication tag (16 bytes) added to every chunk.
pub const CHUNK_OVERHEAD: usize = 28;
pub const ENCRYPTED_CHUNK_SIZE: usize = CHUNK_SIZE + CHUNK_OVERHEAD;

const MAGIC: &[u8; 4] = b"TDV2";
pub const HEADER_LEN: usize = 20;
/// Marks v2 documents, so listings can show the right size without downloading.
pub const V2_MIME: &str = "application/x-telegram-drive-vault";

type KeyBytes = Zeroizing<Vec<u8>>;

fn argon2_key(password: &str, salt: &[u8]) -> Result<KeyBytes, String> {
    let mut key = Zeroizing::new(vec![0u8; 32]);
    Argon2::default()
        .hash_password_into(password.as_bytes(), salt, &mut key)
        .map_err(|e| format!("Key derivation failed: {}", e))?;
    Ok(key)
}

/// Secrets of one unlocked vault. Held in memory only, wiped when dropped.
pub struct VaultKey {
    password: Zeroizing<String>,
    legacy: KeyBytes,
    /// Per-file keys already derived, so seeking in a video stays fast.
    derived: Mutex<HashMap<[u8; 16], KeyBytes>>,
}

impl VaultKey {
    pub fn new(password: &str, folder_id: i64) -> Result<Self, String> {
        Ok(Self {
            password: Zeroizing::new(password.to_string()),
            legacy: argon2_key(password, &folder_id.to_le_bytes())?,
            derived: Mutex::new(HashMap::new()),
        })
    }

    fn file_key(&self, salt: [u8; 16]) -> Result<KeyBytes, String> {
        if let Some(key) = self.derived.lock().map_err(|_| "Key cache unavailable")?.get(&salt) {
            return Ok(key.clone());
        }
        let key = argon2_key(&self.password, &salt)?;
        self.derived.lock().map_err(|_| "Key cache unavailable")?.insert(salt, key.clone());
        Ok(key)
    }
}

fn chunk_aad(header: &[u8; HEADER_LEN], index: u64, last: bool) -> Vec<u8> {
    let mut aad = header.to_vec();
    aad.extend_from_slice(&index.to_le_bytes());
    aad.push(last as u8);
    aad
}

/// One stored vault file: its format, key and size.
pub struct FileCipher {
    key: KeyBytes,
    header: Option<[u8; HEADER_LEN]>,
    stored_len: u64,
}

impl FileCipher {
    /// `head` is the start of the stored file (at least `HEADER_LEN` bytes if it has them).
    pub fn open(vault: &VaultKey, head: &[u8], stored_len: u64) -> Result<Self, String> {
        if head.len() >= HEADER_LEN && head.starts_with(MAGIC) {
            let mut header = [0u8; HEADER_LEN];
            header.copy_from_slice(&head[..HEADER_LEN]);
            let mut salt = [0u8; 16];
            salt.copy_from_slice(&header[4..]);
            Ok(Self { key: vault.file_key(salt)?, header: Some(header), stored_len })
        } else {
            Ok(Self { key: vault.legacy.clone(), header: None, stored_len })
        }
    }

    fn header_len(&self) -> u64 {
        if self.header.is_some() { HEADER_LEN as u64 } else { 0 }
    }

    fn chunk_count(&self) -> u64 {
        self.stored_len.saturating_sub(self.header_len()).div_ceil(ENCRYPTED_CHUNK_SIZE as u64)
    }

    pub fn plaintext_len(&self) -> u64 {
        self.stored_len
            .saturating_sub(self.header_len() + self.chunk_count() * CHUNK_OVERHEAD as u64)
    }

    /// Where chunk `index` starts in the stored file.
    pub fn chunk_offset(&self, index: u64) -> u64 {
        self.header_len() + index * ENCRYPTED_CHUNK_SIZE as u64
    }

    fn decrypt_chunk(&self, index: u64, data: &[u8]) -> Result<Vec<u8>, String> {
        if data.len() < CHUNK_OVERHEAD || index >= self.chunk_count() {
            return Err("Decryption failed: the file is damaged.".to_string());
        }
        let aad = self.header
            .map(|h| chunk_aad(&h, index, index + 1 == self.chunk_count()))
            .unwrap_or_default();
        Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&self.key))
            .decrypt(Nonce::from_slice(&data[..12]), Payload { msg: &data[12..], aad: &aad })
            .map_err(|_| "Decryption failed: wrong password, or the file was altered.".to_string())
    }

    /// True if the first chunk in `head` decrypts, i.e. the password is right.
    pub fn verify(&self, head: &[u8]) -> bool {
        let start = self.header_len() as usize;
        let end = head.len().min(start + ENCRYPTED_CHUNK_SIZE);
        start < end && self.decrypt_chunk(0, &head[start..end]).is_ok()
    }
}

/// Incrementally decrypts a vault file fed in pieces of any size. A wrong key,
/// damaged or shortened data is an error, never silently partial output.
pub struct ChunkDecryptor {
    vault: Arc<VaultKey>,
    stored_len: u64,
    cipher: Option<FileCipher>,
    next_chunk: u64,
    buffer: Vec<u8>,
}

impl ChunkDecryptor {
    /// For a file read from its first byte.
    pub fn new(vault: Arc<VaultKey>, stored_len: u64) -> Self {
        Self { vault, stored_len, cipher: None, next_chunk: 0, buffer: Vec::new() }
    }

    /// For a file read from `cipher.chunk_offset(chunk)`.
    pub fn resume(vault: Arc<VaultKey>, cipher: FileCipher, chunk: u64) -> Self {
        let stored_len = cipher.stored_len;
        Self { vault, stored_len, cipher: Some(cipher), next_chunk: chunk, buffer: Vec::new() }
    }

    fn open(&mut self) -> Result<(), String> {
        if self.cipher.is_none() {
            let cipher = FileCipher::open(&self.vault, &self.buffer, self.stored_len)?;
            self.buffer.drain(..cipher.header_len() as usize);
            self.cipher = Some(cipher);
        }
        Ok(())
    }

    fn take(&mut self, len: usize) -> Result<Vec<u8>, String> {
        let chunk: Vec<u8> = self.buffer.drain(..len).collect();
        let cipher = self.cipher.as_ref().ok_or("Decryptor not initialised")?;
        let out = cipher.decrypt_chunk(self.next_chunk, &chunk)?;
        self.next_chunk += 1;
        Ok(out)
    }

    pub fn push(&mut self, data: &[u8]) -> Result<Vec<u8>, String> {
        self.buffer.extend_from_slice(data);
        if self.cipher.is_none() && self.buffer.len() < HEADER_LEN {
            return Ok(Vec::new());
        }
        self.open()?;
        let mut out = Vec::new();
        while self.buffer.len() >= ENCRYPTED_CHUNK_SIZE {
            out.extend(self.take(ENCRYPTED_CHUNK_SIZE)?);
        }
        Ok(out)
    }

    pub fn finish(&mut self) -> Result<Vec<u8>, String> {
        self.open()?;
        let out = match self.buffer.len() {
            0 => Vec::new(),
            len => self.take(len)?,
        };
        if Some(self.next_chunk) != self.cipher.as_ref().map(FileCipher::chunk_count) {
            return Err("Decryption failed: the file is incomplete.".to_string());
        }
        Ok(out)
    }
}

/// Plaintext length of a stored file, going by its document type.
pub fn plaintext_size(stored: u64, mime: &str) -> u64 {
    let body = if mime == V2_MIME { stored.saturating_sub(HEADER_LEN as u64) } else { stored };
    body.saturating_sub(body.div_ceil(ENCRYPTED_CHUNK_SIZE as u64) * CHUNK_OVERHEAD as u64)
}

/// Encrypts a reader on the fly in the v2 format.
/// Returns the ciphertext stream and its total size.
pub fn encrypt_stream<R: tokio::io::AsyncRead + Unpin + Send + 'static>(
    mut reader: R,
    vault: Arc<VaultKey>,
    size: u64,
) -> Result<(DuplexStream, u64), String> {
    let mut header = [0u8; HEADER_LEN];
    header[..4].copy_from_slice(MAGIC);
    OsRng.fill_bytes(&mut header[4..]);
    let mut salt = [0u8; 16];
    salt.copy_from_slice(&header[4..]);
    let key = vault.file_key(salt)?;

    let chunks = size.div_ceil(CHUNK_SIZE as u64);
    let total = HEADER_LEN as u64 + size + chunks * CHUNK_OVERHEAD as u64;
    let (mut tx, rx) = tokio::io::duplex(CHUNK_SIZE * 5);

    // Returning early drops `tx`, which makes the upload fail instead of truncating.
    tokio::spawn(async move {
        let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&key));
        if tx.write_all(&header).await.is_err() {
            return;
        }
        let mut buffer = vec![0u8; CHUNK_SIZE];
        for index in 0..chunks {
            // Fill the whole chunk: a single read() may return less than asked.
            let want = (size - index * CHUNK_SIZE as u64).min(CHUNK_SIZE as u64) as usize;
            if reader.read_exact(&mut buffer[..want]).await.is_err() {
                return;
            }
            let nonce = Aes256Gcm::generate_nonce(&mut OsRng);
            let aad = chunk_aad(&header, index, index + 1 == chunks);
            let Ok(sealed) = cipher.encrypt(&nonce, Payload { msg: &buffer[..want], aad: &aad }) else { return };
            if tx.write_all(&nonce).await.is_err() || tx.write_all(&sealed).await.is_err() {
                return;
            }
        }
    });

    Ok((rx, total))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Returns at most 7000 bytes per read, like a slow or networked file.
    struct ShortReads(Vec<u8>, usize);
    impl tokio::io::AsyncRead for ShortReads {
        fn poll_read(mut self: std::pin::Pin<&mut Self>, _: &mut std::task::Context<'_>, buf: &mut tokio::io::ReadBuf<'_>) -> std::task::Poll<std::io::Result<()>> {
            let end = (self.1 + buf.remaining().min(7000)).min(self.0.len());
            buf.put_slice(&self.0[self.1..end]);
            self.1 = end;
            std::task::Poll::Ready(Ok(()))
        }
    }

    fn sample(len: usize) -> Vec<u8> {
        (0..len).map(|i| (i % 251) as u8).collect()
    }

    async fn seal(plain: &[u8], vault: &Arc<VaultKey>) -> Vec<u8> {
        let (mut rx, size) = encrypt_stream(ShortReads(plain.to_vec(), 0), vault.clone(), plain.len() as u64).unwrap();
        let mut out = Vec::new();
        rx.read_to_end(&mut out).await.unwrap();
        assert_eq!(out.len() as u64, size);
        out
    }

    fn unseal(stored: &[u8], vault: &Arc<VaultKey>) -> Result<Vec<u8>, String> {
        let mut dec = ChunkDecryptor::new(vault.clone(), stored.len() as u64);
        let mut out = Vec::new();
        for piece in stored.chunks(512 * 1024) {
            out.extend(dec.push(piece)?);
        }
        out.extend(dec.finish()?);
        Ok(out)
    }

    #[tokio::test]
    async fn round_trip_and_seek() {
        let vault = Arc::new(VaultKey::new("pw", 42).unwrap());
        for len in [1, CHUNK_SIZE, CHUNK_SIZE * 2 + 12345] {
            let plain = sample(len);
            let stored = seal(&plain, &vault).await;
            assert_eq!(plaintext_size(stored.len() as u64, V2_MIME), len as u64);
            assert_eq!(unseal(&stored, &vault).unwrap(), plain);
            assert!(FileCipher::open(&vault, &stored, stored.len() as u64).unwrap().verify(&stored));
        }

        let plain = sample(CHUNK_SIZE * 2 + 500);
        let stored = seal(&plain, &vault).await;
        let cipher = FileCipher::open(&vault, &stored, stored.len() as u64).unwrap();
        let from = cipher.chunk_offset(1) as usize;
        let mut dec = ChunkDecryptor::resume(vault.clone(), cipher, 1);
        let mut out = dec.push(&stored[from..]).unwrap();
        out.extend(dec.finish().unwrap());
        assert_eq!(out, &plain[CHUNK_SIZE..]);
    }

    #[tokio::test]
    async fn tampering_and_wrong_password_are_rejected() {
        let vault = Arc::new(VaultKey::new("pw", 42).unwrap());
        let stored = seal(&sample(CHUNK_SIZE * 2 + 10), &vault).await;
        let chunk = |i: usize| HEADER_LEN + i * ENCRYPTED_CHUNK_SIZE;

        // Last chunk removed at an exact boundary.
        assert!(unseal(&stored[..chunk(2)], &vault).is_err());
        // Two chunks swapped.
        let mut swapped = stored[..HEADER_LEN].to_vec();
        swapped.extend_from_slice(&stored[chunk(1)..chunk(2)]);
        swapped.extend_from_slice(&stored[chunk(0)..chunk(1)]);
        swapped.extend_from_slice(&stored[chunk(2)..]);
        assert!(unseal(&swapped, &vault).is_err());

        let wrong = Arc::new(VaultKey::new("nope", 42).unwrap());
        assert!(unseal(&stored, &wrong).is_err());
        // Every file gets its own salt.
        assert_ne!(seal(b"x", &vault).await[..HEADER_LEN], seal(b"x", &vault).await[..HEADER_LEN]);
    }

    #[test]
    fn legacy_files_still_open() {
        let vault = Arc::new(VaultKey::new("pw", 42).unwrap());
        let key = argon2_key("pw", &42i64.to_le_bytes()).unwrap();
        let plain = sample(CHUNK_SIZE + 99);
        let mut stored = Vec::new();
        for part in plain.chunks(CHUNK_SIZE) {
            let nonce = Aes256Gcm::generate_nonce(&mut OsRng);
            let sealed = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&key)).encrypt(&nonce, part).unwrap();
            stored.extend_from_slice(&nonce);
            stored.extend(sealed);
        }
        assert_eq!(plaintext_size(stored.len() as u64, "video/mp4"), plain.len() as u64);
        assert_eq!(unseal(&stored, &vault).unwrap(), plain);
    }
}
