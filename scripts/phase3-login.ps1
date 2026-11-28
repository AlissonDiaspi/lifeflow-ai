param([switch]$ReconnectGmail)
$ErrorActionPreference = 'Stop'
$baseUri = 'http://127.0.0.1:3001/api'
try {
    $null = Invoke-RestMethod -Uri "$baseUri/health" -TimeoutSec 10
    $loginEmail = Read-Host 'E-mail da sua conta LifeFlow (login da aplicacao)'
    $loginPassword = Read-Host 'Senha LifeFlow (nao sera exibida nem gravada)' -AsSecureString
    $loginCredential = New-Object System.Management.Automation.PSCredential($loginEmail, $loginPassword)
    $loginBody = @{ email = $loginEmail; password = $loginCredential.GetNetworkCredential().Password } | ConvertTo-Json -Compress
    try { $login = Invoke-RestMethod -Method Post -Uri "$baseUri/auth/login" -ContentType 'application/json' -Body $loginBody -TimeoutSec 20 }
    finally { $loginBody = $null; $loginCredential = $null; $loginPassword = $null }
    $sessionPath = Join-Path ([System.IO.Path]::GetTempPath()) 'lifeflow-phase3-session.json'
    @{ accessToken = $login.accessToken; refreshToken = $login.refreshToken; createdAt = [DateTime]::UtcNow.ToString('o') } |
        ConvertTo-Json -Compress | Set-Content -LiteralPath $sessionPath -Encoding UTF8
    $sessionAcl = New-Object System.Security.AccessControl.FileSecurity
    $sessionAcl.SetOwner([System.Security.Principal.WindowsIdentity]::GetCurrent().User)
    $sessionAcl.SetAccessRuleProtection($true, $false)
    $sessionRule = New-Object System.Security.AccessControl.FileSystemAccessRule(
        [System.Security.Principal.WindowsIdentity]::GetCurrent().User, 'FullControl', 'Allow')
    $sessionAcl.AddAccessRule($sessionRule)
    Set-Acl -LiteralPath $sessionPath -AclObject $sessionAcl
    $authHeaders = @{ Authorization = "Bearer $($login.accessToken)" }
    if ($ReconnectGmail) {
        $connection = Invoke-RestMethod -Headers $authHeaders -Uri "$baseUri/integrations/gmail/connect" -TimeoutSec 20
        Start-Process $connection.authorizationUrl
        Write-Host 'Conclua a autorizacao Google no navegador. O callback retornara para a API local.'
    }
    Write-Host 'Login concluido. Credenciais salvas apenas no arquivo temporario protegido do Windows.'
    Write-Host 'Informe ao Codex que o login foi concluido; nao copie tokens ou senhas para a conversa.'
} catch {
    $statusCode = $null
    if ($_.Exception.Response) { $statusCode = [int]$_.Exception.Response.StatusCode }
    Write-Host "Nao foi possivel concluir o login (HTTP $statusCode). Verifique a API e as credenciais LifeFlow."
    exit 1
}

