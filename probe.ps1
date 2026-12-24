# Read-only environment probe for the Antigravity WSL multi-instance manager.
# Does not modify any file or process. Outputs a JSON snapshot to stdout.
param(
    [string]$ProfilesRoot = 'D:\AGY-Profiles',
    [string]$OutFile = ''
)

$ErrorActionPreference = 'SilentlyContinue'

$defaultExe = Join-Path $env:LOCALAPPDATA 'Programs\antigravity\Antigravity.exe'
$defaultUserData = Join-Path $env:APPDATA 'Antigravity'
$defaultHome = $env:USERPROFILE
$geminiConfig = Join-Path $defaultHome '.gemini\config'

function Get-DistroFromState([string]$ud) {
    $statePath = Join-Path $ud 'wsl_state.json'
    if (Test-Path $statePath) {
        try {
            $state = Get-Content $statePath -Raw -Encoding UTF8 | ConvertFrom-Json
            return [string]$state.distro
        } catch {}
    }
    return ''
}

function Get-CdpPort([string]$ud) {
    $portPath = Join-Path $ud 'DevToolsActivePort'
    if (Test-Path $portPath) {
        try {
            $line = Get-Content $portPath -TotalCount 1
            if ($line) { return $line.Trim() }
        } catch {}
    }
    return ''
}

function Get-PluginsSnapshot([string]$homeDir) {
    $list = @()
    $cfgDir = Join-Path $homeDir '.gemini\config'
    $pluginsDir = Join-Path $cfgDir 'plugins'
    $cfg = $null
    $cfgPath = Join-Path $cfgDir 'config.json'
    if (Test-Path $cfgPath) {
        try { $cfg = Get-Content $cfgPath -Raw -Encoding UTF8 | ConvertFrom-Json } catch {}
    }
    if (Test-Path $pluginsDir) {
        foreach ($dir in Get-ChildItem $pluginsDir -Directory) {
            $version = ''
            $pj = Join-Path $dir.FullName 'plugin.json'
            if (Test-Path $pj) {
                try { $version = [string](Get-Content $pj -Raw -Encoding UTF8 | ConvertFrom-Json).version } catch {}
            }
            $enabled = $true
            if ($cfg -and $cfg.plugins -and $cfg.plugins.PSObject.Properties[$dir.Name]) {
                $entry = $cfg.plugins.($dir.Name)
                if ($entry -and $entry.PSObject.Properties['enabled']) {
                    $enabled = [bool]$entry.enabled
                }
            }
            $list += [ordered]@{
                name    = $dir.Name
                version = $version
                enabled = $enabled
            }
        }
    }
    return $list
}

function Get-PowertoolsRuntimeInfo([string]$homeDir) {
    $rtDir = Join-Path $homeDir '.gemini\antigravity\plugin_data\agy-powertools\runtime'
    $exists = Test-Path $rtDir
    $files = @()
    if ($exists) {
        foreach ($f in Get-ChildItem $rtDir -File | Select-Object -First 20) {
            $files += [ordered]@{
                name      = $f.Name
                size      = $f.Length
                updatedAt = $f.LastWriteTime.ToString('o')
            }
        }
    }
    return [ordered]@{
        path   = $rtDir
        exists = $exists
        files  = $files
    }
}

# 1. WSL distros (filter out docker-desktop and avoid parsing error messages)
$wslDistros = @()
$wslError = ''
try {
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = 'wsl.exe'
    $psi.Arguments = '-l -q'
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.CreateNoWindow = $true
    $psi.StandardOutputEncoding = [System.Text.Encoding]::Unicode
    $psi.StandardErrorEncoding = [System.Text.Encoding]::Unicode

    $wslProc = [System.Diagnostics.Process]::Start($psi)
    if ($wslProc) {
        $stdout = $wslProc.StandardOutput.ReadToEnd()
        $stderr = $wslProc.StandardError.ReadToEnd()
        $exited = $wslProc.WaitForExit(5000)
        if (-not $exited) {
            try { $wslProc.Kill() } catch {}
            $wslError = 'wsl.exe timed out after 5000ms'
        } elseif ($wslProc.ExitCode -ne 0) {
            $errText = (($stderr + "`n" + $stdout) -replace "`0", '').Trim()
            $wslError = if ($errText) { $errText } else { "wsl.exe exited with code $($wslProc.ExitCode)" }
        } else {
            $lines = $stdout -split "[\r\n]+"
            foreach ($line in $lines) {
                $name = ($line -replace "`0", '').Trim()
                if (-not $name) { continue }
                if ($name -eq 'docker-desktop') { continue }
                if ($name -match 'Wsl/' -or $name -match ':') { continue }
                if ($wslDistros -notcontains $name) {
                    $wslDistros += $name
                }
            }
        }
        $wslProc.Dispose()
    } else {
        $wslError = 'Failed to start wsl.exe'
    }
} catch {
    $wslError = $_.Exception.Message
}

