param()

$ErrorActionPreference = "Stop"

function Invoke-InDir([string]$Path, [scriptblock]$Action) {
  Push-Location $Path
  try { & $Action } finally { Pop-Location }
}

$root = Split-Path -Parent $PSScriptRoot
$apps = Join-Path $root "apps"

Invoke-InDir (Join-Path $apps "server") { npm ci }
Invoke-InDir (Join-Path $apps "forent") { npm ci }

