<#
  Axis AI Assistant launcher "agent": one command for database + backend + frontend (Docker Compose).

  Usage (from the repository root):
    .\agent                start everything (default), wait until healthy, print URLs
    .\agent start -Open    same, then open the app in the browser
    .\agent start -Build   rebuild the images first (after code changes)
    .\agent stop           stop all containers (data is kept)
    .\agent restart        stop + start
    .\agent status         show container health
    .\agent logs [service] follow logs (db | backend | frontend; default: all)
    .\agent index          build the knowledge-base index (uses the free Gemini embedding quota)
    .\agent help

  Never deletes data: "stop" uses `docker compose down` WITHOUT -v.
#>
param(
  [Parameter(Position = 0)][ValidateSet("start", "stop", "restart", "status", "logs", "index", "help")][string]$Command = "start",
  [Parameter(Position = 1)][string]$Service = "",
  [switch]$Build,
  [switch]$Open
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

function Write-Step($msg) { Write-Host "==> $msg" -ForegroundColor Cyan }
function Write-Ok($msg) { Write-Host "  OK  $msg" -ForegroundColor Green }
function Write-Fail($msg) { Write-Host "  !!  $msg" -ForegroundColor Red }

function Test-Docker {
  docker info *> $null
  return ($LASTEXITCODE -eq 0)
}

function Start-DockerIfNeeded {
  if (Test-Docker) { return }
  $exe = Join-Path $env:LOCALAPPDATA "Programs\DockerDesktop\Docker Desktop.exe"
  if (-not (Test-Path $exe)) { $exe = "C:\Program Files\Docker\Docker\Docker Desktop.exe" }
  if (-not (Test-Path $exe)) { throw "Docker is not running and Docker Desktop was not found. Start Docker manually." }
  Write-Step "Starting Docker Desktop (this can take a minute)"
  Start-Process -FilePath $exe | Out-Null
  for ($i = 0; $i -lt 90; $i++) {
    Start-Sleep -Seconds 2
    if (Test-Docker) { Write-Ok "Docker is running"; return }
  }
  throw "Docker did not start within 3 minutes."
}

function Test-EnvFile {
  if (-not (Test-Path (Join-Path $Root ".env"))) {
    throw ".env not found. Run: Copy-Item .env.example .env   then fill it in (see README section 6)."
  }
}

function Wait-Healthy {
  Write-Step "Waiting for db, backend and frontend to become healthy"
  for ($i = 0; $i -lt 90; $i++) {
    $states = docker compose ps --format "{{.Service}}={{.Health}}" 2>$null
    $healthy = @($states | Where-Object { $_ -match "=healthy$" }).Count
    if ($healthy -ge 3) { Write-Ok "All 3 services healthy"; return $true }
    Start-Sleep -Seconds 2
  }
  Write-Fail "Not all services became healthy. Check: .\agent status   and   .\agent logs"
  docker compose ps
  return $false
}

function Show-Urls {
  Write-Host ""
  Write-Host "  Axis AI Assistant is running" -ForegroundColor Green
  Write-Host "  App        http://localhost:3000"
  Write-Host "  API docs   http://localhost:8000/docs"
  Write-Host "  Database   127.0.0.1:5432"
  Write-Host "  Login      user-a / amina123   (or user-b / bilal123)"
  Write-Host "  Stop with  .\agent stop"
  Write-Host ""
}

function Invoke-Start {
  Test-EnvFile
  Start-DockerIfNeeded
  $env:COMPOSE_BAKE = "false"   # avoids the Windows "additional privileges requested" build prompt
  if ($Build) {
    Write-Step "Building images"
    docker compose build
    if ($LASTEXITCODE -ne 0) { throw "Build failed." }
  }
  Write-Step "Starting db, backend, frontend"
  docker compose up -d
  if ($LASTEXITCODE -ne 0) { throw "docker compose up failed." }
  if (Wait-Healthy) {
    Show-Urls
    if ($Open) { Start-Process "http://localhost:3000" }
  }
}

switch ($Command) {
  "start" { Invoke-Start }
  "stop" { Write-Step "Stopping (data is kept)"; docker compose down; Write-Ok "Stopped" }
  "restart" { docker compose down; Invoke-Start }
  "status" { docker compose ps }
  "logs" { if ($Service) { docker compose logs -f --tail 100 $Service } else { docker compose logs -f --tail 100 } }
  "index" {
    Write-Step "Building the knowledge-base index"
    Push-Location (Join-Path $Root "frontend")
    try {
      if (-not (Test-Path "node_modules")) { npm ci }
      npm run kb:index
    } finally { Pop-Location }
  }
  "help" { Get-Help $PSCommandPath -Detailed | Out-Host; Get-Content $PSCommandPath -TotalCount 16 | Select-Object -Skip 1 | Out-Host }
}
