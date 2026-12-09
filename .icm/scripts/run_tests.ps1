# Deterministic ICM Verification Script
Write-Host "1/4 Running ChronoWard Frontend Unit Tests..." -ForegroundColor Cyan
npm test
if ($LASTEXITCODE -ne 0) {
    Write-Error "Frontend tests failed!"
    exit 1
}
Write-Host "Frontend unit tests passed." -ForegroundColor Green

Write-Host "2/4 Running ChronoWard Backend Rust Unit Tests..." -ForegroundColor Cyan
cargo test --manifest-path src-tauri/Cargo.toml
if ($LASTEXITCODE -ne 0) {
    Write-Error "Backend Rust tests failed!"
    exit 1
}
Write-Host "Backend Rust unit tests passed." -ForegroundColor Green

Write-Host "3/4 Running Cargo Clippy (--all-targets -D warnings)..." -ForegroundColor Cyan
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
if ($LASTEXITCODE -ne 0) {
    Write-Error "Cargo Clippy reported warnings or errors!"
    exit 1
}
Write-Host "Cargo Clippy passed with 0 warnings." -ForegroundColor Green

Write-Host "4/4 Running Cargo Audit (--deny unsound)..." -ForegroundColor Cyan
cargo audit --file src-tauri/Cargo.lock --deny unsound
if ($LASTEXITCODE -ne 0) {
    Write-Error "Cargo Audit failed!"
    exit 1
}
Write-Host "All verification gates passed successfully." -ForegroundColor Green
