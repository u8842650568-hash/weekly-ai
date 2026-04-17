param(
    [string]$Mode = "dev"
)

$ErrorActionPreference = "Stop"
$ProjectRoot = $PSScriptRoot

Write-Host "========================================" -ForegroundColor Cyan
Write-Host "  weekly-ai startup script" -ForegroundColor Cyan
Write-Host "========================================" -ForegroundColor Cyan
Write-Host ""

if (-not (Test-Path "$ProjectRoot\apps\server\node_modules")) {
    Write-Host "[1/3] Installing server dependencies..." -ForegroundColor Yellow
    Set-Location "$ProjectRoot\apps\server"
    npm ci
    if ($LASTEXITCODE -ne 0) { throw "Server dependencies install failed" }
}

if (-not (Test-Path "$ProjectRoot\apps\forent\node_modules")) {
    Write-Host "[2/3] Installing frontend dependencies..." -ForegroundColor Yellow
    Set-Location "$ProjectRoot\apps\forent"
    npm ci
    if ($LASTEXITCODE -ne 0) { throw "Frontend dependencies install failed" }
}

if (-not (Test-Path "$ProjectRoot\apps\server\.env")) {
    if (Test-Path "$ProjectRoot\apps\server\.env.example") {
        Write-Host "[3/3] Copying env file..." -ForegroundColor Yellow
        Copy-Item "$ProjectRoot\apps\server\.env.example" "$ProjectRoot\apps\server\.env"
        Write-Host "Created .env file, please check config and run again" -ForegroundColor Green
        exit 0
    } else {
        throw "Missing .env.example file"
    }
}

Set-Location $ProjectRoot

if ($Mode -eq "dev") {
    Write-Host "[Start] Dev mode (frontend + backend)..." -ForegroundColor Green
    Write-Host "  - Backend: http://localhost:3004" -ForegroundColor Gray
    Write-Host "  - Frontend: http://localhost:5173" -ForegroundColor Gray
    Write-Host ""
    npm run dev
} elseif ($Mode -eq "start") {
    Write-Host "[Build] Production mode..." -ForegroundColor Yellow
    
    Write-Host "  Building backend..." -ForegroundColor Gray
    npm run build:server
    if ($LASTEXITCODE -ne 0) { throw "Backend build failed" }
    
    Write-Host "  Building frontend..." -ForegroundColor Gray
    npm run build:forent
    if ($LASTEXITCODE -ne 0) { throw "Frontend build failed" }
    
    Write-Host "[Start] Production mode..." -ForegroundColor Green
    Write-Host "  - Backend: http://localhost:3004" -ForegroundColor Gray
    Write-Host "  - Frontend: http://localhost:4173 (preview)" -ForegroundColor Gray
    Write-Host ""
    npm run start
} else {
    Write-Host "Usage: .\start.ps1 [-Mode dev|start]" -ForegroundColor Yellow
    Write-Host "  dev   - Dev mode (default)" -ForegroundColor Gray
    Write-Host "  start - Production mode (build then start)" -ForegroundColor Gray
}
