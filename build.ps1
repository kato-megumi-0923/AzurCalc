$ErrorActionPreference = 'Stop'
$projectPath = $PSScriptRoot
Push-Location -LiteralPath $projectPath
try {
    $arch = go env GOARCH
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    $outputPath = Join-Path $projectPath 'build/AzurCalc.exe'
    $compiledPath = Join-Path $projectPath "build/mygo/windows-$arch/AzurCalc.exe"
    Get-Process -Name AzurCalc,HomesteadCalc -ErrorAction SilentlyContinue |
        Where-Object { $_.Path -in @($outputPath, $compiledPath) } |
        ForEach-Object {
            Stop-Process -InputObject $_ -Force
            $_.WaitForExit()
        }
    go tool mygo build -platform "windows/$arch" -skip-installer
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    Copy-Item -LiteralPath $compiledPath -Destination $outputPath -Force
    Write-Host "Build succeeded: $outputPath"
}
finally {
    Pop-Location
}
