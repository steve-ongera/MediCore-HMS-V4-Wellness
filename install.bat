@echo off
setlocal EnableExtensions
TITLE Medicore HMIS - Installation Wizard
color 0B

set "BACKEND_PORT=8000"
set "FRONTEND_PORT=5174"

:: Administrator rights are needed to open the firewall for the other devices.
:: If we are not elevated, relaunch this file as administrator.
net session >nul 2>&1
if errorlevel 1 (
    echo Requesting administrator permission so other devices on your Wi-Fi can connect...
    powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
    exit /b
)

echo ========================================================
echo       INSTALLING Wellness Medicore HMIS SYSTEM PACKAGES
echo ========================================================
echo.

where python >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Python was not found on this computer.
    echo Please install Python 3.10+ from https://python.org
    echo and check "Add Python to PATH" during installation, then run this again.
    pause
    exit /b 1
)

where node >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Node.js was not found on this computer.
    echo Please install it from https://nodejs.org then run this again.
    pause
    exit /b 1
)

:: 1. Backend Installation
echo [1/5] Setting up Backend - Python and Django...
cd /d "%~dp0backend"

if not exist "venv" (
    echo Creating Python Virtual Environment...
    python -m venv venv
)

call venv\Scripts\activate.bat
python -m pip install --upgrade pip
if exist "requirements.txt" (
    pip install -r requirements.txt
) else (
    echo [ERROR] requirements.txt not found in the backend folder!
    pause
    exit /b 1
)

:: 2. Database tables
echo.
echo [2/5] Preparing the database...
if not exist ".env" (
    echo [WARNING] backend\.env was not found. The server will not start without it.
)
python manage.py migrate
if errorlevel 1 (
    echo [WARNING] Database setup reported a problem. Read the messages above.
)
call venv\Scripts\deactivate.bat

:: 3. Frontend Installation
echo.
echo [3/5] Setting up Frontend - Node.js and NPM...
cd /d "%~dp0frontend"

if exist "package.json" (
    call npm install
) else (
    echo [ERROR] package.json not found in the frontend folder!
    pause
    exit /b 1
)

:: 4. Firewall - let other devices on the same network reach this computer
echo.
echo [4/5] Allowing other devices on the same Wi-Fi to connect...
netsh advfirewall firewall delete rule name="Medicore HMIS Backend" >nul 2>&1
netsh advfirewall firewall delete rule name="Medicore HMIS Frontend" >nul 2>&1
netsh advfirewall firewall add rule name="Medicore HMIS Backend" dir=in action=allow protocol=TCP localport=%BACKEND_PORT% remoteip=localsubnet profile=any >nul
netsh advfirewall firewall add rule name="Medicore HMIS Frontend" dir=in action=allow protocol=TCP localport=%FRONTEND_PORT% remoteip=localsubnet profile=any >nul
if errorlevel 1 (
    echo [WARNING] Could not add the firewall rules. Other devices may not be able to connect.
) else (
    echo Firewall opened for ports %BACKEND_PORT% and %FRONTEND_PORT%, local network only.
)

:: 5. Desktop shortcut (portable - works no matter where this folder lives)
echo.
echo [5/5] Creating Desktop Shortcut...
> "%TEMP%\medicore_shortcut.ps1" (
    echo $s = New-Object -ComObject WScript.Shell
    echo $lnk = $s.CreateShortcut^("$env:USERPROFILE\Desktop\Medicore HMIS.lnk"^)
    echo $lnk.TargetPath = "%~dp0start.bat"
    echo $lnk.WorkingDirectory = "%~dp0"
    echo $lnk.Description = "Launch Medicore HMIS System"
    echo $lnk.IconLocation = "shell32.dll,22"
    echo $lnk.Save^(^)
)
powershell -NoProfile -ExecutionPolicy Bypass -File "%TEMP%\medicore_shortcut.ps1"
del "%TEMP%\medicore_shortcut.ps1" >nul 2>nul

cd /d "%~dp0"
echo.
echo ========================================================
echo      INSTALLATION COMPLETE SUCCESSFULLY!
echo      A "Medicore HMIS" icon was added to the Desktop.
echo.
echo      Run start.bat on THIS computer, the server.
echo      Other devices then open the address that start.bat shows.
echo ========================================================
pause