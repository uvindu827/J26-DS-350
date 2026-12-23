# Run once as the signed-in Windows user. Never store a password in the task.
$ErrorActionPreference = 'Stop'
if ((Get-TimeZone).Id -ne 'Sri Lanka Standard Time') { throw 'Expected Sri Lanka local time' }
$python = (Resolve-Path "$PSScriptRoot\.venv\Scripts\python.exe").Path
$action = New-ScheduledTaskAction -Execute $python -Argument 'daily_forecast.py fetch' -WorkingDirectory $PSScriptRoot
$trigger = New-ScheduledTaskTrigger -Daily -At '08:00'
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 90)
$principal = New-ScheduledTaskPrincipal -UserId ([System.Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited
$name = 'FishGuard Component 2 - Daily Copernicus retrieval'
Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Description 'Fetch and screen Sri Lanka CHL. Publish passing issues when enabled. Hold exceptions for review.'
Get-ScheduledTaskInfo -TaskName $name | Select-Object NextRunTime
