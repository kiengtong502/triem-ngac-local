param(
    [switch]$NoBrowser
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$BackendDir = Join-Path $RepoRoot 'backend'
$VenvPython = Join-Path $BackendDir '.venv\Scripts\python.exe'
$EnvFile = Join-Path $RepoRoot '.env'
$LogDir = Join-Path $RepoRoot 'tmp\logs'
$RunDir = Join-Path $RepoRoot 'tmp\run'
$ApiPidFile = Join-Path $RunDir 'api.pid'
$WorkerPidFile = Join-Path $RunDir 'worker.pid'
$ApiLog = Join-Path $LogDir 'api.log'
$ApiErrLog = Join-Path $LogDir 'api.err.log'
$WorkerLog = Join-Path $LogDir 'worker.log'
$WorkerErrLog = Join-Path $LogDir 'worker.err.log'

function Read-DotEnvFile([string]$Path) {
    $map = @{}
    if (-not (Test-Path $Path)) { return $map }
    foreach ($line in Get-Content -Path $Path -Encoding UTF8) {
        $trimmed = $line.Trim()
        if (-not $trimmed -or $trimmed.StartsWith('#')) { continue }
        $idx = $trimmed.IndexOf('=')
        if ($idx -lt 1) { continue }
        $key = $trimmed.Substring(0, $idx).Trim()
        $val = $trimmed.Substring($idx + 1).Trim()
        if (($val.StartsWith('"') -and $val.EndsWith('"')) -or ($val.StartsWith("'") -and $val.EndsWith("'"))) {
            if ($val.Length -ge 2) {
                $val = $val.Substring(1, $val.Length - 2)
            }
        }
        $map[$key] = $val
    }
    return $map
}

function Get-RunningPid([string]$PidPath) {
    if (-not (Test-Path $PidPath)) { return $null }
    $raw = (Get-Content -Path $PidPath -ErrorAction SilentlyContinue | Select-Object -First 1)
    $parsed = 0
    if ($raw -and [int]::TryParse($raw.Trim(), [ref]$parsed)) {
        $proc = Get-Process -Id $parsed -ErrorAction SilentlyContinue
        if ($proc) { return $parsed }
    }
    return $null
}

function Stop-PidSafe([int]$TargetPid) {
    $children = @(Get-CimInstance Win32_Process -Filter "ParentProcessId = $TargetPid" -ErrorAction SilentlyContinue)
    foreach ($child in $children) {
        Stop-PidSafe ([int]$child.ProcessId)
    }
    Stop-Process -Id $TargetPid -Force -ErrorAction SilentlyContinue
}

function Test-LocalPortOpen([int]$CheckPort) {
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $iar = $client.BeginConnect('127.0.0.1', $CheckPort, $null, $null)
        if ($iar.AsyncWaitHandle.WaitOne(500, $false)) {
            $client.EndConnect($iar)
            return $true
        }
        return $false
    } catch {
        return $false
    } finally {
        $client.Close()
    }
}

if (-not (Test-Path $VenvPython)) {
    Write-Host "Chưa tìm thấy môi trường ảo backend\.venv. Vui lòng chạy setup.bat trước." -ForegroundColor Red
    exit 1
}

if (-not (Test-Path $EnvFile)) {
    Write-Host "Chưa tìm thấy tệp .env ở thư mục gốc. Vui lòng chạy setup.bat trước." -ForegroundColor Red
    exit 1
}

$envMap = Read-DotEnvFile $EnvFile
foreach ($k in $envMap.Keys) {
    $existing = [System.Environment]::GetEnvironmentVariable($k, 'Process')
    if ([string]::IsNullOrEmpty($existing)) {
        [System.Environment]::SetEnvironmentVariable($k, $envMap[$k], 'Process')
    }
}

