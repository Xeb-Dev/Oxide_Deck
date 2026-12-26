[CmdletBinding()]
param(
    [Parameter(Mandatory=$false)]
    [string]$FolderName = "",

    [Parameter(Mandatory=$false)]
    [string]$ReleaseName = "",

    [Parameter(Mandatory=$false)]
    [ValidateSet("all", "direct", "store", "msstore", "playstore")]
    [string]$Channel = "all",

    [Parameter(Mandatory=$false)]
    [switch]$ApkOnly,

    [Parameter(Mandatory=$false)]
    [switch]$ExeOnly,

    [Parameter(Mandatory=$false)]
    [switch]$NoAab
)

$ErrorActionPreference = "Stop"

# Resolve Workspace Root and Releases Base Directory (sibling folder outside the git repo)
$WorkspaceRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$BaseReleasesDir = Join-Path (Split-Path $WorkspaceRoot -Parent) "Releases"

# Determine target folder name
if ([string]::IsNullOrWhiteSpace($FolderName)) {
    if (-not [string]::IsNullOrWhiteSpace($ReleaseName)) {
        $FolderName = $ReleaseName
    } else {
        $timestamp = Get-Date -Format "yyyy.MM.dd"
        $inputName = Read-Host "Enter release folder name / version (e.g. 1.6.2, v1.6.2, $timestamp)"
        if ([string]::IsNullOrWhiteSpace($inputName)) {
            $FolderName = $timestamp
        } else {
            $FolderName = $inputName.Trim()
        }
    }
}

# Clean folder name (remove invalid filename characters)
[System.IO.Path]::GetInvalidFileNameChars() | ForEach-Object { $FolderName = $FolderName.Replace($_, "_") }
$FolderName = $FolderName.Trim()
if ([string]::IsNullOrWhiteSpace($FolderName)) {
    $FolderName = "1.6.1"
}

# Automatically sync build version into package.json, tauri.conf.json, Cargo.toml, and Android tauri.properties
$verMatch = [regex]::Match($FolderName, '\d+\.\d+\.\d+(\-[0-9A-Za-z\.-]+)?')
if ($verMatch.Success) {
    $matchedVer = $verMatch.Value
    Write-Host "Syncing app configuration to version $matchedVer..." -ForegroundColor Cyan
    & node (Join-Path $WorkspaceRoot "scripts\bump_version.js") $matchedVer
    if ($LASTEXITCODE -ne 0) {
        throw "Version bump script failed with exit code $LASTEXITCODE"
    }
}

# Create output directories
$TargetReleaseDir = Join-Path $BaseReleasesDir $FolderName
$GitHubReleaseDir = Join-Path $TargetReleaseDir "GitHub"
$StoreReleaseDir = Join-Path $TargetReleaseDir "Store"
$BaseStoreDir = Join-Path $BaseReleasesDir "Store"

$buildDirect = $Channel -in @("all", "direct")
$buildMsStore = $Channel -in @("all", "store", "msstore")
$buildPlayStore = $Channel -in @("all", "store", "playstore")
$buildExe = -not $ApkOnly
$buildApk = -not $ExeOnly

if (-not (Test-Path $TargetReleaseDir)) {
    New-Item -ItemType Directory -Path $TargetReleaseDir -Force | Out-Null
}
if ($buildDirect -and -not (Test-Path $GitHubReleaseDir)) {
    New-Item -ItemType Directory -Path $GitHubReleaseDir -Force | Out-Null
}
if (($buildMsStore -or $buildPlayStore) -and -not (Test-Path $StoreReleaseDir)) {
    New-Item -ItemType Directory -Path $StoreReleaseDir -Force | Out-Null
}
if (($buildMsStore -or $buildPlayStore) -and -not (Test-Path $BaseStoreDir)) {
    New-Item -ItemType Directory -Path $BaseStoreDir -Force | Out-Null
}

