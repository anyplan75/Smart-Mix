@echo off
rem 윈도우에서 이 파일을 더블클릭하면 현장 엔진을 켜고 브라우저를 엽니다.
rem Node와 의존성이 이미 설치된 이 프로젝트 폴더에서 동작합니다.
rem 비밀 열쇠는 이 파일에 넣지 않습니다.

setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js가 없습니다. Node.js 20 이상을 설치한 뒤 다시 실행하세요.
  pause
  exit /b 1
)

where pnpm >nul 2>nul
if errorlevel 1 (
  echo pnpm이 없습니다. 의존성을 설치한 뒤 다시 실행하세요.
  pause
  exit /b 1
)

echo 현장 화면을 준비합니다. 빌드가 끝나면 브라우저가 열립니다.
call pnpm build
if errorlevel 1 (
  echo 빌드에 실패했습니다.
  pause
  exit /b 1
)

node engine\dist\watchdog.js
echo 현장 엔진이 종료되었습니다.
pause
