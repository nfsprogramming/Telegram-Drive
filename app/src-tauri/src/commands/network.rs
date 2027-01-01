use std::net::TcpStream;
use std::time::Duration;

/// Ultra-lightweight network check
/// 
/// Simply tries to connect to Telegram's servers without using grammers.
/// This avoids the stack overflow bug from grammers reconnection logic.
#[tauri::command]
pub async fn cmd_is_network_available() -> Result<bool, String> {
    // Try to connect to Telegram's production DC
    // Using a very short timeout to keep it lightweight
    tokio::task::spawn_blocking(|| {
        // Several data centres: a single blocked address must not read as offline.
        ["149.154.167.50:443", "149.154.175.53:443", "91.108.56.130:443"]
            .iter()
            .filter_map(|a| a.parse().ok())
            .any(|a| TcpStream::connect_timeout(&a, Duration::from_secs(2)).is_ok())
    })
    .await
    .map_err(|e| e.to_string())
}
