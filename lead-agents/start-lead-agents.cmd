@echo off
rem Starts MacWill Lead Agents: Postgres (Docker), the API (port 4000) and the dashboard (port 3000).
rem The API and dashboard windows restart their server if it stops. Safe to run twice:
rem a part that is already running is left alone.
title MacWill Lead Agents - starter
cd /d "%~dp0"

echo Waiting for Docker...
:docker
docker info >nul 2>&1
if errorlevel 1 (
  timeout /t 5 /nobreak >nul
  goto docker
)
docker compose up -d postgres

start "MacWill API (port 4000) - do not close" /min cmd /c "%~dp0scripts\run-api.cmd"
start "MacWill Dashboard (port 3000) - do not close" /min cmd /c "%~dp0scripts\run-web.cmd"

echo.
echo Started. Open http://localhost:3000 here, or http://THIS-PC-IP:3000 from another PC.
timeout /t 8 >nul
