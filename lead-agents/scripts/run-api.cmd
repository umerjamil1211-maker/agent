@echo off
rem Keeps the API on port 4000 running: starts it again whenever it stops.
cd /d "%~dp0..\server"
:loop
netstat -ano | findstr /r /c:":4000 .*LISTENING" >nul
if not errorlevel 1 (
  rem Already running (for example from pnpm dev): check again later.
  timeout /t 15 /nobreak >nul
  goto loop
)
echo [%date% %time%] Starting API...
call pnpm exec tsx src/index.ts
echo [%date% %time%] API stopped. Restarting in 5 seconds...
timeout /t 5 /nobreak >nul
goto loop
