param([switch]$LoginOnly)
$ErrorActionPreference = 'Stop'
$baseUri = 'http://127.0.0.1:3001/api'
try {
    $null = Invoke-RestMethod -Uri "$baseUri/health" -TimeoutSec 10
    $loginEmail = Read-Host 'E-mail da sua conta LifeFlow'
    $loginPassword = Read-Host 'Senha LifeFlow (somente neste terminal)' -AsSecureString
    $loginCredential = New-Object System.Management.Automation.PSCredential($loginEmail,$loginPassword)
    $loginBody = @{email=$loginEmail;password=$loginCredential.GetNetworkCredential().Password} | ConvertTo-Json -Compress
    try { $login = Invoke-RestMethod -Method Post -Uri "$baseUri/auth/login" -ContentType 'application/json' -Body $loginBody -TimeoutSec 20 }
    finally { $loginBody=$null; $loginCredential=$null; $loginPassword=$null }
    $sessionPath = Join-Path ([System.IO.Path]::GetTempPath()) 'lifeflow-phase7-session.json'
    # Create the empty file and protect its ACL before writing tokens.
    [System.IO.File]::WriteAllText($sessionPath,'')
    $identity=[System.Security.Principal.WindowsIdentity]::GetCurrent().User
    $acl=New-Object System.Security.AccessControl.FileSecurity
    $acl.SetOwner($identity)
    $acl.SetAccessRuleProtection($true,$false)
    $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($identity,'FullControl','Allow')))
    Set-Acl -LiteralPath $sessionPath -AclObject $acl
    @{accessToken=$login.accessToken;refreshToken=$login.refreshToken;createdAt=[DateTime]::UtcNow.ToString('o')} | ConvertTo-Json -Compress | Set-Content -LiteralPath $sessionPath -Encoding UTF8
    if (-not $LoginOnly) {
        $connection=Invoke-RestMethod -Uri "$baseUri/integrations/calendar/connect" -Headers @{Authorization="Bearer $($login.accessToken)"} -TimeoutSec 20
        Start-Process $connection.authorizationUrl
        Write-Host 'Autorize Calendar no navegador. O callback existente do Google encaminha este consentimento para Calendar, sem reconectar Gmail.'
        Write-Host 'Se Google Calendar API estiver desabilitada no projeto Google Cloud, ative-a em APIs e servicos > Biblioteca > Google Calendar API.'
    }
    Write-Host 'Depois avise aqui que conectou. Nao envie senhas ou tokens.'
} catch { Write-Host 'Nao foi possivel concluir. Verifique a API, o login LifeFlow e as permissoes Calendar no consentimento Google.'; exit 1 }
