$ErrorActionPreference = 'Stop'
$taskFixture = Join-Path ([IO.Path]::GetTempPath()) ('desktop wrapper ' + [guid]::NewGuid())
$taskPrevious = Get-Location
$taskOriginalPath = $env:PATH
$taskChecks = 0

function Assert-Wrapper($Condition, $Message) {
    if (!$Condition) { throw $Message }
    $script:taskChecks++
}

try {
    New-Item -ItemType Directory -Path (Join-Path $taskFixture 'script') | Out-Null
    Copy-Item -LiteralPath (Join-Path (Split-Path -Parent $PSScriptRoot) 'build.cmd') -Destination $taskFixture
    # Use the real wrapper with a harmless stand-in for the build script.
    @'
param([switch]$NoLaunch, [string]$OutputDirectory)
[pscustomobject]@{ edition = $PSVersionTable.PSEdition; noLaunch = [bool]$NoLaunch; output = $OutputDirectory } | ConvertTo-Json -Compress
exit 23
'@ | Set-Content -LiteralPath (Join-Path $taskFixture 'script\build-local.ps1')
    Set-Location -LiteralPath $taskFixture

    $taskPreferredEdition = if (Get-Command pwsh.exe -ErrorAction SilentlyContinue) { 'Core' } else { 'Desktop' }
    foreach ($taskFallback in @($false, $true)) {
        if ($taskFallback) {
            $env:PATH = "$env:SystemRoot\System32;$env:SystemRoot\System32\WindowsPowerShell\v1.0"
        }
        $taskExpected = if ($taskFallback) { 'Desktop' } else { $taskPreferredEdition }
        foreach ($taskCaller in @('PowerShell', 'Command Prompt')) {
            if ($taskCaller -eq 'PowerShell') {
                $taskResult = & .\build.cmd -NoLaunch -OutputDirectory 'dist/with spaces'
            } else {
                $taskResult = & cmd.exe /d /c 'build.cmd -NoLaunch -OutputDirectory "dist/with spaces"'
            }
            $taskExit = $LASTEXITCODE
            $taskInfo = $taskResult | ConvertFrom-Json
            Assert-Wrapper ($taskExit -eq 23) "$taskCaller must preserve the child exit code"
            Assert-Wrapper ($taskInfo.edition -ceq $taskExpected) "$taskCaller must select $taskExpected"
            Assert-Wrapper ($taskInfo.noLaunch -and $taskInfo.output -ceq 'dist/with spaces') "$taskCaller must preserve switches and quoted paths"
        }
    }
    Write-Host "Passed $taskChecks build wrapper checks."
} finally {
    $env:PATH = $taskOriginalPath
    Set-Location -LiteralPath $taskPrevious
    $taskResolved = [IO.Path]::GetFullPath($taskFixture)
    $taskTemp = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\') + '\'
    if (!$taskResolved.StartsWith($taskTemp, [StringComparison]::OrdinalIgnoreCase)) { throw 'Fixture cleanup escaped temp directory' }
    if (Test-Path -LiteralPath $taskResolved) { Remove-Item -LiteralPath $taskResolved -Recurse -Force }
}
