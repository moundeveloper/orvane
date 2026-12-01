# Records what the machine does while the owner reproduces a slowdown.
#   powershell -File bench/monitor-live.ps1 -Minutes 15 -Out <file>
# Every 2 s: total CPU, the 8 busiest processes (CPU seconds used in that
# interval, with their command line shortened), and how long the live Orvane
# server (port 5173) takes to answer a light request. Read-only.
param([int]$Minutes = 15, [string]$Out = "$env:TEMP\orvane-monitor.log")
$cores = [Environment]::ProcessorCount
$cmd = @{}
Get-CimInstance Win32_Process | ForEach-Object { $cmd[[int]$_.ProcessId] = $_.CommandLine }
$prev = @{}
Get-Process | ForEach-Object { $prev[$_.Id] = $_.CPU }
$end = (Get-Date).AddMinutes($Minutes)
"started $(Get-Date -Format HH:mm:ss) cores=$cores" | Out-File $Out -Encoding utf8
while ((Get-Date) -lt $end) {
  Start-Sleep -Seconds 2
  $now = Get-Process
  $rows = foreach ($p in $now) {
    if ($null -eq $p.CPU) { continue }
    $d = $p.CPU - ($(if ($prev.ContainsKey($p.Id)) { $prev[$p.Id] } else { $p.CPU }))
    $prev[$p.Id] = $p.CPU
    if ($d -gt 0.05) {
      if (-not $cmd.ContainsKey($p.Id)) { $cmd[$p.Id] = (Get-CimInstance Win32_Process -Filter "ProcessId=$($p.Id)").CommandLine }
      $c = "$($cmd[$p.Id])"
      [pscustomobject]@{ d = [math]::Round($d, 2); name = $p.ProcessName; id = $p.Id; cmd = $c.Substring(0, [math]::Min(110, $c.Length)) }
    }
  }
  $total = [math]::Round((($rows | Measure-Object d -Sum).Sum) / (2 * $cores) * 100)
  $t = Measure-Command { try { Invoke-WebRequest -UseBasicParsing -Method Post -Uri http://localhost:5173/__orvane/agents/runs -Body '{}' -ContentType application/json -TimeoutSec 10 | Out-Null } catch {} }
  $line = "$(Get-Date -Format HH:mm:ss) cpu=$total% server=$([math]::Round($t.TotalMilliseconds))ms | " + (($rows | Sort-Object d -Descending | Select-Object -First 8 | ForEach-Object { "$($_.d)s $($_.name)#$($_.id) [$($_.cmd)]" }) -join " ; ")
  $line | Out-File $Out -Append -Encoding utf8
}
"done $(Get-Date -Format HH:mm:ss)" | Out-File $Out -Append -Encoding utf8