function Invoke-WindowsBuild {
    param(
        [Parameter(Mandatory=$true)][string]$DistributionChannel,
        [Parameter(Mandatory=$true)][string]$SetupFileName,
        [Parameter(Mandatory=$true)][string]$StandaloneFileName,
        [Parameter(Mandatory=$true)][string]$DestDir,
        [Parameter(Mandatory=$true)][string]$BaseDestDir,
        [switch]$AlsoCopyToReleaseRoot
    )

    Write-Host "`nCompiling Windows Desktop Release ($DistributionChannel)..." -ForegroundColor Green
    $previousChannel = $env:VITE_DISTRIBUTION_CHANNEL
    Push-Location $WorkspaceRoot
    try {
        $env:VITE_DISTRIBUTION_CHANNEL = $DistributionChannel
        & pnpm tauri build
        if ($LASTEXITCODE -ne 0) {
            throw "Tauri Windows build ($DistributionChannel) failed with exit code $LASTEXITCODE"
        }

        $nsisFolder = Join-Path $WorkspaceRoot "src-tauri\target\release\bundle\nsis"
        $installerFound = $false
        if (Test-Path $nsisFolder) {
            $installer = Get-ChildItem -Path $nsisFolder -Filter "*.exe" | Sort-Object LastWriteTime -Descending | Select-Object -First 1
            if ($installer) {
                $targetSetupPath = Join-Path $DestDir $SetupFileName
                Copy-Item -Path $installer.FullName -Destination $targetSetupPath -Force
                Copy-Item -Path $installer.FullName -Destination (Join-Path $BaseDestDir $SetupFileName) -Force
                if ($AlsoCopyToReleaseRoot) {
                    Copy-Item -Path $installer.FullName -Destination (Join-Path $TargetReleaseDir $SetupFileName) -Force
                }
                $instSize = (Get-Item $targetSetupPath).Length / 1MB
                Write-Host (" -> Saved Windows Setup:      {0} ({1:N2} MB)" -f $targetSetupPath, $instSize) -ForegroundColor Cyan
                $installerFound = $true
            }
        }

        $standaloneExe = Join-Path $WorkspaceRoot "src-tauri\target\release\Oxide Deck.exe"
        if (-not (Test-Path $standaloneExe)) {
            $standaloneExe = Join-Path $WorkspaceRoot "src-tauri\target\release\oxide_deck.exe"
        }
        if (Test-Path $standaloneExe) {
            $targetExePath = Join-Path $DestDir $StandaloneFileName
            Copy-Item -Path $standaloneExe -Destination $targetExePath -Force
            Copy-Item -Path $standaloneExe -Destination (Join-Path $BaseDestDir $StandaloneFileName) -Force
            if ($AlsoCopyToReleaseRoot) {
                Copy-Item -Path $standaloneExe -Destination (Join-Path $TargetReleaseDir $StandaloneFileName) -Force
            }
            $exeSize = (Get-Item $targetExePath).Length / 1MB
            Write-Host (" -> Saved Windows Executable: {0} ({1:N2} MB)" -f $targetExePath, $exeSize) -ForegroundColor Cyan

            if (-not $installerFound) {
                Copy-Item -Path $standaloneExe -Destination (Join-Path $DestDir $SetupFileName) -Force
                Copy-Item -Path $standaloneExe -Destination (Join-Path $BaseDestDir $SetupFileName) -Force
                if ($AlsoCopyToReleaseRoot) {
                    Copy-Item -Path $standaloneExe -Destination (Join-Path $TargetReleaseDir $SetupFileName) -Force
                }
            }
        }
    }
    finally {
        if ($null -eq $previousChannel) {
            Remove-Item Env:VITE_DISTRIBUTION_CHANNEL -ErrorAction SilentlyContinue
        } else {
            $env:VITE_DISTRIBUTION_CHANNEL = $previousChannel
        }
        Pop-Location
    }
}