$dbUrl = [System.Environment]::GetEnvironmentVariable('DATABASE_URL', 'Process')
$sessionSecret = [System.Environment]::GetEnvironmentVariable('SESSION_SECRET', 'Process')
$portText = [System.Environment]::GetEnvironmentVariable('PORT', 'Process')
if (-not $portText) { $portText = '4306' }
$port = 4306
if (-not [int]::TryParse($portText, [ref]$port) -or $port -lt 1 -or $port -gt 65535) {
    Write-Host "Giá trị PORT trong .env không hợp lệ: $portText" -ForegroundColor Red
    exit 1
}

if (-not $dbUrl) {
    Write-Host "Thiếu DATABASE_URL trong .env." -ForegroundColor Red
    exit 1
}
if (-not $sessionSecret -or $sessionSecret.Length -lt 32 -or $sessionSecret -eq 'replace-with-a-private-random-secret-at-least-32-chars') {
    Write-Host "SESSION_SECRET trong .env chưa hợp lệ (cần chuỗi ngẫu nhiên >= 32 ký tự). Hãy chạy setup.bat hoặc cập nhật .env." -ForegroundColor Red
    exit 1
}

$distSetting = [System.Environment]::GetEnvironmentVariable('FRONTEND_DIST', 'Process')
if (-not $distSetting) { $distSetting = 'frontend/dist' }
$distPath = if ([System.IO.Path]::IsPathRooted($distSetting)) { $distSetting } else { Join-Path $RepoRoot $distSetting }
if (-not (Test-Path (Join-Path $distPath 'index.html'))) {
    Write-Host "Cảnh báo: Chưa tìm thấy bản build giao diện tại '$distPath\index.html'. API vẫn sẽ chạy nhưng trang web chưa hiển thị." -ForegroundColor Yellow
}

$existingApiPid = Get-RunningPid $ApiPidFile
$existingWorkerPid = Get-RunningPid $WorkerPidFile
$appUrl = "http://127.0.0.1:$port/"
$healthUrl = "http://127.0.0.1:$port/api/v1/health"

if ($existingApiPid -and $existingWorkerPid) {
    Write-Host "Triếm Ngặc đang chạy (API PID: $existingApiPid, Worker PID: $existingWorkerPid)." -ForegroundColor Green
    Write-Host "Địa chỉ: $appUrl"
    if (-not $NoBrowser) { Start-Process $appUrl }
    exit 0
}

if (-not $existingApiPid -and (Test-LocalPortOpen $port)) {
    Write-Host "Cổng 127.0.0.1:$port đang được tiến trình khác sử dụng." -ForegroundColor Red
    Write-Host "Hãy tắt tiến trình đang chiếm cổng $port hoặc đổi giá trị PORT trong tệp .env rồi chạy lại start.bat."
    exit 1
}

# Kiểm tra kết nối cơ sở dữ liệu trước khi khởi động
Write-Host "Đang kiểm tra kết nối cơ sở dữ liệu..." -ForegroundColor Cyan
$checkScript = @"
import os, sys
from sqlalchemy import text
sys.path.insert(0, sys.argv[1])
from app.db import build_engine
engine = build_engine(os.environ['DATABASE_URL'])
try:
    with engine.connect() as conn:
        conn.execute(text('SELECT 1'))
finally:
    engine.dispose()
"@
$prevErr = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
$dbCheckOut = & $VenvPython -c $checkScript $BackendDir 2>&1
$dbCheckCode = $LASTEXITCODE
$ErrorActionPreference = $prevErr
if ($dbCheckCode -ne 0) {
    Write-Host "Không thể kết nối cơ sở dữ liệu theo DATABASE_URL trong .env." -ForegroundColor Red
    Write-Host ($dbCheckOut -join "`n") -ForegroundColor DarkYellow
    Write-Host "Hãy kiểm tra lại DATABASE_URL trong .env và chạy setup.bat nếu chưa khởi tạo cơ sở dữ liệu."
    exit 1
}

