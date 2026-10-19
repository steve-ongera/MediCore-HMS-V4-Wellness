@echo off
setlocal EnableExtensions
TITLE Medicore HMIS - Launcher
color 0A

set "BACKEND_PORT=8000"
set "FRONTEND_PORT=5174"
:: Remove --noreload while developing so Django restarts when code changes.
set "DJANGO_FLAGS=--noreload --skip-checks"

echo ========================================================
echo       STARTING Wellness Medicore HMIS SYSTEM...
echo ========================================================

cd /d "%~dp0backend"

if not exist "manage.py" (
    echo [ERROR] manage.py not found in %cd%
    echo Check that the backend folder is where this launcher expects it.
    pause
    exit /b 1
)

if not exist "venv\Scripts\activate.bat" (
    echo [ERROR] venv not found. Run install.bat again.
    pause
    exit /b 1
)

if not exist "%~dp0frontend\node_modules" (
    echo [ERROR] Frontend packages are missing. Run install.bat again.
    pause
    exit /b 1
)

:: Find this computer's address on the local network
set "LAN_IP="
for /f "usebackq delims=" %%i in (`powershell -NoProfile -Command "$r = Get-NetRoute -DestinationPrefix '0.0.0.0/0' | Sort-Object RouteMetric | Select-Object -First 1; (Get-NetIPAddress -AddressFamily IPv4 -InterfaceIndex $r.InterfaceIndex | Select-Object -First 1).IPAddress"`) do set "LAN_IP=%%i"

if "%LAN_IP%"=="" (
    set "LAN_IP=localhost"
    echo [WARNING] No network connection found. Only this computer can use the system.
)

:: Start the backend, reachable from other devices
start "Medicore Backend (Django)" cmd /k "cd /d "%~dp0backend" && call venv\Scripts\activate.bat && python manage.py runserver 0.0.0.0:%BACKEND_PORT% %DJANGO_FLAGS%"

:: Start the frontend, reachable from other devices
start "Medicore Frontend (NPM)" cmd /k "cd /d "%~dp0frontend" && npm run dev -- --host 0.0.0.0 --port %FRONTEND_PORT% --strictPort"

:: Save the address so it can be shared with staff
> "%~dp0CONNECT_FROM_OTHER_DEVICES.txt" (
    echo Open this address in the browser on any phone, tablet or computer on the same Wi-Fi:
    echo.
    echo http://%LAN_IP%:%FRONTEND_PORT%
)

echo.
echo ========================================================
echo   Medicore HMIS is starting. Keep the two server windows open.
echo.
echo   On this computer:   http://localhost:%FRONTEND_PORT%
echo   On other devices:   http://%LAN_IP%:%FRONTEND_PORT%
echo.
echo   The address is also saved in CONNECT_FROM_OTHER_DEVICES.txt
echo ========================================================
echo.
echo Opening the app in your browser in a few seconds...
timeout /t 8 >nul
start "" "http://localhost:%FRONTEND_PORT%"

cd /d "%~dp0"