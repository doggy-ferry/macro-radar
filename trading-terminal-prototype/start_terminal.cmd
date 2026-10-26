@echo off
setlocal EnableExtensions
cd /d "%~dp0"

set "TERMINAL_PORT=4173"
set "TERMINAL_URL=http://127.0.0.1:%TERMINAL_PORT%"

if exist "..\.venv\Scripts\python.exe" (
  start "" /min powershell.exe -NoProfile -WindowStyle Hidden -Command "Start-Sleep -Milliseconds 800; Start-Process '%TERMINAL_URL%'"
  "..\.venv\Scripts\python.exe" server.py
  goto :eof
)

where py >nul 2>&1
if not errorlevel 1 (
  py -3 -c "import sys" >nul 2>&1
  if not errorlevel 1 (
    start "" /min powershell.exe -NoProfile -WindowStyle Hidden -Command "Start-Sleep -Milliseconds 800; Start-Process '%TERMINAL_URL%'"
    py -3 server.py
    goto :eof
  )
)

where python >nul 2>&1
if not errorlevel 1 (
  start "" /min powershell.exe -NoProfile -WindowStyle Hidden -Command "Start-Sleep -Milliseconds 800; Start-Process '%TERMINAL_URL%'"
  python server.py
  goto :eof
)

echo Python was not found. Open index.html directly in your browser.
pause
