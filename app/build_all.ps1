Set-Location -Path $PSScriptRoot
npm run tauri build
if ($LASTEXITCODE -eq 0) {
    npm run tauri android build -- --apk true
}
