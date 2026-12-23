$ErrorActionPreference = 'Stop'
$defaults = Join-Path $PSScriptRoot 'data\automation\mail-defaults.json'
if (Test-Path $defaults) {
    $recipient = (Get-Content -LiteralPath $defaults -Raw | ConvertFrom-Json).recipient
    $sender = (Read-Host "Sender Gmail address (Enter for $recipient)").Trim()
    if (!$sender) { $sender = $recipient }
    $server = 'smtp.gmail.com'
    $port = 465
} else {
    $sender = (Read-Host 'Sender email').Trim()
    $recipient = (Read-Host 'Recipient email').Trim()
    $server = (Read-Host 'SMTP hostname').Trim()
    $port = [int](Read-Host 'SMTP port (465 for TLS or 587 for STARTTLS)')
}
foreach ($address in @($sender,$recipient)) {
    if ([Net.Mail.MailAddress]::new($address).Address -ne $address) { throw 'Enter one plain email address' }
}
if ([Uri]::CheckHostName($server) -ne 'Dns') { throw 'Expected SMTP hostname' }
if ($port -notin @(465,587)) { throw 'Expected 465 or 587' }
$secret = Read-Host 'SMTP app password' -AsSecureString
if (!$secret.Length) { throw 'Empty password' }
$path = Join-Path $PSScriptRoot 'data\automation\mail.json'
@{sender=$sender; recipient=$recipient; host=$server; port=$port; cipher=($secret | ConvertFrom-SecureString)} | ConvertTo-Json | Set-Content -LiteralPath $path -Encoding UTF8
Write-Output 'Saved for this Windows account.'
if (Test-Path $defaults) {
    & "$PSScriptRoot\.venv\Scripts\python.exe" "$PSScriptRoot\notification_job.py" test-email
}
