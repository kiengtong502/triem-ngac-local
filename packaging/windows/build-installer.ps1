<#
.SYNOPSIS
    Build the standalone Windows installer (dist\TriemNgac-Setup-0.1.0.exe) for Triem Ngac.
#>
[CmdletBinding()]
param(
    [string]$PythonEmbedVersion = "3.12.10"
)

$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot = (Resolve-Path (Join-Path $ScriptDir "..\..")).Path
$BackendDir = Join-Path $RepoRoot "backend"
$FrontendDir = Join-Path $RepoRoot "frontend"
$VenvPython = Join-Path $BackendDir ".venv\Scripts\python.exe"
$TmpDir = Join-Path $RepoRoot "tmp"
$CacheDir = Join-Path $TmpDir "installer-cache"
$StageDir = Join-Path $TmpDir "installer-stage"
$DistDir = Join-Path $RepoRoot "dist"
$IssFile = Join-Path $ScriptDir "triem-ngac.iss"

function Find-Iscc {
    $cmd = Get-Command ISCC.exe -ErrorAction SilentlyContinue
    if ($cmd -and (Test-Path $cmd.Source)) {
        return $cmd.Source
    }
    $candidates = @(
        (Join-Path $env:LOCALAPPDATA "Programs\Inno Setup 6\ISCC.exe"),
        "C:\Program Files (x86)\Inno Setup 6\ISCC.exe",
        "C:\Program Files\Inno Setup 6\ISCC.exe"
    )
    foreach ($candidate in $candidates) {
        if ($candidate -and (Test-Path $candidate)) {
            return $candidate
        }
    }
    throw "Khong tim thay ISCC.exe (Inno Setup 6). Hay cai Inno Setup 6 hoac them ISCC.exe vao PATH."
}

function Copy-FilteredTree {
    param(
        [Parameter(Mandatory = $true)][string]$SourceDir,
        [Parameter(Mandatory = $true)][string]$DestDir
    )
    New-Item -ItemType Directory -Path $DestDir -Force | Out-Null
    Get-ChildItem -Path $SourceDir -Force | ForEach-Object {
        $name = $_.Name
        if ($_.PSIsContainer) {
            if ($name -in @("__pycache__", "tests", ".pytest_cache")) {
                return
            }
            Copy-FilteredTree -SourceDir $_.FullName -DestDir (Join-Path $DestDir $name)
        } else {
            if ($name -like "*.pyc" -or $name -like "*.pyo") {
                return
            }
            Copy-Item -Path $_.FullName -Destination (Join-Path $DestDir $name) -Force
        }
    }
}

Write-Host "==> [1/6] Locating Inno Setup 6 (ISCC.exe)..."
$IsccPath = Find-Iscc
Write-Host "    Found ISCC: $IsccPath"

if (-not (Test-Path $VenvPython)) {
    throw "Khong tim thay backend venv Python tai: $VenvPython"
}

Write-Host "==> [2/6] Building frontend production bundle..."
Push-Location $FrontendDir
try {
    & npm run build
    if ($LASTEXITCODE -ne 0) {
        throw "Frontend build failed with exit code $LASTEXITCODE"
    }
} finally {
    Pop-Location
}

Write-Host "==> [3/6] Preparing stage directory ($StageDir)..."
New-Item -ItemType Directory -Path $CacheDir -Force | Out-Null
New-Item -ItemType Directory -Path $DistDir -Force | Out-Null
if (Test-Path $StageDir) {
    Remove-Item -Path $StageDir -Recurse -Force
}

$RuntimeDir = Join-Path $StageDir "runtime"
$SitePackagesDir = Join-Path $RuntimeDir "Lib\site-packages"
$AssetsDir = Join-Path $StageDir "assets"
$StageBackendDir = Join-Path $StageDir "backend"
$StageFrontendDist = Join-Path $StageDir "frontend\dist"

New-Item -ItemType Directory -Path $RuntimeDir -Force | Out-Null
New-Item -ItemType Directory -Path $SitePackagesDir -Force | Out-Null
New-Item -ItemType Directory -Path $AssetsDir -Force | Out-Null
New-Item -ItemType Directory -Path $StageBackendDir -Force | Out-Null

$ZipName = "python-$PythonEmbedVersion-embed-amd64.zip"
$ZipPath = Join-Path $CacheDir $ZipName
$ZipUrl = "https://www.python.org/ftp/python/$PythonEmbedVersion/$ZipName"

if (-not (Test-Path $ZipPath)) {
    Write-Host "    Downloading $ZipUrl ..."
    Invoke-WebRequest -Uri $ZipUrl -OutFile $ZipPath -UseBasicParsing
} else {
    Write-Host "    Using cached $ZipPath"
}

Expand-Archive -Path $ZipPath -DestinationPath $RuntimeDir -Force

