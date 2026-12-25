#requires -Version 5.1
<#
.SYNOPSIS
    Starts the Vite dev server (http://127.0.0.1:5173) and runs the MarkDownReader host with --dev.

.DESCRIPTION
    - Installs frontend dependencies if node_modules / Vite is missing.
    - Starts Vite bound to 127.0.0.1:5173 with --strictPort and waits until it answers.
    - Runs the host via: dotnet run --project <host.csproj> -c Release -- --dev
    - When the host window closes, or the script is interrupted (Ctrl+C), the Vite process is
      stopped and the host process tree is terminated.

.PARAMETER SkipInstall
    Do not run pnpm install automatically if Vite is missing (fail instead).

.NOTES
    Compatible with Windows PowerShell 5.1 and PowerShell 7+.
#>
[CmdletBinding()]
param(
    [switch]$SkipInstall
)

$ErrorActionPreference = 'Stop'

$ViteHost = '127.0.0.1'
$VitePort = 5173
$ViteUrl = "http://${ViteHost}:${VitePort}/"

function Write-Step {
    param([Parameter(Mandatory = $true)][string]$Message)
    Write-Host ''
    Write-Host "==> $Message" -ForegroundColor Cyan
}

function Resolve-Executable {
    param([Parameter(Mandatory = $true)][string[]]$Names)
    foreach ($name in $Names) {
        $command = Get-Command $name -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($null -ne $command -and -not [string]::IsNullOrWhiteSpace($command.Source)) {
            return $command.Source
        }
    }
    return $null
}

function Test-TcpPort {
    param(
        [Parameter(Mandatory = $true)][string]$HostName,
        [Parameter(Mandatory = $true)][int]$Port,
        [int]$TimeoutMs = 350
    )
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $async = $client.BeginConnect($HostName, $Port, $null, $null)
        if (-not $async.AsyncWaitHandle.WaitOne($TimeoutMs, $false)) {
            return $false
        }
        $client.EndConnect($async)
        return $true
    }
    catch {
        return $false
    }
    finally {
        try { $client.Close() } catch { }
    }
}

function Test-ViteReady {
    param([Parameter(Mandatory = $true)][string]$Url)
    $response = $null
    try {
        $request = [System.Net.HttpWebRequest]::Create($Url)
        $request.Method = 'GET'
        $request.Timeout = 1200
        $request.ReadWriteTimeout = 1200
        $request.Proxy = $null
        $request.KeepAlive = $false
        $response = $request.GetResponse()
        $status = [int]$response.StatusCode
        return ($status -ge 200 -and $status -lt 500)
    }
    catch {
        return $false
    }
    finally {
        if ($null -ne $response) {
            try { $response.Close() } catch { }
        }
    }
}

function Stop-ProcessTree {
    param($Process)
    if ($null -eq $Process) { return }
    try {
        $Process.Refresh()
        if ($Process.HasExited) { return }
    }
    catch {
        return
    }
    try {
        $global:LASTEXITCODE = 0
        & taskkill.exe /PID $Process.Id /T /F 2>$null | Out-Null
    }
    catch {
        # fall through to Stop-Process
    }
    try {
        $Process.Refresh()
        if (-not $Process.HasExited) {
            Stop-Process -Id $Process.Id -Force -ErrorAction SilentlyContinue
        }
    }
    catch {
        # already gone
    }
}

$repoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$frontendDir = Join-Path $repoRoot 'src\frontend'
$hostProject = Join-Path $repoRoot 'src\MarkDownReader.Host\MarkDownReader.Host.csproj'
$viteScript = Join-Path $frontendDir 'node_modules\vite\bin\vite.js'

if (-not (Test-Path -LiteralPath $hostProject -PathType Leaf)) {
    Write-Host "Host project not found: $hostProject" -ForegroundColor Red
    exit 1
}
if (-not (Test-Path -LiteralPath $frontendDir -PathType Container)) {
    Write-Host "Frontend directory not found: $frontendDir" -ForegroundColor Red
    exit 1
}

$node = Resolve-Executable -Names @('node.exe', 'node')
$dotnet = Resolve-Executable -Names @('dotnet.exe', 'dotnet')
$pnpm = Resolve-Executable -Names @('pnpm.cmd', 'pnpm.exe', 'pnpm')

