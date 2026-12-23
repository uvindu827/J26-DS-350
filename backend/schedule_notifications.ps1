$ErrorActionPreference = 'Stop'
$python = (Resolve-Path "$PSScriptRoot\.venv\Scripts\python.exe").Path
$action = New-ScheduledTaskAction -Execute $python -Argument 'notification_job.py retry' -WorkingDirectory $PSScriptRoot
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(15) -RepetitionInterval (New-TimeSpan -Minutes 15)
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 10)
$principal = New-ScheduledTaskPrincipal -UserId ([System.Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited
$name = 'FishGuard Component 2 - Notification retry'
Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Description 'Retry pending FishGuard email and Windows alerts every 15 minutes.'
Get-ScheduledTaskInfo -TaskName $name | Select-Object NextRunTime
