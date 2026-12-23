$ErrorActionPreference = "Stop"
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
[Windows.UI.Notifications.ToastNotification, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
[Windows.UI.Notifications.ToastNotifier, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
[Windows.UI.Notifications.NotificationSetting, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null
$xml = New-Object Windows.Data.Xml.Dom.XmlDocument
$text = [Security.SecurityElement]::Escape($env:FISHGUARD_ALERT)
$xml.LoadXml("<toast><visual><binding template='ToastGeneric'><text>FishGuard AI</text><text>$text</text></binding></visual></toast>")
$app = (Get-StartApps | Where-Object AppID -like '*WindowsPowerShell*v1.0*powershell.exe' | Select-Object -First 1).AppID
if (!$app) { $app = 'Windows PowerShell' }
$notifier = [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($app)
if ($null -ne $notifier.Setting -and [int]$notifier.Setting -ne 0) { throw "Windows notifications disabled" }
$notifier.Show([Windows.UI.Notifications.ToastNotification]::new($xml))
