param(
    [ValidateSet('home-only', 'both', 'probe-only')]
    [string]$Mode = 'home-only',
    [string]$Distro = '',
    [int]$WaitSeconds = 18
)

$ErrorActionPreference = 'Stop'

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$rootDir = Split-Path -Parent $scriptDir
$probePath = Join-Path $rootDir 'probe.ps1'
$exe = 'C:\Users\32188\AppData\Local\Programs\antigravity\Antigravity.exe'
$testRoot = 'D:\AGY-Profiles\_P0-Test'
$testHome = Join-Path $testRoot 'Home'
$resultPath = Join-Path $scriptDir ("p0-result-{0}.json" -f $Mode)

if (-not (Test-Path $probePath)) {
    throw "probe.ps1 not found: $probePath"
}

Write-Host "[P0] Running baseline probe..." -ForegroundColor Cyan
$baselineRaw = & $probePath -OutFile (Join-Path $scriptDir '00-baseline.json')
$baseline = $baselineRaw | ConvertFrom-Json

if ($Mode -eq 'probe-only') {
    Write-Host "[P0] Probe-only completed. Saved to p0\00-baseline.json" -ForegroundColor Green
    exit 0
}

if (-not (Test-Path $exe)) {
    throw "Antigravity.exe not found: $exe"
}

New-Item -ItemType Directory -Path $testRoot -Force | Out-Null
New-Item -ItemType Directory -Path $testHome -Force | Out-Null

$envBackup = @{
    ANTIGRAVITY_USER_DATA_DIR = $env:ANTIGRAVITY_USER_DATA_DIR
    HOME                      = $env:HOME
    USERPROFILE               = $env:USERPROFILE
}

try {
    $env:ANTIGRAVITY_USER_DATA_DIR = $testRoot
    $env:HOME = $testHome
    if ($Mode -eq 'both') {
        $env:USERPROFILE = $testHome
        Write-Host "[P0] Mode = both (HOME + USERPROFILE isolated)" -ForegroundColor Yellow
    } else {
        Write-Host "[P0] Mode = home-only (HOME isolated, USERPROFILE untouched)" -ForegroundColor Yellow
    }

    $argList = @('--remote-debugging-port=0', ('--user-data-dir="{0}"' -f $testRoot))
    if ($Distro) {
        $argList += ('--wsl-distro={0}' -f $Distro)
    }

    Write-Host ("[P0] Launching: {0} {1}" -f $exe, ($argList -join ' ')) -ForegroundColor Cyan
    $proc = Start-Process -FilePath $exe -ArgumentList $argList -PassThru

    Write-Host ("[P0] Started PID {0}. Waiting {1}s for startup & sidecars..." -f $proc.Id, $WaitSeconds) -ForegroundColor Cyan
    Start-Sleep -Seconds $WaitSeconds

    $afterRaw = & $probePath
    $after = $afterRaw | ConvertFrom-Json

    $isolatedGeminiPath = Join-Path $testHome '.gemini'
    $defaultGeminiPath = Join-Path $envBackup.USERPROFILE '.gemini'

    $summary = [ordered]@{
        timestamp          = (Get-Date).ToString('o')
        mode               = $Mode
        distroRequested    = $Distro
        launchedPid        = $proc.Id
        testUserDataDir    = $testRoot
        testHomeDir        = $testHome
        isolatedGeminiMade = (Test-Path $isolatedGeminiPath)
        isolatedConfigMade = (Test-Path (Join-Path $isolatedGeminiPath 'config\config.json'))
        testCdpPortFile    = (Test-Path (Join-Path $testRoot 'DevToolsActivePort'))
        testCdpPort        = if (Test-Path (Join-Path $testRoot 'DevToolsActivePort')) { (Get-Content (Join-Path $testRoot 'DevToolsActivePort') -TotalCount 1).Trim() } else { '' }
        sidecarCountBefore = $baseline.sidecars.Count
        sidecarCountAfter  = $after.sidecars.Count
        instanceCountAfter = $after.instances.Count
        notes              = 'Check manually: (1) Did login prompt appear? (2) Does Powertools appear in the test window? (3) Did existing main window stay logged in?'
        afterProbe         = $after
    }

    $summary | ConvertTo-Json -Depth 10 | Set-Content -Path $resultPath -Encoding UTF8

    Write-Host ""
    Write-Host "=== P0 Result ($Mode) ===" -ForegroundColor Green
    Write-Host ("Isolated .gemini created : {0}" -f $summary.isolatedGeminiMade)
    Write-Host ("Isolated config.json     : {0}" -f $summary.isolatedConfigMade)
    Write-Host ("Test CDP port            : {0}" -f $summary.testCdpPort)
    Write-Host ("Sidecars (before->after) : {0} -> {1}" -f $summary.sidecarCountBefore, $summary.sidecarCountAfter)
    Write-Host ("Saved report to          : {0}" -f $resultPath)
    Write-Host ""
    Write-Host "Please verify visually in the new Antigravity window:" -ForegroundColor Cyan
    Write-Host "  1) Does it ask to log in? Does the existing window stay logged in?"
    Write-Host "  2) Does Powertools appear in the new window without breaking the main window?"
    Write-Host "  3) Run p0\cleanup-p0.cmd when finished testing."
}
finally {
    $env:ANTIGRAVITY_USER_DATA_DIR = $envBackup.ANTIGRAVITY_USER_DATA_DIR
    $env:HOME = $envBackup.HOME
    $env:USERPROFILE = $envBackup.USERPROFILE
}
