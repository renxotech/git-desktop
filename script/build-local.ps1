param(
    [switch]$Tests,
    [switch]$NonInteractive,
    [switch]$NoLaunch,
    [switch]$LaunchOnly,
    [switch]$AllowDirty,
    [switch]$AnalyzeBundle,
    [switch]$InstallDependencies,
    [switch]$SkipDependencyCheck,
    [string]$OutputDirectory
)

$ErrorActionPreference = 'Stop'
$taskRoot = Split-Path -Parent $PSScriptRoot
$taskOldLocation = Get-Location
$taskBuildLock = $null
$taskEnvNames = @('NODE_ENV', 'DESKTOP_BUILD_VERSION', 'DESKTOP_PACKAGE_VERSION', 'DESKTOP_FILE_VERSION', 'DESKTOP_DIST_ROOT', 'DESKTOP_BUNDLE_ANALYZE')
$taskOldEnv = @{}
foreach ($taskName in $taskEnvNames) {
    $taskOldEnv[$taskName] = [Environment]::GetEnvironmentVariable($taskName, 'Process')
}

function Invoke-Npm {
    param([string[]]$Arguments)
    & npm.cmd @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "Build command failed (exit $LASTEXITCODE): npm $($Arguments -join ' ')"
    }
}

function Invoke-DesktopBuildStage {
    param([string]$Name, [scriptblock]$Action)
    $taskStageTimer = [Diagnostics.Stopwatch]::StartNew()
    $taskStageCompleted = $false
    try {
        & $Action
        $taskStageCompleted = $true
    } finally {
        $taskStageTimer.Stop()
        $taskStageStatus = if ($taskStageCompleted) { 'completed' } else { 'failed' }
        Write-Host ('Build timing: {0} {1} in {2:F2}s' -f $Name, $taskStageStatus, $taskStageTimer.Elapsed.TotalSeconds)
    }
}

