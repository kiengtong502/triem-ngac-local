param(
    [switch]$SkipMigrate,
    [switch]$SkipFrontend
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$BackendDir = Join-Path $RepoRoot 'backend'
$FrontendDir = Join-Path $RepoRoot 'frontend'
$VenvDir = Join-Path $BackendDir '.venv'
$VenvPython = Join-Path $VenvDir 'Scripts\python.exe'
$VenvAlembic = Join-Path $VenvDir 'Scripts\alembic.exe'
$EnvFile = Join-Path $RepoRoot '.env'
$EnvExample = Join-Path $RepoRoot '.env.example'

function Write-Step($Message) {
    Write-Host ""
    Write-Host "==> $Message" -ForegroundColor Cyan
}

function Find-Python312 {
    $candidates = @(
        @{ Exe = 'python'; Args = @() },
        @{ Exe = 'py'; Args = @('-3.12') },
        @{ Exe = 'py'; Args = @('-3') }
    )
    foreach ($c in $candidates) {
        $cmd = Get-Command $c.Exe -ErrorAction SilentlyContinue
        if (-not $cmd) { continue }
        try {
            $verArgs = @($c.Args) + @('-c', 'import sys; print(f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}")')
            $verText = (& $cmd.Source @verArgs 2>$null | Select-Object -First 1)
            if ($verText -match '^(\d+)\.(\d+)\.(\d+)$') {
                $major = [int]$Matches[1]
                $minor = [int]$Matches[2]
                if ($major -gt 3 -or ($major -eq 3 -and $minor -ge 12)) {
                    return @{ Exe = $cmd.Source; Args = $c.Args; Version = $verText.Trim() }
                }
            }
        } catch {
            continue
        }
    }
    return $null
}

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

function Test-TcpPort([string]$HostName, [int]$Port, [int]$TimeoutMs = 1500) {
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $iar = $client.BeginConnect($HostName, $Port, $null, $null)
        if ($iar.AsyncWaitHandle.WaitOne($TimeoutMs, $false)) {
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

Write-Host "Triếm Ngặc — Cài đặt môi trường chạy cục bộ trên Windows" -ForegroundColor Green

# 1. Kiểm tra Python 3.12+
Write-Step "1/5 Kiểm tra Python 3.12+"
$pyInfo = Find-Python312
if (-not $pyInfo) {
    Write-Host "Không tìm thấy Python 3.12 trở lên." -ForegroundColor Red
    Write-Host "Vui lòng cài Python 3.12+ rồi chạy lại setup.bat:"
    Write-Host "  winget install Python.Python.3.12"
    Write-Host "  hoặc tải tại https://www.python.org/downloads/windows/ (nhớ tích 'Add python.exe to PATH')."
    exit 1
}
Write-Host "Đã tìm thấy Python $($pyInfo.Version) ($($pyInfo.Exe))."

# 2. Kiểm tra PostgreSQL
Write-Step "2/5 Kiểm tra PostgreSQL"
$psqlCmd = Get-Command psql -ErrorAction SilentlyContinue
$psqlPath = $null
if ($psqlCmd) {
    $psqlPath = $psqlCmd.Source
} else {
    $found = Get-ChildItem -Path 'C:\Program Files\PostgreSQL\*\bin\psql.exe' -ErrorAction SilentlyContinue |
        Sort-Object FullName -Descending |
        Select-Object -First 1
    if ($found) { $psqlPath = $found.FullName }
}
$pgServices = @(Get-Service -Name 'postgresql*' -ErrorAction SilentlyContinue)
$pgPortOpen = Test-TcpPort '127.0.0.1' 5432

if ($psqlPath) {
    Write-Host "Đã tìm thấy psql: $psqlPath"
}
if ($pgServices.Count -gt 0) {
    foreach ($svc in $pgServices) {
        Write-Host "Dịch vụ PostgreSQL: $($svc.Name) — Trạng thái: $($svc.Status)"
    }
}
if ($pgPortOpen) {
    Write-Host "Cổng PostgreSQL 127.0.0.1:5432 đang lắng nghe."
}
if (-not $psqlPath -and $pgServices.Count -eq 0 -and -not $pgPortOpen) {
    Write-Host "Cảnh báo: Chưa phát hiện PostgreSQL trên máy." -ForegroundColor Yellow
    Write-Host "Bạn có thể cài PostgreSQL 16 bằng lệnh:"
    Write-Host "  winget install PostgreSQL.PostgreSQL.16"
    Write-Host "Hoặc tải bộ cài chính thức tại: https://www.postgresql.org/download/windows/"
    Write-Host "Sau khi cài xong, tạo cơ sở dữ liệu (ví dụ triem_ngac_app), cập nhật DATABASE_URL trong .env rồi chạy lại setup.bat."
}

# 3. Tạo backend\.venv và cài backend
Write-Step "3/5 Tạo môi trường ảo Python và cài đặt backend"
if (-not (Test-Path $VenvPython)) {
    Write-Host "Đang tạo $VenvDir ..."
    $venvArgs = @($pyInfo.Args) + @('-m', 'venv', $VenvDir)
    & $pyInfo.Exe @venvArgs
    if ($LASTEXITCODE -ne 0) {
        Write-Host "Không thể tạo môi trường ảo Python." -ForegroundColor Red
        exit 1
    }
}
Push-Location $BackendDir
try {
    & $VenvPython -m pip install --upgrade pip
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    & $VenvPython -m pip install -e .
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally {
    Pop-Location
}

# 4. Tạo .env nếu chưa có và tự sinh SESSION_SECRET
Write-Step "4/5 Kiểm tra tệp cấu hình .env"
if (-not (Test-Path $EnvFile)) {
    if (-not (Test-Path $EnvExample)) {
        Write-Host "Không tìm thấy tệp mẫu .env.example." -ForegroundColor Red
        exit 1
    }
    $secret = (& $VenvPython -c "import secrets; print(secrets.token_urlsafe(32))").Trim()
    if (-not $secret -or $secret.Length -lt 32) {
        Write-Host "Không thể tạo SESSION_SECRET ngẫu nhiên." -ForegroundColor Red
        exit 1
    }
    $content = Get-Content -Path $EnvExample -Raw -Encoding UTF8
    $content = $content.Replace('replace-with-a-private-random-secret-at-least-32-chars', $secret)
    [System.IO.File]::WriteAllText($EnvFile, $content, [System.Text.UTF8Encoding]::new($false))
    Write-Host "Đã tạo .env từ .env.example và tự sinh SESSION_SECRET ngẫu nhiên."
} else {
    Write-Host "Đã có tệp .env (giữ nguyên cấu hình hiện tại)."
}

# 5. Build frontend\dist nếu chưa có
Write-Step "5/5 Kiểm tra bản build giao diện (frontend/dist)"
$distIndex = Join-Path $FrontendDir 'dist\index.html'
if (-not $SkipFrontend) {
    if (-not (Test-Path $distIndex)) {
        $npmCmd = Get-Command npm.cmd -ErrorAction SilentlyContinue
        if (-not $npmCmd) { $npmCmd = Get-Command npm -ErrorAction SilentlyContinue }
        if ($npmCmd) {
            Write-Host "Chưa có frontend/dist/index.html — đang cài gói và build giao diện..."
            Push-Location $FrontendDir
            try {
                & $npmCmd.Source install
                if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
                & $npmCmd.Source run build
                if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
            } finally {
                Pop-Location
            }
        } else {
            Write-Host "Cảnh báo: Chưa có frontend/dist/index.html và không tìm thấy Node.js/npm." -ForegroundColor Yellow
            Write-Host "Vui lòng cài Node.js 20+ (winget install OpenJS.NodeJS.LTS) rồi chạy:"
            Write-Host "  cd frontend"
            Write-Host "  npm install"
            Write-Host "  npm run build"
        }
    } else {
        Write-Host "Đã có sẵn frontend/dist/index.html."
    }
}

# Chạy migration Alembic trên DB cấu hình trong .env
if (-not $SkipMigrate) {
    Write-Step "Áp dụng migration cơ sở dữ liệu (alembic upgrade head)"
    $envMap = Read-DotEnvFile $EnvFile
    $dbUrl = $envMap['DATABASE_URL']
    if (-not $dbUrl) {
        Write-Host "Chưa cấu hình DATABASE_URL trong .env — bỏ qua bước migration." -ForegroundColor Yellow
    } else {
        $dbName = (& $VenvPython -c "import sys; from sqlalchemy.engine import make_url; print(make_url(sys.argv[1]).database or '')" $dbUrl 2>$null)
        if ($dbName) { $dbName = $dbName.Trim() }
        Write-Host "Đang kiểm tra kết nối tới cơ sở dữ liệu '$dbName' ..."
        $checkScript = @"
import sys
from sqlalchemy import create_engine, text
engine = create_engine(sys.argv[1], connect_args={'connect_timeout': 3})
try:
    with engine.connect() as conn:
        conn.execute(text('SELECT 1'))
finally:
    engine.dispose()
"@
        $prevErr = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        $checkOut = & $VenvPython -c $checkScript $dbUrl 2>&1
        $checkCode = $LASTEXITCODE
        $ErrorActionPreference = $prevErr

        if ($checkCode -eq 0) {
            Push-Location $BackendDir
            try {
                & $VenvAlembic upgrade head
                if ($LASTEXITCODE -ne 0) {
                    Write-Host "Chạy alembic upgrade head thất bại." -ForegroundColor Red
                    exit $LASTEXITCODE
                }
            } finally {
                Pop-Location
            }
            Write-Host "Migration hoàn tất trên '$dbName'." -ForegroundColor Green
        } else {
            Write-Host "Chưa thể kết nối tới cơ sở dữ liệu '$dbName'." -ForegroundColor Yellow
            Write-Host ($checkOut -join "`n") -ForegroundColor DarkYellow
            Write-Host ""
            Write-Host "Hướng dẫn hoàn tất bước cơ sở dữ liệu:"
            Write-Host "  1. Bảo đảm PostgreSQL đang chạy và đã tạo cơ sở dữ liệu '$dbName':"
            Write-Host "     psql -U postgres -c `"CREATE DATABASE $dbName;`""
            Write-Host "  2. Kiểm tra tên đăng nhập/mật khẩu trong tệp .env (DATABASE_URL)."
            Write-Host "  3. Chạy lại setup.bat hoặc chạy thủ công:"
            Write-Host "     cd backend"
            Write-Host "     .venv\Scripts\alembic.exe upgrade head"
        }
    }
}

Write-Host ""
Write-Host "Cài đặt hoàn tất! Chạy start.bat để mở Triếm Ngặc." -ForegroundColor Green
