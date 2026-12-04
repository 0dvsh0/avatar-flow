@echo off
setlocal enabledelayedexpansion

echo [1/4] Installing workspace packages with pnpm...
call pnpm install
if errorlevel 1 exit /b 1

echo [2/4] Building BrowserBuddy Chrome Extension (apps\browser-buddy\dist)...
call pnpm --filter @avatar-flow/app-browser-buddy build
if errorlevel 1 exit /b 1

echo [3/4] Provisioning and verifying local open-source weights...
call pnpm --filter @avatar-flow/scripts exec tsx provision-models.ts
if errorlevel 1 exit /b 1

echo [4/4] Running license, steering, and banned-dependency compliance checks...
call pnpm --filter @avatar-flow/scripts compliance-check
if errorlevel 1 exit /b 1

echo.
echo Setup complete!
echo   1. Run `pnpm dev` to start the local CPU runtime (:8001) and Vite client (:5173).
echo   2. Open http://127.0.0.1:5173/ for App 1 (Valak Living Portrait Interviewer).
echo   3. Load apps\browser-buddy\dist\ in chrome://extensions (Developer mode) for App 2 (BrowserBuddy).
