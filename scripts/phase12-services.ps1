param([ValidateSet('start','stop','status')][string]$Action='start',[switch]$Production,[switch]$Workers)
$ErrorActionPreference='Stop'
$projectRoot=(Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$statePath=Join-Path $projectRoot '.data\phase12-services.json'
$pythonPath=Join-Path $projectRoot 'apps\ai-service\.venv\Scripts\python.exe'
function Get-State { if(Test-Path -LiteralPath $statePath){return Get-Content -LiteralPath $statePath -Raw | ConvertFrom-Json}; return $null }
function Matches-Process($entry){
  $process=Get-Process -Id $entry.pid -ErrorAction SilentlyContinue
  if(-not $process -or -not $process.StartTime){return $false}
  return $process.StartTime.ToUniversalTime().ToString('o') -eq $entry.startedAt
}
if($Action -eq 'status'){
  $state=Get-State
  if($state){foreach($entry in $state.services){[pscustomobject]@{service=$entry.name;pid=$entry.pid;running=(Matches-Process $entry)}}}
  exit
}
if($Action -eq 'stop'){
  $state=Get-State
  if(-not $state){exit}
  foreach($entry in $state.services){
    if(-not (Matches-Process $entry)){continue}
    $allProcesses=Get-CimInstance Win32_Process
    $ownedIds=[System.Collections.Generic.List[int]]::new()
    $ownedIds.Add([int]$entry.pid)
    for($i=0;$i -lt $ownedIds.Count;$i++){
      foreach($child in $allProcesses | Where-Object {$_.ParentProcessId -eq $ownedIds[$i]}){$ownedIds.Add([int]$child.ProcessId)}
    }
    for($i=$ownedIds.Count-1;$i -ge 0;$i--){Stop-Process -Id $ownedIds[$i] -ErrorAction SilentlyContinue}
    Write-Output ('Stopped owned LifeFlow service: '+$entry.name)
  }
  # Exact private state file, no recursive deletion or unrelated process termination.
  Remove-Item -LiteralPath $statePath
  exit
}
$previous=Get-State
if($previous -and ($previous.services | Where-Object {Matches-Process $_})){throw 'Owned services already running. Use status; do not start duplicate instances.'}
foreach($port in @(3000,3001,18000)){
  if(Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue){throw ('Port already in use: '+$port+'. No process was stopped.')}
}
New-Item -ItemType Directory -Path (Join-Path $projectRoot '.data') -Force | Out-Null
$entries=@()
foreach($target in @('api','ai','web')){
  $arguments=@('scripts/phase12-local.py',$target)
  if($Production -and $target -eq 'web'){$arguments+='--production'}
  if($Workers -and $target -eq 'api'){$arguments+='--workers'}
  $process=Start-Process -FilePath $pythonPath -ArgumentList $arguments -WorkingDirectory $projectRoot -WindowStyle Hidden -RedirectStandardOutput (Join-Path $projectRoot ('.data\phase12-'+$target+'.log')) -RedirectStandardError (Join-Path $projectRoot ('.data\phase12-'+$target+'-stderr.log')) -PassThru
  $entries += [pscustomobject]@{name=$target;pid=$process.Id;startedAt=$process.StartTime.ToUniversalTime().ToString('o')}
  [pscustomobject]@{version='phase12-owned-services-v1';root=$projectRoot;services=$entries}|ConvertTo-Json -Depth 4|Set-Content -LiteralPath $statePath -Encoding UTF8
  Write-Output ('Started local LifeFlow service: '+$target)
}
$deadline=(Get-Date).AddSeconds(60)
foreach($endpoint in @('http://127.0.0.1:3001/api/health/live','http://127.0.0.1:18000/health/live','http://127.0.0.1:3000/login')){
  $ready=$false
  while((Get-Date) -lt $deadline){
    try{$response=Invoke-WebRequest -UseBasicParsing -Uri $endpoint -TimeoutSec 2;if($response.StatusCode -eq 200){$ready=$true;break}}catch{}
    Start-Sleep -Milliseconds 250
  }
  if(-not $ready){throw ('Service did not become ready: '+$endpoint+'. Logs and owned PIDs remain in .data.')}
  Write-Output ('Ready: '+$endpoint)
}
