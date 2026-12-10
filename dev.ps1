# Runs the server (http://localhost:8000) and the web app (http://localhost:3000)
# in one terminal. Ctrl+C stops both. Installs dependencies on the first run.

$ErrorActionPreference = 'Stop'
$serverDir = Join-Path $PSScriptRoot 'server'
$webDir = Join-Path $PSScriptRoot 'web'
$fastapi = Join-Path $serverDir '.venv\Scripts\fastapi.exe'

if (-not (Test-Path $fastapi)) {
    py -3.14 -m venv (Join-Path $serverDir '.venv')
    & (Join-Path $serverDir '.venv\Scripts\python.exe') -m pip install -r (Join-Path $serverDir 'requirements.txt')
    if ($LASTEXITCODE -ne 0) { throw 'Installing server dependencies failed.' }
}

if (-not (Test-Path (Join-Path $webDir 'node_modules'))) {
    npm.cmd install --prefix $webDir
    if ($LASTEXITCODE -ne 0) { throw 'Installing web dependencies failed.' }
}

$server = Start-Process $fastapi -ArgumentList 'dev', 'main.py' -WorkingDirectory $serverDir -NoNewWindow -PassThru

try {
    Push-Location $webDir
    npm.cmd run dev
}
finally {
    Pop-Location
    # /T also stops the reloader's child processes, which would keep port 8000 busy.
    if (-not $server.HasExited) { taskkill /PID $server.Id /T /F | Out-Null }
}
