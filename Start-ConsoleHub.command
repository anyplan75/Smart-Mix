#!/bin/bash
# 맥에서 이 파일을 더블클릭하면 현장 엔진을 켜고 브라우저를 엽니다.
# Node와 의존성이 이미 설치된 이 프로젝트 폴더에서 동작합니다.
# 비밀 열쇠는 이 파일에 넣지 않습니다.

cd "$(dirname "$0")" || exit 1
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$PATH"

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js가 없습니다. Node.js 20 이상을 설치한 뒤 다시 실행하세요."
  read -r _
  exit 1
fi

if ! command -v pnpm >/dev/null 2>&1; then
  echo "pnpm이 없습니다. 의존성을 설치한 뒤 다시 실행하세요."
  read -r _
  exit 1
fi

echo "현장 화면을 준비합니다. 빌드가 끝나면 브라우저가 열립니다."
if ! pnpm build; then
  echo "빌드에 실패했습니다."
  read -r _
  exit 1
fi

node engine/dist/watchdog.js
status=$?
echo "현장 엔진이 종료되었습니다."
if [ -t 0 ]; then
  read -r _
fi
exit "$status"
