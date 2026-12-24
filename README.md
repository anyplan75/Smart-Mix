# Smart-Mix / console-ai-hub

음향 콘솔을 기기 종류와 상관없이 다루기 위한 모노레포입니다.

## 구성

- `shared` — 콘솔 상태, 인터컴 메시지, 스타일 규칙 타입
- `engine` — 가상 콘솔, 기기별 연결기, 안전장치, 인터컴 서버 (실제 믹서 없이 시험 가능)
- `ui` — 나중에 화면을 넣을 자리 (지금은 타입 연결만)

## 실행 (macOS · Windows 공통)

Node.js 20 이상과 pnpm이 필요합니다.

```bash
pnpm install
pnpm build
pnpm test
pnpm run test:stage1
```

자세한 폴더 설명은 `전체구조안내서.md`를 보세요.
