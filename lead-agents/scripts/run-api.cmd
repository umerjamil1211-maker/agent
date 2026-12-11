@echo off
rem Keeps the API on port 4000 running: starts it again whenever it stops.
rem Output also goes to api.log in the lead-agents folder, so a crash can be traced afterwards.
cd /d "%~dp0..\server"
set "LOG=%~dp0..\api.log"
:loop
netstat -ano | findstr /r /c:":4000 .*LISTENING" >nul
if not errorlevel 1 (
  rem Already running (for example from pnpm dev): check again later.
  timeout /t 15 /nobreak >nul
  goto loop
)
echo [%date% %time%] Starting API...
echo [%date% %time%] Starting API...>> "%LOG%"
call pnpm exec tsx src/index.ts >> "%LOG%" 2>&1
set "CODE=%errorlevel%"
echo [%date% %time%] API stopped, exit code %CODE%. Restarting in 5 seconds...
echo [%date% %time%] API stopped, exit code %CODE%. Restarting in 5 seconds...>> "%LOG%"
timeout /t 5 /nobreak >nul
goto loop