try {
    if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) {
        throw 'This build requires PowerShell on Windows and Windows Node. From WSL, use bash script/build-local.sh.'
    }
    # Resolve the utility module from the selected runtime, not an inherited module path.
    Import-Module (Join-Path $PSHOME 'Modules\Microsoft.PowerShell.Utility\Microsoft.PowerShell.Utility.psd1') -ErrorAction Stop
    if ($InstallDependencies -and $SkipDependencyCheck) {
        throw 'Choose either -InstallDependencies or -SkipDependencyCheck, not both.'
    }
    if ($LaunchOnly -and ($InstallDependencies -or $SkipDependencyCheck)) {
        throw 'Dependency options apply to builds, not -LaunchOnly.'
    }
    Set-Location -LiteralPath $taskRoot
    $taskCommon = (& git rev-parse --git-common-dir)
    if ($LASTEXITCODE -ne 0) { throw 'Cannot inspect repository ownership.' }
    $taskCommonRoot = if ([IO.Path]::IsPathRooted($taskCommon)) { [IO.Path]::GetFullPath($taskCommon) } else { [IO.Path]::GetFullPath((Join-Path $taskRoot $taskCommon)) }
    $taskSyncState = Join-Path $taskCommonRoot 'codex-upstream-sync'
    if (Test-Path (Join-Path $taskSyncState 'lock')) {
        $taskActiveFile = Join-Path $taskSyncState 'active.json'
        if (!(Test-Path $taskActiveFile)) { throw 'An upstream sync owns this repository.' }
        $taskActive = Get-Content -LiteralPath $taskActiveFile -Raw | ConvertFrom-Json
        if ([IO.Path]::GetFullPath($taskActive.candidate) -ne $taskRoot) { throw 'An upstream sync owns this repository.' }
    }
    if (!$LaunchOnly) {
        # Hold ownership through packaging and tests so another local build
        # cannot replace node_modules while this build is using it.
        $taskLockPath = Join-Path $taskRoot '.desktop-local-build.lock'
        if ((Test-Path -LiteralPath $taskLockPath) -and ((Get-Item -LiteralPath $taskLockPath -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw 'Local build lock must not be a linked file.'
        }
        try {
            $taskBuildLock = [IO.File]::Open($taskLockPath, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
        } catch {
            throw "Cannot acquire the local build lock. Another build may be active: $($_.Exception.Message)"
        }
    }
    . (Join-Path $PSScriptRoot 'build-output.ps1')
    if ($OutputDirectory) {
        if ($OutputDirectory.Contains("'")) {
            throw 'OutputDirectory contains a literal single quote. In Command Prompt, use double quotes: -OutputDirectory "dist/my-preview".'
        }
        $taskOutputRoot = [IO.Path]::GetFullPath((Join-Path $taskRoot $OutputDirectory))
        if (!$taskOutputRoot.StartsWith($taskRoot + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { throw 'Output must stay inside this checkout.' }
        if ($taskOutputRoot -eq (Join-Path $taskRoot 'dist')) { throw 'Choose a separate output subdirectory.' }
        $env:DESKTOP_DIST_ROOT = $taskOutputRoot
    }
    . (Join-Path $PSScriptRoot 'build-version.ps1')
    if (!$LaunchOnly) {
        $taskVersion = New-DesktopBuildVersion -AllowDirty:$AllowDirty
        $env:DESKTOP_BUILD_VERSION = $taskVersion.Label
        $env:DESKTOP_PACKAGE_VERSION = $taskVersion.PackageVersion
        $env:DESKTOP_FILE_VERSION = $taskVersion.FileVersion
        Write-Host "Building Git Desktop $($taskVersion.Label)"
    }
    if (!$OutputDirectory) {
        if ($LaunchOnly) {
            $taskExecutable = Get-DesktopLatestExecutable -Root $taskRoot
            $taskOutputRoot = Split-Path -Parent (Split-Path -Parent $taskExecutable)
        } else {
            $taskOutputRoot = Join-Path (Join-Path $taskRoot 'dist') $taskVersion.Label
        }
    }
    Assert-DesktopOutputPath -Root $taskRoot -Path $taskOutputRoot
    $taskOwnedOutput = $null
    if (!$OutputDirectory -and !$LaunchOnly -and (Test-Path -LiteralPath $taskOutputRoot)) {
        $taskOwnedOutput = Get-DesktopOwnedOutputs -Root $taskRoot | Where-Object { $_.Path -eq $taskOutputRoot }
        if (!$taskOwnedOutput) { throw "The default output already exists without a completed ownership receipt. Preserve it and choose -OutputDirectory explicitly: $taskOutputRoot" }
    }
    $env:DESKTOP_DIST_ROOT = $taskOutputRoot
    if (!$LaunchOnly) {
        foreach ($taskAsset in @('gemoji\images\emoji', 'gemoji\db\emoji.json', 'app\static\common\choosealicense.com\_licenses', 'app\static\common\gitignore\Global')) {
            if (!(Test-Path -LiteralPath $taskAsset)) {
                throw "Missing submodule asset: $taskAsset. From this checkout, run git submodule update --init before building. Automatic dependency preparation does not update Git submodules."
            }
        }
    }
    $taskSelectedExecutable = Join-Path $taskOutputRoot 'GitDesktop-win32-x64\GitDesktop.exe'
    while (!$LaunchOnly -and (Get-Process -Name GitDesktop -ErrorAction SilentlyContinue | Where-Object { ($_.Path -and $_.Path.StartsWith($taskOutputRoot + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) -or (!$_.Path -and (Test-Path -LiteralPath $taskSelectedExecutable)) })) {
        if ($NonInteractive) {
            throw 'Close Git Desktop, then rerun the build. The app is using the output files.'
        }
        Write-Host 'Please close Git Desktop before building. Your app will not be stopped automatically.'
        $taskAnswer = Read-Host 'Press Enter after closing it, or type q to cancel'
        if ($taskAnswer -eq 'q') { throw 'Build cancelled.' }
    }

    if (!$LaunchOnly) {
        Invoke-DesktopBuildStage -Name 'Dependency preparation' -Action {
            if (!$SkipDependencyCheck) {
                $taskDependencyArgs = @()
                if ($InstallDependencies) { $taskDependencyArgs += '--force' }
                & node (Join-Path $PSScriptRoot 'build-dependencies.cjs') @taskDependencyArgs
                if ($LASTEXITCODE -ne 0) { throw 'Dependency synchronization failed; no build was started.' }
            } else {
                Write-Host 'Skipping dependency synchronization by request.'
            }
            if (!(Test-Path 'node_modules\electron\dist\electron.exe')) {
                throw 'Dependencies are missing. Run build.cmd without -SkipDependencyCheck.'
            }
            & node (Join-Path $PSScriptRoot 'notification-dependency.cjs')
            if ($LASTEXITCODE -ne 0) { throw 'Notification dependency preparation is required before compiling.' }
        }
        if ($OutputDirectory -or $taskOwnedOutput) {
            Clear-DesktopBuildOutputOwnership -Root $taskRoot -Output $taskOutputRoot
        }
        $env:NODE_ENV = 'production'
        if ($AnalyzeBundle) { $env:DESKTOP_BUNDLE_ANALYZE = 'true' }
        Invoke-DesktopBuildStage -Name 'Compile and prepare resources' -Action {
            & node (Join-Path $PSScriptRoot 'checked-run.mjs') all (Join-Path $PSScriptRoot 'forge.ts') prepare-local
            if ($LASTEXITCODE -ne 0) { throw 'Build command failed while compiling or preparing resources.' }
        }
        Invoke-DesktopBuildStage -Name 'Package' -Action {
            Invoke-Npm -Arguments @('run', 'package:local')
        }
    }

    $taskDistRoot = $taskOutputRoot
    $taskExecutable = Join-Path $taskDistRoot 'GitDesktop-win32-x64\GitDesktop.exe'
    if (!(Test-Path -LiteralPath $taskExecutable)) { throw 'Packaging did not produce the executable.' }
    if (!$LaunchOnly) {
        Invoke-DesktopBuildStage -Name 'Version finalization' -Action {
            Complete-DesktopBuildVersion -Version $taskVersion -Executable $taskExecutable
        }
        if (!$OutputDirectory) {
            Invoke-DesktopBuildStage -Name 'Output housekeeping' -Action {
                Complete-DesktopBuildOutput -Root $taskRoot -Output $taskOutputRoot -Label $taskVersion.Label
            }
        }
    }
    Write-Host "Executable ready: $taskExecutable" -ForegroundColor Green
    if (!$NoLaunch) {
        $taskRunAsNode = [Environment]::GetEnvironmentVariable('ELECTRON_RUN_AS_NODE', 'Process')
        try {
            Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
            $taskAppProcess = Start-Process -FilePath $taskExecutable -WorkingDirectory (Split-Path -Parent $taskExecutable) -PassThru
            $taskWindowOpened = $false
            for ($taskAttempt = 0; $taskAttempt -lt 20; $taskAttempt++) {
                Start-Sleep -Milliseconds 500
                $taskAppProcess.Refresh()
                $taskWindowProcess = Get-Process -Name GitDesktop -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 -and ($_.Id -eq $taskAppProcess.Id -or $_.Path -eq $taskExecutable -or [string]::IsNullOrEmpty($_.Path)) } | Select-Object -First 1
                if ($taskWindowProcess) {
                    $taskWindowOpened = $true
                    break
                }
            }
            if (!$taskWindowOpened) {
                if ($taskAppProcess.HasExited) {
                    $taskLaunchFailure = "The app exited during startup (exit $($taskAppProcess.ExitCode))."
                } else {
                    $taskLaunchFailure = 'The app process started, but no window appeared within 10 seconds. It has been left running.'
                }
                throw "$taskLaunchFailure Build is available at $taskExecutable. Retry without rebuilding using -LaunchOnly. App logs are under the Git Desktop profile's logs folder."
            }
            Write-Host "Git Desktop window opened (PID $($taskWindowProcess.Id))."
            if ($taskWindowProcess.Id -ne $taskAppProcess.Id -and [string]::IsNullOrEmpty($taskWindowProcess.Path)) {
                Write-Warning 'An existing Git Desktop window was found, but Windows did not expose its executable path. Close all Git Desktop instances and retry -LaunchOnly to verify this build specifically.'
            }
        } finally {
            [Environment]::SetEnvironmentVariable('ELECTRON_RUN_AS_NODE', $taskRunAsNode, 'Process')
        }
    }
    if ($Tests) {
        Write-Host 'The executable is ready. Running tests now; a test failure will leave the build available.'
        Invoke-Npm -Arguments @('run', 'test:unit')
    }
} catch {
    Write-Host $_.Exception.Message -ForegroundColor Red
    exit 1
} finally {
    if ($taskBuildLock) { $taskBuildLock.Dispose() }
    foreach ($taskName in $taskEnvNames) {
        [Environment]::SetEnvironmentVariable($taskName, $taskOldEnv[$taskName], 'Process')
    }
    Set-Location -LiteralPath $taskOldLocation
}
