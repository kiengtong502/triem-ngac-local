$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$RunDir = Join-Path $RepoRoot 'tmp\run'

function Stop-ProcessTree([int]$TargetPid) {
    $children = @(Get-CimInstance Win32_Process -Filter "ParentProcessId = $TargetPid" -ErrorAction SilentlyContinue)
    foreach ($child in $children) {
        Stop-ProcessTree ([int]$child.ProcessId)
    }
    $proc = Get-Process -Id $TargetPid -ErrorAction SilentlyContinue
    if ($proc) {
        Stop-Process -Id $TargetPid -Force -ErrorAction SilentlyContinue
    }
}

$targets = @(
    @{ Name = 'API'; File = (Join-Path $RunDir 'api.pid') },
    @{ Name = 'Worker'; File = (Join-Path $RunDir 'worker.pid') }
)

$stoppedAny = $false
foreach ($item in $targets) {
    if (-not (Test-Path $item.File)) {
        Write-Host "$($item.Name): không có tệp PID."
        continue
    }
    $raw = (Get-Content -Path $item.File -ErrorAction SilentlyContinue | Select-Object -First 1)
    $parsed = 0
    if ($raw -and [int]::TryParse($raw.Trim(), [ref]$parsed)) {
        $proc = Get-Process -Id $parsed -ErrorAction SilentlyContinue
        if ($proc) {
            Stop-ProcessTree $parsed
            Write-Host "Đã dừng $($item.Name) (PID: $parsed)." -ForegroundColor Green
            $stoppedAny = $true
        } else {
            Write-Host "$($item.Name) (PID: $parsed) đã dừng từ trước."
        }
    }
    Remove-Item -Path $item.File -Force -ErrorAction SilentlyContinue
}

if (-not $stoppedAny) {
    Write-Host "Không có tiến trình Triếm Ngặc nào đang chạy."
} else {
    Write-Host "Đã tắt sạch Triếm Ngặc." -ForegroundColor Green
}