function Invoke-AndroidBuild {
    param(
        [Parameter(Mandatory=$true)][string]$DistributionChannel,
        [Parameter(Mandatory=$true)][string]$ApkFileName,
        [Parameter(Mandatory=$false)][string]$AabFileName = "",
        [Parameter(Mandatory=$true)][string]$DestDir,
        [Parameter(Mandatory=$true)][string]$BaseDestDir,
        [switch]$BuildAab,
        [switch]$AlsoCopyToReleaseRoot
    )

    Write-Host "`nCompiling Android Release APK ($DistributionChannel)..." -ForegroundColor Green
    $previousChannel = $env:VITE_DISTRIBUTION_CHANNEL
    Push-Location $WorkspaceRoot
    try {
        $env:VITE_DISTRIBUTION_CHANNEL = $DistributionChannel

        & pnpm tauri android build --apk
        if ($LASTEXITCODE -ne 0) {
            throw "Tauri Android APK build ($DistributionChannel) failed with exit code $LASTEXITCODE"
        }

        $apkSource = Join-Path $WorkspaceRoot "src-tauri\gen\android\app\build\outputs\apk\universal\release\app-universal-release.apk"
        if (-not (Test-Path $apkSource)) {
            $apkSourceObj = Get-ChildItem -Path (Join-Path $WorkspaceRoot "src-tauri\gen\android\app\build\outputs\apk") -Filter "*-release.apk" -Recurse | Sort-Object LastWriteTime -Descending | Select-Object -First 1
            if ($apkSourceObj) {
                $apkSource = $apkSourceObj.FullName
            }
        }

        if (Test-Path $apkSource) {
            $targetApkPath = Join-Path $DestDir $ApkFileName
            Copy-Item -Path $apkSource -Destination $targetApkPath -Force
            Copy-Item -Path $apkSource -Destination (Join-Path $BaseDestDir $ApkFileName) -Force
            if ($AlsoCopyToReleaseRoot) {
                Copy-Item -Path $apkSource -Destination (Join-Path $TargetReleaseDir $ApkFileName) -Force
            }
            $apkSize = (Get-Item $targetApkPath).Length / 1MB
            Write-Host (" -> Saved Android APK:        {0} ({1:N2} MB)" -f $targetApkPath, $apkSize) -ForegroundColor Cyan
        } else {
            Write-Warning "Could not locate output APK at $apkSource"
        }

        if ($BuildAab -and -not [string]::IsNullOrWhiteSpace($AabFileName)) {
            Write-Host "`nCompiling Android Release AAB ($DistributionChannel)..." -ForegroundColor Green
            & pnpm tauri android build --aab
            if ($LASTEXITCODE -ne 0) {
                throw "Tauri Android AAB build ($DistributionChannel) failed with exit code $LASTEXITCODE"
            }

            $aabSourceObj = Get-ChildItem -Path (Join-Path $WorkspaceRoot "src-tauri\gen\android\app\build\outputs\bundle") -Filter "*-release.aab" -Recurse -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
            if ($aabSourceObj -and (Test-Path $aabSourceObj.FullName)) {
                $targetAabPath = Join-Path $DestDir $AabFileName
                Copy-Item -Path $aabSourceObj.FullName -Destination $targetAabPath -Force
                Copy-Item -Path $aabSourceObj.FullName -Destination (Join-Path $BaseDestDir $AabFileName) -Force
                $aabSize = (Get-Item $targetAabPath).Length / 1MB
                Write-Host (" -> Saved Android AAB:        {0} ({1:N2} MB)" -f $targetAabPath, $aabSize) -ForegroundColor Cyan
            } else {
                Write-Warning "Could not locate output AAB under src-tauri\gen\android\app\build\outputs\bundle"
            }
        }
    }
    finally {
        if ($null -eq $previousChannel) {
            Remove-Item Env:VITE_DISTRIBUTION_CHANNEL -ErrorAction SilentlyContinue
        } else {
            $env:VITE_DISTRIBUTION_CHANNEL = $previousChannel
        }
        Pop-Location
    }
}

Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host "  Oxide Deck - Automated Production Release Builder" -ForegroundColor Cyan
Write-Host "  Channel Mode:     $Channel" -ForegroundColor Yellow
Write-Host "  Release Folder:   $FolderName" -ForegroundColor Yellow
Write-Host "  Destination Path: $TargetReleaseDir" -ForegroundColor Yellow
Write-Host "==========================================================" -ForegroundColor Cyan

# 1. GitHub / Direct Builds (EXE + APK)
if ($buildDirect) {
    if ($buildExe) {
        Invoke-WindowsBuild `
            -DistributionChannel "direct" `
            -SetupFileName "OxideDeck-$FolderName`_x64-windows-setup.exe" `
            -StandaloneFileName "OxideDeck-$FolderName`_x64-windows.exe" `
            -DestDir $GitHubReleaseDir `
            -BaseDestDir $BaseReleasesDir `
            -AlsoCopyToReleaseRoot
    }
    if ($buildApk) {
        Invoke-AndroidBuild `
            -DistributionChannel "direct" `
            -ApkFileName "OxideDeck-$FolderName-mobile-android.apk" `
            -DestDir $GitHubReleaseDir `
            -BaseDestDir $BaseReleasesDir `
            -AlsoCopyToReleaseRoot
    }
}

# 2. Store Builds (Microsoft Store EXE + Google Play APK & AAB)
if ($buildMsStore -and $buildExe) {
    Invoke-WindowsBuild `
        -DistributionChannel "msstore" `
        -SetupFileName "OxideDeck-$FolderName`_x64-msstore-setup.exe" `
        -StandaloneFileName "OxideDeck-$FolderName`_x64-msstore.exe" `
        -DestDir $StoreReleaseDir `
        -BaseDestDir $BaseStoreDir
}

if ($buildPlayStore -and $buildApk) {
    Invoke-AndroidBuild `
        -DistributionChannel "playstore" `
        -ApkFileName "OxideDeck-$FolderName-playstore.apk" `
        -AabFileName "OxideDeck-$FolderName-playstore.aab" `
        -DestDir $StoreReleaseDir `
        -BaseDestDir $BaseStoreDir `
        -BuildAab:(-not $NoAab)
}

Write-Host "`n==========================================================" -ForegroundColor Green
Write-Host "  Release Build Finished Successfully!" -ForegroundColor Green
Write-Host "  Location: $TargetReleaseDir" -ForegroundColor Yellow
Write-Host "==========================================================" -ForegroundColor Green
Get-ChildItem -Path $TargetReleaseDir -Recurse -File | Select-Object @{N="RelativePath";E={$_.FullName.Substring($TargetReleaseDir.Length + 1)}}, Length, LastWriteTime | Format-Table -AutoSize
