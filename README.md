# Smart-Mix / console-ai-hub

음향 콘솔을 기기 종류와 상관없이 다루기 위한 모노레포입니다.

## 구성

- `shared` — 콘솔 상태, 인터컴 메시지, 스타일 규칙 타입
- `engine` — 가상 콘솔, 기기별 연결기, 안전장치, 역할 기반 스타일 엔진, 인터컴 서버(43220), 화면 서버(43221)
- `ui` — 원격 제어 화면. 현장 간편, 전문가 세부, 기기·역할 설정 (React · Vite · Tailwind)
- `macos` — 맥 앱. 현장 엔진을 켜고 같은 화면을 보여 줌
- `ios` — 아이폰·아이패드 앱. 맥 현장 주소로 같은 화면에 접속

## 실행 (macOS · Windows 공통)

Node.js 20 이상과 pnpm이 필요합니다.

```bash
pnpm install
pnpm build
pnpm test
pnpm run test:stage1
```

화면을 보려면 아래 한 줄이면 됩니다.

```bash
pnpm run dev
```

브라우저에서 `http://localhost:43230`을 엽니다. 아이패드는 같은 와이파이에서 맥 주소와 43230 포트로 엽니다.

자세한 폴더 설명은 `전체구조안내서.md`를 보세요.
