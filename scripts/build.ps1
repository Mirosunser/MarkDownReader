#requires -Version 5.1
<#
.SYNOPSIS
    Builds the MarkDownReader frontend (Vite/React) and the .NET 9 WPF host in Release mode.

.DESCRIPTION
    Steps (each step aborts the build on failure):
      1. pnpm --dir src\frontend install
      2. pnpm --dir src\frontend exec tsc --noEmit
      3. pnpm --dir src\frontend build          (writes src\MarkDownReader.Host\wwwroot)
      4. dotnet build src\MarkDownReader.Host\MarkDownReader.Host.csproj -c Release
      5. (only with -Publish) dotnet publish ... -c Release -r win-x64 --no-self-contained -p:PublishReadyToRun=true -o publish\

    The frontend is always built before the host, so the host embeds the latest wwwroot.

.PARAMETER SkipInstall
    Skip "pnpm install" (useful when dependencies are already installed).

.PARAMETER SkipFrontend
    Skip all frontend steps and only build the host. Three-valued: -SkipFrontend
    still type-checks nothing; only use it when wwwroot is already built.

.PARAMETER Publish
    After a successful Release build, also publish a framework-dependent win-x64 package to
    <repo>\publish (dotnet publish --no-self-contained -p:PublishReadyToRun=true) and verify MarkDownReader.exe,
    MarkDownReader.dll and wwwroot\index.html are present. Without this switch no
    publish is performed.

.NOTES
    Compatible with Windows PowerShell 5.1 and PowerShell 7+.
#>
[CmdletBinding()]
param(
    [switch]$SkipInstall,
    [switch]$SkipFrontend,
    [switch]$Publish
)

$ErrorActionPreference = 'Stop'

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

function Invoke-Native {
    param(
        [Parameter(Mandatory = $true)][string]$FilePath,
        [string[]]$Arguments = @(),
        [Parameter(Mandatory = $true)][string]$Description
    )

    Write-Host "    $FilePath $($Arguments -join ' ')" -ForegroundColor DarkGray
    $global:LASTEXITCODE = 0
    & $FilePath @Arguments
    $exitCode = $LASTEXITCODE
    if ($exitCode -ne 0) {
        throw "$Description failed (exit code $exitCode)."
    }
}

$repoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$frontendDir = Join-Path $repoRoot 'src\frontend'
$hostProject = Join-Path $repoRoot 'src\MarkDownReader.Host\MarkDownReader.Host.csproj'
$hostExe = Join-Path $repoRoot 'src\MarkDownReader.Host\bin\Release\net9.0-windows\MarkDownReader.exe'
$wwwroot = Join-Path $repoRoot 'src\MarkDownReader.Host\wwwroot'
$publishDir = Join-Path $repoRoot 'publish'
$publishExe = Join-Path $publishDir 'MarkDownReader.exe'

if (-not (Test-Path -LiteralPath $hostProject -PathType Leaf)) {
    Write-Host "Host project not found: $hostProject" -ForegroundColor Red
    exit 1
}

$dotnet = Resolve-Executable -Names @('dotnet.exe', 'dotnet')
if ($null -eq $dotnet) {
    Write-Host 'dotnet was not found on PATH. Install the .NET 9 SDK and try again.' -ForegroundColor Red
    exit 1
}

$pnpm = $null
if (-not $SkipFrontend) {
    if (-not (Test-Path -LiteralPath $frontendDir -PathType Container)) {
        Write-Host "Frontend directory not found: $frontendDir" -ForegroundColor Red
        exit 1
    }
    $pnpm = Resolve-Executable -Names @('pnpm.cmd', 'pnpm.exe', 'pnpm')
    if ($null -eq $pnpm) {
        Write-Host 'pnpm was not found on PATH. Install pnpm 9+ (for example: corepack enable) and try again.' -ForegroundColor Red
        exit 1
    }
}

$startedAt = Get-Date

try {
    if (-not $SkipFrontend) {
        if (-not $SkipInstall) {
            Write-Step 'Installing frontend dependencies: pnpm install'
            Invoke-Native -FilePath $pnpm -Arguments @('--dir', $frontendDir, 'install') -Description 'pnpm install'
        }
        else {
            Write-Host 'Skipping pnpm install (-SkipInstall).' -ForegroundColor Yellow
        }

        Write-Step 'Type-checking frontend: tsc --noEmit'
        Invoke-Native -FilePath $pnpm -Arguments @('--dir', $frontendDir, 'exec', 'tsc', '--noEmit') -Description 'tsc --noEmit'

        Write-Step 'Building frontend: pnpm build'
        Invoke-Native -FilePath $pnpm -Arguments @('--dir', $frontendDir, 'build') -Description 'pnpm build'
    }
    else {
        Write-Host 'Skipping frontend build (-SkipFrontend).' -ForegroundColor Yellow
    }

    Write-Step 'Building .NET host: dotnet build -c Release'
    Invoke-Native -FilePath $dotnet -Arguments @('build', $hostProject, '-c', 'Release') -Description 'dotnet build'

    if ($Publish) {
        Write-Step 'Publishing .NET host: dotnet publish -c Release -r win-x64 --no-self-contained -p:PublishReadyToRun=true -o publish'
        Invoke-Native -FilePath $dotnet -Arguments @(
            'publish', $hostProject, '-c', 'Release', '-r', 'win-x64',
            '--no-self-contained', '-p:PublishReadyToRun=true', '-o', $publishDir
        ) -Description 'dotnet publish'

        if (-not (Test-Path -LiteralPath $publishExe -PathType Leaf)) {
            throw "Publish output is incomplete: MarkDownReader.exe was not found in $publishDir."
        }
        if (-not (Test-Path -LiteralPath (Join-Path $publishDir 'MarkDownReader.dll') -PathType Leaf)) {
            throw "Publish output is incomplete: MarkDownReader.dll was not found in $publishDir."
        }
        if (-not (Test-Path -LiteralPath (Join-Path $publishDir 'wwwroot\index.html') -PathType Leaf)) {
            throw "Publish output is incomplete: wwwroot\index.html was not found in $publishDir. Build the frontend first."
        }
    }

    Write-Host ''
    Write-Host 'BUILD SUCCEEDED' -ForegroundColor Green
    if (Test-Path -LiteralPath $hostExe -PathType Leaf) {
        Write-Host "  Host : $hostExe"
        Write-Host ('  Size : {0:N0} bytes' -f (Get-Item -LiteralPath $hostExe).Length)
    }
    if ($Publish) {
        Write-Host "  Publish: $publishExe" -ForegroundColor Green
        Write-Host "           $publishDir"
        Write-Host '           Double-click MarkDownReader.exe to start without any dev server.'
    }
    if (Test-Path -LiteralPath (Join-Path $wwwroot 'index.html') -PathType Leaf) {
        Write-Host "  Web  : $wwwroot"
    }
    else {
        Write-Host "  Web  : wwwroot\index.html was not found. The host embeds wwwroot at build time; build the frontend before packaging." -ForegroundColor Yellow
    }
    if (-not $Publish) {
        Write-Host '  Tip  : re-run with -Publish to refresh <repo>\publish\MarkDownReader.exe.' -ForegroundColor DarkGray
    }
    Write-Host ('  Time : {0:N1}s' -f ((Get-Date) - $startedAt).TotalSeconds)
    exit 0
}
catch {
    Write-Host ''
    Write-Host ('BUILD FAILED: ' + $_.Exception.Message) -ForegroundColor Red
    exit 1
}
