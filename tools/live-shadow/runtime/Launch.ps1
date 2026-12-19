param([ValidateSet('installer','start','stop','check','test','schedule-preview')][string]$Action)
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$shadow = Join-Path $root 'shadow.py'
$task = 'InTransit GPS V2.34 Live Shadow'
function Find-Python {
    $candidates = @()
    $launcher = Get-Command py.exe -ErrorAction SilentlyContinue
    if ($launcher) {
        try { $candidates += (& $launcher.Source -3 -c "import sys; print(sys.executable)" 2>$null) } catch { }
    }
    $local = [Environment]::GetFolderPath('LocalApplicationData')
    $candidates += @(Get-ChildItem (Join-Path $local 'Programs/Python/*/python.exe') -ErrorAction SilentlyContinue |
        Sort-Object FullName -Descending | Select-Object -ExpandProperty FullName)
    $known = Join-Path ([Environment]::GetFolderPath('UserProfile')) 'AppData/Local/Programs/Python'
    $candidates += @(Get-ChildItem "$known/*/python.exe" -ErrorAction SilentlyContinue |
        Sort-Object FullName -Descending | Select-Object -ExpandProperty FullName)
    $onPath = Get-Command python.exe -ErrorAction SilentlyContinue
    if ($onPath -and $onPath.Source -notlike '*\WindowsApps\*') { $candidates += $onPath.Source }
    foreach ($exe in $candidates | Select-Object -Unique) {
        if (!$exe -or !(Test-Path -LiteralPath $exe)) { continue }
        try {
            & $exe -B -c "import sys,msvcrt; assert sys.version_info >= (3,10)" 2>$null
            if ($LASTEXITCODE -eq 0) { return $exe }
        } catch { continue }
    }
    throw 'Python 3.10 eller nyere ble ikke funnet.'
}
function Find-Node {
    $candidates = @()
    $onPath = Get-Command node.exe -ErrorAction SilentlyContinue
    if ($onPath) { $candidates += $onPath.Source }
    $candidates += (Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'node24/node.exe')
    $candidates += (Join-Path ([Environment]::GetFolderPath('UserProfile')) 'Documents/node24/node.exe')
    if ($env:ProgramFiles) { $candidates += (Join-Path $env:ProgramFiles 'nodejs/node.exe') }
    foreach ($exe in $candidates | Select-Object -Unique) {
        if (!$exe -or !(Test-Path -LiteralPath $exe)) { continue }
        try { $version = & $exe --version 2>$null } catch { continue }
        if ($LASTEXITCODE -eq 0 -and $version -match '^v(\d+)\.' -and [int]$Matches[1] -ge 24) { return $exe }
    }
    throw 'Node.js 24 eller nyere ble ikke funnet.'
}
function Invoke-Controller([string]$Command) {
    & $python -B $shadow $Command --node $node
    if ($LASTEXITCODE -ne 0) { throw "InTransit feilet under $Command." }
}
function Run-LocalTest {
    $local = [Environment]::GetFolderPath('LocalApplicationData')
    $profileLocal = Join-Path ([Environment]::GetFolderPath('UserProfile')) 'AppData/Local'
    $argsList = @('-B',(Join-Path $root 'verify.py'),'--node',$node)
    $homes = @($local,$profileLocal) | Select-Object -Unique
    foreach ($candidate in $homes) {
        $archive = Join-Path $candidate 'InTransit/GPS-V217/opptak/morgen-20261119-082630-803972'
        if (Test-Path -LiteralPath (Join-Path $archive 'rounds.json')) {
            $argsList += @('--archive',$archive)
            break
        }
    }
    & $python @argsList
    if ($LASTEXITCODE -ne 0) { throw 'Lokal verifikasjon feilet.' }
}
function Task-Definition {
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $date = (Get-Date).ToString('yyyy-MM-dd')
    $command = [Security.SecurityElement]::Escape($pythonw)
    $argsXml = [Security.SecurityElement]::Escape(('-B "{0}" run --node "{1}"' -f $shadow,$node))
    $directory = [Security.SecurityElement]::Escape($root)
    return @"
<Task version="1.3" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>Lokalt GPS- og SIRI-opptak med isolert offline replay.</Description></RegistrationInfo>
  <Triggers>
    <CalendarTrigger>
      <Repetition><Interval>PT15M</Interval><Duration>PT7H15M</Duration><StopAtDurationEnd>false</StopAtDurationEnd></Repetition>
      <StartBoundary>${date}T08:00:00</StartBoundary><Enabled>true</Enabled>
      <ScheduleByWeek><WeeksInterval>1</WeeksInterval><DaysOfWeek><Monday/><Tuesday/><Wednesday/><Thursday/><Friday/></DaysOfWeek></ScheduleByWeek>
    </CalendarTrigger>
    <LogonTrigger><Enabled>true</Enabled><UserId>$sid</UserId><Delay>PT15S</Delay></LogonTrigger>
  </Triggers>
  <Principals><Principal id="Owner"><UserId>$sid</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <StartWhenAvailable>true</StartWhenAvailable><RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <WakeToRun>false</WakeToRun><ExecutionTimeLimit>PT0S</ExecutionTimeLimit><Enabled>true</Enabled>
  </Settings>
  <Actions Context="Owner"><Exec><Command>$command</Command><Arguments>$argsXml</Arguments><WorkingDirectory>$directory</WorkingDirectory></Exec></Actions>
</Task>
"@
}
try {
    $python = Find-Python
    $node = Find-Node
    $pythonw = Join-Path (Split-Path -Parent $python) 'pythonw.exe'
    if (!(Test-Path -LiteralPath $pythonw)) { throw 'Python-installasjonen mangler pythonw.exe for bakgrunnskjoring.' }
    switch ($Action) {
        'check' {
            & $python --version
            & $node --version
            $manifest = Get-Content (Join-Path $root 'frozen-sha256.json') -Raw | ConvertFrom-Json
            foreach ($item in $manifest.PSObject.Properties) {
                if ((Get-FileHash -LiteralPath (Join-Path $root $item.Name)).Hash -ne $item.Value) {
                    throw "Fryst fil avviker: $($item.Name)"
                }
            }
            'Avhengigheter og fryste filer: OK.'
        }
        'test' { Run-LocalTest }
        'schedule-preview' { Task-Definition }
        'installer' {
            Invoke-Controller 'init'
            Write-Host 'Python og Node er tilgjengelige. Ingen oppstart er endret.'
            Write-Host 'JA registrerer automatisk opptak hverdager kl. 08–15 og ved innlogging.'
            Write-Host 'TEST verifiserer lokalt uten nett. FJERN fjerner registreringen. Enter avslutter.'
            $choice = (Read-Host 'JA / TEST / FJERN / Enter').Trim()
            if ($choice -eq 'JA') {
                Register-ScheduledTask -TaskName $task -Xml (Task-Definition) -Force | Out-Null
                Start-ScheduledTask -TaskName $task
                Write-Host 'Automatisk oppstart registrert for din Windows-bruker.'
            } elseif ($choice -eq 'TEST') {
                Run-LocalTest
                Read-Host 'Trykk Enter for a avslutte' | Out-Null
            } elseif ($choice -eq 'FJERN') {
                $existing = Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue
                if ($existing) { Unregister-ScheduledTask -TaskName $task -Confirm:$false }
                Invoke-Controller 'pause'
                Write-Host 'Automatisk oppstart fjernet. Opptaksfiler beholdes.'
            }
        }
        'start' {
            Invoke-Controller 'init'
            Invoke-Controller 'resume'
            $arguments = '-B "{0}" run --node "{1}"' -f $shadow,$node
            Start-Process -FilePath $pythonw -ArgumentList $arguments -WorkingDirectory $root -WindowStyle Hidden
            Start-Process -FilePath (Join-Path $root 'data/status.html')
        }
        'stop' {
            Invoke-Controller 'init'
            Invoke-Controller 'pause'
            Write-Host 'Stopp bedt om for i dag. Gjeldende foresporsel avsluttes og rapporten lages.'
            Start-Process -FilePath (Join-Path $root 'data/status.html')
        }
    }
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
}



