@echo off
rem Keeps the dashboard on port 3000 running: starts it again whenever it stops.
cd /d "%~dp0..\web"
:loop
netstat -ano | findstr /r /c:":3000 .*LISTENING" >nul
if not errorlevel 1 (
  timeout /t 15 /nobreak >nul
  goto loop
)
echo [%date% %time%] Starting dashboard...
call pnpm exec next dev -p 3000
echo [%date% %time%] Dashboard stopped. Restarting in 5 seconds...
timeout /t 5 /nobreak >nul
goto loop
