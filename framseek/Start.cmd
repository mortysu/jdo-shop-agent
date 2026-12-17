@echo off
cd /d "%~dp0"
node --use-system-ca --use-env-proxy server.mts --open
if errorlevel 1 pause
