# Registers (or replaces) the "FiberOps NMS poller" task for the signed-in Windows user: it starts
# nms-poller-loop.ps1 at sign-in, hidden, also on battery, with no time limit. No administrator
# rights needed. Remove with:  Unregister-ScheduledTask -TaskName "FiberOps NMS poller" -Confirm:$false
# Log: %LOCALAPPDATA%\FiberOps\nms-poller.log
$loop = Join-Path $PSScriptRoot "nms-poller-loop.ps1"
$action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$loop`""
$trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) `
  -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew -StartWhenAvailable
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName "FiberOps NMS poller" -Action $action -Trigger $trigger -Settings $settings -Principal $principal `
  -Description "ThinkNet FiberOps network monitoring poller (reads devices only). Pauses itself off the management network." -Force | Out-Null
Write-Output "Registered 'FiberOps NMS poller' (starts at sign-in)."
