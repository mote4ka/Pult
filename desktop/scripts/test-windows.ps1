# Disposable hosted runner only. Avoid pre-existing installations and real user data.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:PULT_RUNNER_ENV -ne 'github-hosted') {
    throw 'Only run the installation test on GitHub-hosted runners.'
}
$install = Join-Path $env:LOCALAPPDATA 'Pult'
$data = Join-Path $env:LOCALAPPDATA 'app.pult.desktop'
if ((Test-Path -LiteralPath $install) -or (Test-Path -LiteralPath $data)) {
    throw 'Expected a clean Windows profile.'
}
$setup = (Resolve-Path -LiteralPath 'Pult-Setup.exe').Path
$binary = Join-Path $install 'pult-desktop.exe'
function Invoke-PultPackage([string]$File, [string[]]$Options) {
    $job = Start-Process -FilePath $File -ArgumentList $Options -WindowStyle Hidden -Wait -PassThru
    if ($job.ExitCode -ne 0) { throw "Package process exited with $($job.ExitCode)" }
}
function Assert-PultBinary {
    python scripts/check-windows-builds.py Pult.exe $binary
    if ($LASTEXITCODE -ne 0) { throw 'Installed executable verification failed' }
}
Invoke-PultPackage $setup @('/S')
if (!(Test-Path -LiteralPath $binary)) { throw 'Installed executable missing' }
Assert-PultBinary
$profileDir = New-Item -ItemType Directory -Path (Join-Path $data 'profiles\fixture') -Force
$marker = Join-Path $profileDir.FullName 'test.txt'
Set-Content -LiteralPath $marker -Value 'preserved'
python scripts/test-installed.py $binary (Join-Path $env:RUNNER_TEMP 'pult-fixtures')
if ($LASTEXITCODE -ne 0) { throw 'Launch and migration test failed' }
$db = Join-Path $data 'desktop.sqlite'
Copy-Item -LiteralPath (Join-Path $env:RUNNER_TEMP 'pult-fixtures\upgrade\desktop.sqlite') -Destination $db
$hash = (Get-FileHash -LiteralPath $db).Hash
function Assert-PultData {
    if ((Get-FileHash -LiteralPath $db).Hash -ne $hash -or (Get-Content -LiteralPath $marker) -ne 'preserved') {
        throw 'Database or profile marker changed'
    }
}
Invoke-PultPackage $setup @('/S','/UPDATE')
Assert-PultData
Assert-PultBinary
Invoke-PultPackage (Join-Path $install 'uninstall.exe') @('/S')
if (Test-Path -LiteralPath $binary) { throw 'Uninstall failed' }
Assert-PultData
Write-Output 'Windows install, reinstall, uninstall and profile retention passed'