$PthFile = Join-Path $RuntimeDir "python312._pth"
if (-not (Test-Path $PthFile)) {
    $PthMatch = Get-ChildItem -Path $RuntimeDir -Filter "python*._pth" | Select-Object -First 1
    if (-not $PthMatch) {
        throw "Khong tim thay file python*._pth trong $RuntimeDir"
    }
    $PthFile = $PthMatch.FullName
}
$ZipBaseName = [System.IO.Path]::GetFileNameWithoutExtension($PthFile) + ".zip"
$PthContent = @(
    $ZipBaseName,
    ".",
    "Lib\site-packages",
    "..\backend",
    "import site"
) -join "`r`n"
$PthContent = $PthContent + "`r`n"
# Must be UTF-8 without BOM so Python's ._pth loader resolves python312.zip cleanly
[System.IO.File]::WriteAllText($PthFile, $PthContent, [System.Text.UTF8Encoding]::new($false))
Write-Host "    Configured $PthFile"

Write-Host "==> [4/6] Installing backend dependencies into embedded runtime..."
$PyprojectPath = Join-Path $BackendDir "pyproject.toml"
$DepsRaw = & $VenvPython -c "import pathlib, tomllib; data = tomllib.loads(pathlib.Path(r'$PyprojectPath').read_text(encoding='utf-8')); print('\n'.join(data['project']['dependencies']))"
if ($LASTEXITCODE -ne 0) {
    throw "Failed to read dependencies from $PyprojectPath"
}
$Deps = @($DepsRaw | Where-Object { $_ -and $_.Trim() -ne "" })
if ($Deps.Count -eq 0) {
    throw "No dependencies found in $PyprojectPath"
}
Write-Host "    Dependencies ($($Deps.Count)): $($Deps -join ', ')"

$PipArgs = @(
    "-m", "pip", "install",
    "--target", $SitePackagesDir,
    "--upgrade",
    "--only-binary=:all:",
    "--no-compile"
) + $Deps

& $VenvPython @PipArgs
if ($LASTEXITCODE -ne 0) {
    throw "pip install into embedded runtime failed with exit code $LASTEXITCODE"
}

Write-Host "==> [5/6] Copying application files, generating icon, and running runtime smoke test..."
$IconPng = Join-Path $FrontendDir "public\icon-512.png"
$IconIco = Join-Path $AssetsDir "triem-ngac.ico"
if (-not (Test-Path $IconPng)) {
    throw "Khong tim thay icon nguon: $IconPng"
}
& $VenvPython -c "from PIL import Image; img = Image.open(r'$IconPng').convert('RGBA'); img.save(r'$IconIco', format='ICO', sizes=[(16,16),(24,24),(32,32),(48,48),(64,64),(128,128),(256,256)])"
if ($LASTEXITCODE -ne 0 -or -not (Test-Path $IconIco)) {
    throw "Failed to generate $IconIco"
}

Copy-FilteredTree -SourceDir (Join-Path $BackendDir "app") -DestDir (Join-Path $StageBackendDir "app")
Copy-FilteredTree -SourceDir (Join-Path $BackendDir "migrations") -DestDir (Join-Path $StageBackendDir "migrations")
Copy-Item -Path (Join-Path $BackendDir "alembic.ini") -Destination (Join-Path $StageBackendDir "alembic.ini") -Force
Copy-FilteredTree -SourceDir (Join-Path $FrontendDir "dist") -DestDir $StageFrontendDist
Copy-Item -Path (Join-Path $ScriptDir "launcher.py") -Destination (Join-Path $StageDir "launcher.py") -Force

$EmbeddedPython = Join-Path $RuntimeDir "python.exe"
$SmokeCode = @"
import sys
import app.main
import app.imports.worker
import alembic
import pypdfium2
import pdfplumber
import docx
from PIL import Image
print('SMOKE_OK', sys.version.split()[0], len(app.main.app.routes))
"@

$prevDb = $env:DATABASE_URL
$prevSecret = $env:SESSION_SECRET
$prevDist = $env:FRONTEND_DIST
try {
    $env:DATABASE_URL = "sqlite:///:memory:"
    $env:SESSION_SECRET = "smoke-test-only-session-secret-0123456789abcdef"
    $env:FRONTEND_DIST = $StageFrontendDist
    & $EmbeddedPython -c $SmokeCode
    if ($LASTEXITCODE -ne 0) {
        throw "Embedded runtime smoke test failed with exit code $LASTEXITCODE"
    }
} finally {
    if ($null -eq $prevDb) { Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue } else { $env:DATABASE_URL = $prevDb }
    if ($null -eq $prevSecret) { Remove-Item Env:SESSION_SECRET -ErrorAction SilentlyContinue } else { $env:SESSION_SECRET = $prevSecret }
    if ($null -eq $prevDist) { Remove-Item Env:FRONTEND_DIST -ErrorAction SilentlyContinue } else { $env:FRONTEND_DIST = $prevDist }
}

Write-Host "==> [6/6] Compiling Windows installer with Inno Setup..."
& $IsccPath $IssFile
if ($LASTEXITCODE -ne 0) {
    throw "ISCC.exe failed with exit code $LASTEXITCODE"
}

$InstallerPath = Join-Path $DistDir "TriemNgac-Setup-0.1.0.exe"
if (-not (Test-Path $InstallerPath)) {
    throw "Expected installer not found at $InstallerPath"
}
$Info = Get-Item $InstallerPath
$SizeMB = [Math]::Round($Info.Length / 1MB, 2)
Write-Host ""
Write-Host "BUILD SUCCESSFUL!"
Write-Host "  Installer : $($Info.FullName)"
Write-Host "  Size      : $SizeMB MB ($($Info.Length) bytes)"
