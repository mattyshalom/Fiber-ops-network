# Keeps the network monitoring poller running on a Windows PC (2026-12-02). Started at sign-in by
# the "FiberOps NMS poller" scheduled task (install-nms-poller-task.ps1). If the poller stops (the
# database is not up yet after a restart, a crash), it is started again 30 seconds later. Only one
# poller ever polls (lib/worker-lease.ts): a second copy exits at once and this loop simply waits.
# Off the management network the poller pauses itself (lib/nms/isolation.ts), so it can stay on.
$ErrorActionPreference = "Continue"
$repo = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$logDir = Join-Path $env:LOCALAPPDATA "FiberOps"
New-Item -ItemType Directory -Force $logDir | Out-Null
$log = Join-Path $logDir "nms-poller.log"
Set-Location $repo
$env:NMS_ENABLED = "true"
while ($true) {
  # Keep the log small: start a new one past 5 MB (the previous is kept as .old).
  if ((Test-Path $log) -and (Get-Item $log).Length -gt 5MB) { Move-Item -Force $log "$log.old" }
  Add-Content $log "[loop] $(Get-Date -Format s) starting the poller"
  & cmd.exe /d /c "npm run nms-poller >> `"$log`" 2>&1"
  Add-Content $log "[loop] $(Get-Date -Format s) poller stopped (exit $LASTEXITCODE); starting again in 30 s"
  Start-Sleep -Seconds 30
}