# 2. Running Antigravity main processes
$instances = @()
$mainProcs = Get-CimInstance Win32_Process -Filter "Name='Antigravity.exe'" |
    Where-Object { $_.CommandLine -and $_.CommandLine -notmatch '--type=' }
foreach ($proc in $mainProcs) {
    $cmd = [string]$proc.CommandLine
    $ud = $defaultUserData
    if ($cmd -match '--user-data-dir="([^"]+)"') {
        $ud = $Matches[1]
    } elseif ($cmd -match '--user-data-dir=(\S+)') {
        $ud = $Matches[1]
    }
    $distro = ''
    $hasDistroFlag = $false
    if ($cmd -match '--wsl-distro="([^"]*)"') {
        $distro = $Matches[1]
        $hasDistroFlag = $true
    } elseif ($cmd -match '--wsl-distro=([^\s"]*)') {
        $distro = $Matches[1]
        $hasDistroFlag = $true
    }
    $stateDistro = Get-DistroFromState $ud
    if (-not $hasDistroFlag -and -not $distro) { $distro = $stateDistro }
    $cdpPort = Get-CdpPort $ud
    $startTime = ''
    try {
        if ($proc.CreationDate) { $startTime = ([datetime]$proc.CreationDate).ToString('o') }
    } catch {}
    $instances += [ordered]@{
        pid           = $proc.ProcessId
        startTime     = $startTime
        userDataDir   = $ud
        distro        = $distro
        stateDistro   = $stateDistro
        hasDistroFlag = $hasDistroFlag
        cdpPort       = $cdpPort
        lockExists    = (Test-Path (Join-Path $ud 'lockfile'))
        cmdLine       = $cmd
    }
}

# 3. Running Powertools Sidecar processes (node main.mjs)
$sidecars = @()
$nodeProcs = Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
    Where-Object { $_.CommandLine -and ($_.CommandLine -match 'agy-powertools' -or $_.CommandLine -match 'sidecars[\\/]inspector') }
foreach ($np in $nodeProcs) {
    $startTime = ''
    try {
        if ($np.CreationDate) { $startTime = ([datetime]$np.CreationDate).ToString('o') }
    } catch {}
    $sidecars += [ordered]@{
        pid       = $np.ProcessId
        parentPid = $np.ParentProcessId
        startTime = $startTime
        cmdLine   = [string]$np.CommandLine
    }
}

# 4. Known isolated profile homes under ProfilesRoot
$profileHomes = @()
if (Test-Path $ProfilesRoot) {
    foreach ($pDir in Get-ChildItem $ProfilesRoot -Directory) {
        $homeCandidate = Join-Path $pDir.FullName 'Home'
        $hasGemini = Test-Path (Join-Path $homeCandidate '.gemini')
        $profileHomes += [ordered]@{
            name              = $pDir.Name
            userDataDir       = $pDir.FullName
            homeDir           = $homeCandidate
            hasIsolatedHome   = (Test-Path $homeCandidate)
            hasIsolatedGemini = $hasGemini
            stateDistro       = Get-DistroFromState $pDir.FullName
            cdpPort           = Get-CdpPort $pDir.FullName
            powertoolsRuntime = if ($hasGemini) { Get-PowertoolsRuntimeInfo $homeCandidate } else { $null }
            plugins           = if ($hasGemini) { Get-PluginsSnapshot $homeCandidate } else { @() }
        }
    }
}

$result = [ordered]@{
    timestamp         = (Get-Date).ToString('o')
    exe               = $defaultExe
    exeExists         = (Test-Path $defaultExe)
    defaultData       = $defaultUserData
    defaultHome       = $defaultHome
    wslDistros        = $wslDistros
    wslError          = $wslError
    instances         = $instances
    sidecars          = $sidecars
    defaultRuntime    = Get-PowertoolsRuntimeInfo $defaultHome
    plugins           = Get-PluginsSnapshot $defaultHome
    profileHomes      = $profileHomes
}

$json = $result | ConvertTo-Json -Depth 8
if ($OutFile) {
    $parent = Split-Path -Parent $OutFile
    if ($parent -and -not (Test-Path $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($OutFile, $json, $utf8NoBom)
}
Write-Output $json
