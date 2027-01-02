# Smart-Mix (console-ai-hub) — 에이전트 안내

## 포트

- 원본은 `/Users/anyplan/Dev/포트배정.md` 입니다.
- 이 앱 대역은 **43200–43299** 입니다. 여는 번호: 현장 화면 43200, 소켓 43220·43221·43222, 조명 OSC 43223, 개발 화면 43230, 가상 Ui24R 43280, 가상 Si Performer 43281.
- 다른 앱 번호를 쓰지 않습니다. 믹서 장비 번호는 바깥 장비의 번호입니다.
- 3000·5173·8080·9000처럼 다른 회사 앱이 흔히 쓰는 번호와, 다른 우리 앱 번호는 쓰지 않습니다.

음향 콘솔 AI 허브 모노레포입니다. `shared` + `engine` + `ui` + 맥 앱(`macos`) + 아이폰·아이패드 앱(`ios`).
작업 폴더: 맥미니 `/Users/anyplan/Dev/Smart-Mix`. GitHub: `anyplan75/Smart-Mix`.

## 먼저 읽을 것

- `전체구조안내서.md` — 폴더·타입·비밀 이름·주의사항의 원본.
- `.cursor/rules/app-protection.mdc` — 전역 앱 보호·서버 분리 절대 규칙.

## 실행·검사 (Node.js 20+, pnpm)

```bash
pnpm install
pnpm build
pnpm typecheck
pnpm test
pnpm run test:stage1
pnpm run test:stage3
pnpm run test:stage4
pnpm run test:stage6
pnpm run test:stage7
pnpm run dev
pnpm run dev:engine
pnpm run dev:ui
```

화면을 보려면 `pnpm run dev` 한 번이면 됩니다. 엔진 화면 서버는 43221, 화면 개발 서버는 43230입니다.
현장에서는 `Start-ConsoleHub.command`(맥) 또는 `Start-ConsoleHub.bat`(윈도우)를 더블클릭합니다. 빌드된 화면은 `http://127.0.0.1:43200`입니다. 맥 앱 `Smart Mix`는 앱 안의 엔진을 켜고 이 화면을 엽니다. 프로젝트 폴더나 다른 맥 주소를 넣지 않습니다. 아이폰·아이패드 앱은 설정 화면에 나온 내부망 주소를 넣으면 같은 현장 화면으로 접속합니다. 사파리 홈 화면 추가도 됩니다.

macOS와 Windows에서 같은 명령을 씁니다. OS 전용 셸 명령(`rm`, `cp` 등)을 스크립트에 넣지 않습니다.

## 꼭 지킬 것

- 비밀 값은 코드에 넣지 않습니다. 자연어 분석 열쇠 이름은 `GEMINI_API_KEY`이고, 값은 환경 변수에만 둡니다.
- `engine`이 핵심 제어·분석, `ui`는 화면만. 가상 콘솔·연결기·안전장치·스타일 엔진·인터컴 서버·화면용 서버와 현장 간편·설정 화면이 있습니다.
- 콘솔 값을 바꾼 뒤에는 반드시 다시 읽어 확인합니다.
- `node_modules/`·`dist/`·`EXE/`는 커밋하지 않습니다.
- 전역 앱 보호·서버 분리·배포 보안은 `.cursor/rules/app-protection.mdc`(Grok Build Master Rules)를 절대 규칙으로 따른다.

## 작업 방식

- 시작: 이 파일 → `작업인계.md` → `작업일지.md` 맨 위. `전체구조안내서.md`는 필요한 절만.
- 코딩은 `/Users/anyplan/Dev/Smart-Mix`에서만 합니다. Dev 루트에서 하지 않습니다.
- 구조가 바뀌면 `전체구조안내서.md`·인계·일지를 같이 고칩니다.

## 비밀 열쇠 위치와 제미나이 키 교체

- API 키는 맥미니 Dev 폴더의 `/Users/anyplan/Dev/.pass` 파일에 들어 있습니다.
- 키 값은 코드·문서·채팅·로그·깃허브에 적지 않습니다. 필요할 때만 그 파일에서 읽어 이 프로젝트의 비밀 파일(`.env`, `.env.local`, 비밀암호 파일 등)에 넣습니다.
- 기존 제미나이(Gemini) API 키가 바뀌었습니다. 이 프로젝트가 `GEMINI_API_KEY` 또는 제미나이를 쓰면, 예전 키를 그대로 두지 말고 `.pass`의 새 제미나이 키로 교체합니다.
- 클라우드 비밀 저장소(Firebase Secret 등)에 제미나이 키가 있으면 거기도 새 키로 바꿉니다.
