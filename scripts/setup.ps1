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
            $verArgs = @($c.Args) + @('-c', 'import sys; print(sys.version_info.major, sys.version_info.minor, sys.version_info.micro, sep=chr(46))')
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

# 2. Tạo backend\.venv và cài backend
Write-Step "2/5 Tạo môi trường ảo Python và cài đặt backend"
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

# 3. Tạo .env nếu chưa có, tự sinh SESSION_SECRET và tạo thư mục data/
Write-Step "3/5 Kiểm tra tệp cấu hình .env và thư mục dữ liệu"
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

$envMap = Read-DotEnvFile $EnvFile
$dataDirSetting = $envMap['DATA_DIR']
if (-not $dataDirSetting) { $dataDirSetting = 'data' }
$dataDirPath = if ([System.IO.Path]::IsPathRooted($dataDirSetting)) { $dataDirSetting } else { Join-Path $RepoRoot $dataDirSetting }
if (-not (Test-Path $dataDirPath)) {
    New-Item -ItemType Directory -Path $dataDirPath -Force | Out-Null
    Write-Host "Đã tạo thư mục dữ liệu: $dataDirPath"
} else {
    Write-Host "Thư mục dữ liệu đã sẵn sàng: $dataDirPath"
}

# 4. Build frontend\dist nếu chưa có
Write-Step "4/5 Kiểm tra bản build giao diện (frontend/dist)"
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

# 5. Chạy migration Alembic trên cơ sở dữ liệu cấu hình trong .env
if (-not $SkipMigrate) {
    Write-Step "5/5 Áp dụng migration cơ sở dữ liệu (alembic upgrade head)"
    $dbUrl = $envMap['DATABASE_URL']
    if (-not $dbUrl) {
        $dbUrl = 'sqlite:///data/triem_ngac.db'
        Write-Host "Không thấy DATABASE_URL trong .env — dùng mặc định $dbUrl."
    }
    Write-Host "Đang kiểm tra kết nối cơ sở dữ liệu ($dbUrl) ..."
    $checkScript = @"
import sys
from sqlalchemy import text
sys.path.insert(0, sys.argv[2])
from app.db import build_engine
engine = build_engine(sys.argv[1])
try:
    with engine.connect() as conn:
        conn.execute(text('SELECT 1'))
finally:
    engine.dispose()
"@
    $prevErr = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    $checkOut = & $VenvPython -c $checkScript $dbUrl $BackendDir 2>&1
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
        Write-Host "Migration hoàn tất." -ForegroundColor Green
    } else {
        Write-Host "Không thể mở hoặc kết nối tới cơ sở dữ liệu theo DATABASE_URL trong .env." -ForegroundColor Red
        Write-Host ($checkOut -join "`n") -ForegroundColor DarkYellow
        Write-Host "Hãy kiểm tra đường dẫn DATABASE_URL trong .env và quyền ghi thư mục dữ liệu."
        exit 1
    }
}

Write-Host ""
Write-Host "Cài đặt hoàn tất! Chạy start.bat để mở Triếm Ngặc." -ForegroundColor Green
