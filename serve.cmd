@echo off
rem Serves the app to this computer and to phones and PCs on the network, over HTTPS so
rem Bluetooth works there (see app/README.md, "From other devices on your network").
rem Double-click it, or run "serve local" for http://localhost:8080 on this computer only.
setlocal
cd /d "%~dp0app" || exit /b 1

if /i "%~1"=="local" (
	node serve.js
	exit /b
)

rem The certificate is made once; devices that trusted its CA keep working.
if not exist "..\certs\server.crt" (
	call npm run cert || exit /b 1
)
call npm run serve:lan