if ($null -eq $node) {
    Write-Host 'node was not found on PATH. Install Node.js 20+ and try again.' -ForegroundColor Red
    exit 1
}
if ($null -eq $dotnet) {
    Write-Host 'dotnet was not found on PATH. Install the .NET 9 SDK and try again.' -ForegroundColor Red
    exit 1
}

$viteProcess = $null
$hostProcess = $null
$exitCode = 0
$startedAt = Get-Date

try {
    # ---------------------------------------------------------------- dependencies
    if (-not (Test-Path -LiteralPath $viteScript -PathType Leaf)) {
        if ($SkipInstall) {
            throw "Vite is not installed ($viteScript). Run 'pnpm --dir src\frontend install' first or omit -SkipInstall."
        }
        if ($null -eq $pnpm) {
            throw 'pnpm was not found on PATH, and frontend dependencies are not installed.'
        }
        Write-Step 'Installing frontend dependencies: pnpm install'
        Push-Location -LiteralPath $frontendDir
        try {
            $global:LASTEXITCODE = 0
            & $pnpm install
            $installCode = $LASTEXITCODE
        }
        finally {
            Pop-Location
        }
        if ($installCode -ne 0) {
            throw "pnpm install failed (exit code $installCode)."
        }
        if (-not (Test-Path -LiteralPath $viteScript -PathType Leaf)) {
            throw "Vite was not found after install: $viteScript"
        }
    }

    # ---------------------------------------------------------------- port check
    if (Test-TcpPort -HostName $ViteHost -Port $VitePort) {
        throw "Port $VitePort is already in use. Stop the process using it (an existing Vite server?) and run dev.ps1 again."
    }

    # ---------------------------------------------------------------- Vite
    Write-Step "Starting Vite dev server at $ViteUrl"
    $viteArgs = @('node_modules/vite/bin/vite.js', '--host', $ViteHost, '--port', $VitePort, '--strictPort')
    $viteProcess = Start-Process -FilePath $node -ArgumentList $viteArgs -WorkingDirectory $frontendDir -PassThru -NoNewWindow

    $deadline = (Get-Date).AddSeconds(60)
    $ready = $false
    while ((Get-Date) -lt $deadline) {
        if ($viteProcess.HasExited) {
            $code = $viteProcess.ExitCode
            throw "Vite exited before becoming ready (exit code $code). Port $VitePort may already be in use, or the dev dependencies may be broken."
        }
        if (Test-ViteReady -Url $ViteUrl) {
            $ready = $true
            break
        }
        Start-Sleep -Milliseconds 250
    }
    if (-not $ready) {
        throw "Vite did not answer at $ViteUrl within 60 seconds."
    }
    Write-Host "    Vite is ready (PID $($viteProcess.Id))." -ForegroundColor DarkGray

    # ---------------------------------------------------------------- host
    Write-Step 'Starting MarkDownReader host: dotnet run --project <host.csproj> -c Release -- --dev'
    $quotedProject = '"' + $hostProject + '"'
    $hostArgs = @('run', '--project', $quotedProject, '-c', 'Release', '--', '--dev')
    $hostProcess = Start-Process -FilePath $dotnet -ArgumentList $hostArgs -WorkingDirectory $repoRoot -PassThru -NoNewWindow

    # Poll instead of WaitForExit so Ctrl+C interrupts promptly and the finally block cleans up.
    while (-not $hostProcess.HasExited) {
        Start-Sleep -Milliseconds 250
    }
    $hostProcess.Refresh()
    $exitCode = $hostProcess.ExitCode
    if ($exitCode -ne 0) {
        Write-Host ''
        Write-Host "Host exited with code $exitCode. See the output above (or the host log under %LOCALAPPDATA%\MarkDownReader\logs)." -ForegroundColor Yellow
    }
    else {
        Write-Host ''
        Write-Host 'Host exited. Stopping Vite...' -ForegroundColor DarkGray
    }
}
catch {
    Write-Host ''
    Write-Host ('DEV FAILED: ' + $_.Exception.Message) -ForegroundColor Red
    $exitCode = 1
}
finally {
    Stop-ProcessTree -Process $hostProcess
    Stop-ProcessTree -Process $viteProcess
    try {
        Write-Host ('Dev session ended after {0:N1}s.' -f ((Get-Date) - $startedAt).TotalSeconds) -ForegroundColor DarkGray
    }
    catch { }
}

exit $exitCode
