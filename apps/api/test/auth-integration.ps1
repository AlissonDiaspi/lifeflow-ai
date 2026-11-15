
$ErrorActionPreference = "Stop"

$baseUrl = "http://127.0.0.1:3001/api"
$password = "SenhaIntegracao12345"

$emailA = "teste-a-$([guid]::NewGuid().ToString('N'))@lifeflow.local"
$emailB = "teste-b-$([guid]::NewGuid().ToString('N'))@lifeflow.local"

$createdEmails = @()

function Invoke-Api {
    param(
        [string]$Method,
        [string]$Path,
        [object]$Body = $null,
        [hashtable]$Headers = @{}
    )

    $params = @{
        Uri = "$baseUrl$Path"
        Method = $Method
        Headers = $Headers
        ErrorAction = "Stop"
    }

    if ($null -ne $Body) {
        $params.ContentType = "application/json"
        $params.Body = $Body | ConvertTo-Json -Depth 10
    }

    return Invoke-RestMethod @params
}

function Assert-True {
    param(
        [bool]$Condition,
        [string]$Message
    )

    if (-not $Condition) {
        throw "FALHOU: $Message"
    }

    Write-Host "PASS: $Message" -ForegroundColor Green
}

function Assert-Unauthorized {
    param(
        [scriptblock]$Action,
        [string]$Message
    )

    try {
        & $Action | Out-Null
        throw "FALHOU: $Message - acesso permitido"
    }
    catch {
        $response = $_.Exception.Response

        if ($null -eq $response) {
            throw
        }

        $statusCode = [int]$response.StatusCode

        if ($statusCode -ne 401) {
            throw "FALHOU: $Message - HTTP $statusCode"
        }

        Write-Host "PASS: $Message" -ForegroundColor Green
    }
}

try {
    Write-Host "`n=== LIFEFLOW AI - TESTES DE INTEGRACAO ==="

    # 1. Acesso sem autenticação
    Assert-Unauthorized {
        Invoke-Api -Method GET -Path "/auth/me"
    } "Rota protegida rejeita acesso sem token"

    # 2. Cadastrar usuário A
    $userA = Invoke-Api -Method POST -Path "/auth/register" -Body @{
        name = "Usuario Integracao A"
        email = $emailA
        password = $password
    }

    $createdEmails += $emailA

    Assert-True ($userA.email -eq $emailA) `
        "Cadastro do usuario A"

    # 3. Cadastrar usuário B
    $userB = Invoke-Api -Method POST -Path "/auth/register" -Body @{
        name = "Usuario Integracao B"
        email = $emailB
        password = $password
    }

    $createdEmails += $emailB

    Assert-True ($userB.email -eq $emailB) `
        "Cadastro do usuario B"

    # 4. Login do usuário A
    $loginA = Invoke-Api -Method POST -Path "/auth/login" -Body @{
        email = $emailA
        password = $password
    }

    Assert-True (
        $loginA.accessToken -and $loginA.refreshToken
    ) "Login gera access token e refresh token"

    # 5. Login do usuário B
    $loginB = Invoke-Api -Method POST -Path "/auth/login" -Body @{
        email = $emailB
        password = $password
    }

    Assert-True (
        $loginB.accessToken -and $loginB.refreshToken
    ) "Login independente do usuario B"

    # 6. Acessar /me com o token do usuário A
    $headersA = @{
        Authorization = "Bearer $($loginA.accessToken)"
    }

    $meA = Invoke-Api -Method GET -Path "/auth/me" `
        -Headers $headersA

    Assert-True ($meA.id -eq $userA.id) `
        "JWT do usuario A identifica usuario A"

    # 7. Verificar isolamento entre usuários
    $headersB = @{
        Authorization = "Bearer $($loginB.accessToken)"
    }

    $meB = Invoke-Api -Method GET -Path "/auth/me" `
        -Headers $headersB

    Assert-True (
        ($meB.id -eq $userB.id) -and
        ($meA.id -ne $meB.id)
    ) "Sessoes identificam usuarios distintos"

    # 8. Rejeitar token inválido
    Assert-Unauthorized {
        Invoke-Api -Method GET -Path "/auth/me" -Headers @{
            Authorization = "Bearer token-invalido"
        }
    } "JWT invalido rejeitado"

    # 9. Renovar tokens
    $refreshA = Invoke-Api -Method POST -Path "/auth/refresh" -Body @{
        refreshToken = $loginA.refreshToken
    }

    Assert-True (
        ($refreshA.refreshToken -ne $loginA.refreshToken) -and
        [bool]$refreshA.accessToken
    ) "Refresh token rotacionado"

    # 10. Rejeitar refresh token antigo
    Assert-Unauthorized {
        Invoke-Api -Method POST -Path "/auth/refresh" -Body @{
            refreshToken = $loginA.refreshToken
        }
    } "Refresh token antigo rejeitado"

    # 11. Confirmar novo access token
    $newHeadersA = @{
        Authorization = "Bearer $($refreshA.accessToken)"
    }

    $meAfterRefresh = Invoke-Api -Method GET -Path "/auth/me" `
        -Headers $newHeadersA

    Assert-True ($meAfterRefresh.id -eq $userA.id) `
        "Novo access token funciona"

    # 12. Logout do usuário A
    $logout = Invoke-Api -Method POST -Path "/auth/logout" -Body @{
        refreshToken = $refreshA.refreshToken
    }

    Assert-True (
        $logout.message -eq "Logged out successfully"
    ) "Logout realizado"

    # 13. JWT revogado não pode acessar /me
    Assert-Unauthorized {
        Invoke-Api -Method GET -Path "/auth/me" `
            -Headers $newHeadersA
    } "JWT bloqueado apos logout"

    # 14. Usuário B permanece autenticado
    $meBAfterLogout = Invoke-Api -Method GET -Path "/auth/me" `
        -Headers $headersB

    Assert-True ($meBAfterLogout.id -eq $userB.id) `
        "Logout do usuario A nao afeta usuario B"

    Write-Host "`nTODOS OS TESTES PASSARAM!" -ForegroundColor Green
}

finally {
    Write-Host "`nLimpando usuarios temporarios..."

    foreach ($email in $createdEmails) {
        $sql = 'DELETE FROM "User" WHERE email = ''{0}'';' -f $email

        $sql | docker exec -i lifeflow-postgres `
            psql -v ON_ERROR_STOP=1 `
            -U lifeflow `
            -d lifeflow_db

        if ($LASTEXITCODE -ne 0) {
            Write-Warning "Falha na limpeza de $email"
        }
    }
}

