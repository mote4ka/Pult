$ErrorActionPreference = 'Stop'
$cpu = (Get-Process -Id $env:PROBE_ID).TotalProcessorTime.TotalMilliseconds
$clock = [Diagnostics.Stopwatch]::StartNew()
Start-Sleep -Seconds 10
$proc = Get-Process -Id $env:PROBE_ID
@{
    nativeCpuPercent = [Math]::Round(100 * ($proc.TotalProcessorTime.TotalMilliseconds - $cpu) / $clock.Elapsed.TotalMilliseconds, 2)
    nativeRssMiB = [Math]::Round($proc.WorkingSet64 / 1MB, 1)
} | ConvertTo-Json -Compress