New-Item -ItemType Directory -Path $LogDir -Force | Out-Null
New-Item -ItemType Directory -Path $RunDir -Force | Out-Null

$startedApi = $null
$startedWorker = $null

if (-not $existingApiPid) {
    Write-Host "Đang khởi động máy chủ API trên http://127.0.0.1:$port ..." -ForegroundColor Cyan
    $startedApi = Start-Process -FilePath $VenvPython `
        -ArgumentList @('-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', "$port") `
        -WorkingDirectory $BackendDir `
        -WindowStyle Hidden `
        -RedirectStandardOutput $ApiLog `
        -RedirectStandardError $ApiErrLog `
        -PassThru
    Set-Content -Path $ApiPidFile -Value $startedApi.Id -Encoding ASCII
}

if (-not $existingWorkerPid) {
    Write-Host "Đang khởi động tiến trình Worker nhập tài liệu..." -ForegroundColor Cyan
    $startedWorker = Start-Process -FilePath $VenvPython `
        -ArgumentList @('-m', 'app.imports.worker') `
        -WorkingDirectory $BackendDir `
        -WindowStyle Hidden `
        -RedirectStandardOutput $WorkerLog `
        -RedirectStandardError $WorkerErrLog `
        -PassThru
    Set-Content -Path $WorkerPidFile -Value $startedWorker.Id -Encoding ASCII
}

Write-Host "Đang đợi ứng dụng sẵn sàng ($healthUrl)..." -ForegroundColor Cyan
$ready = $false
$deadline = (Get-Date).AddSeconds(30)
while ((Get-Date) -lt $deadline) {
    if ($startedApi -and $startedApi.HasExited) {
        Write-Host "Máy chủ API đã dừng sớm với mã lỗi $($startedApi.ExitCode)." -ForegroundColor Red
        break
    }
    try {
        $resp = Invoke-WebRequest -Uri $healthUrl -UseBasicParsing -TimeoutSec 2 -ErrorAction Stop
        if ($resp.StatusCode -eq 200) {
            $ready = $true
            break
        }
    } catch {
        Start-Sleep -Milliseconds 500
    }
}

if (-not $ready) {
    Write-Host "Ứng dụng không phản hồi 200 tại $healthUrl trong thời gian chờ." -ForegroundColor Red
    if ($startedApi -and -not $startedApi.HasExited) { Stop-PidSafe $startedApi.Id }
    if ($startedWorker -and -not $startedWorker.HasExited) { Stop-PidSafe $startedWorker.Id }
    if ($startedApi) { Remove-Item -Path $ApiPidFile -Force -ErrorAction SilentlyContinue }
    if ($startedWorker) { Remove-Item -Path $WorkerPidFile -Force -ErrorAction SilentlyContinue }

    foreach ($logFile in @($ApiErrLog, $ApiLog, $WorkerErrLog, $WorkerLog)) {
        if (Test-Path $logFile) {
            $tail = Get-Content -Path $logFile -Tail 25 -ErrorAction SilentlyContinue
            if ($tail) {
                Write-Host "--- Log: $logFile ---" -ForegroundColor Yellow
                $tail | ForEach-Object { Write-Host $_ }
            }
        }
    }
    exit 1
}

$apiPidFinal = if ($startedApi) { $startedApi.Id } else { $existingApiPid }
$workerPidFinal = if ($startedWorker) { $startedWorker.Id } else { $existingWorkerPid }
Write-Host "Triếm Ngặc đã sẵn sàng tại $appUrl" -ForegroundColor Green
Write-Host "  API PID    : $apiPidFinal (log: tmp\logs\api.log, tmp\logs\api.err.log)"
Write-Host "  Worker PID : $workerPidFinal (log: tmp\logs\worker.log, tmp\logs\worker.err.log)"
Write-Host "Để tắt ứng dụng, chạy stop.bat."

if (-not $NoBrowser) {
    Start-Process $appUrl
}
