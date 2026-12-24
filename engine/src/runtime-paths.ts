/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 엔진이 읽고 쓰는 위치를 고릅니다.
 * 맥 앱 안에서는 앱 묶음이 읽기 전용이라, 기록은 SMART_MIX_DATA에 둡니다.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** 컴파일된 엔진 폴더. dist의 부모입니다 */
export function engineRoot(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, '..');
}

/** 세션, 스타일, 인이어 설정을 두는 폴더 */
export function dataDir(): string {
  const custom = process.env.SMART_MIX_DATA?.trim();
  if (custom) return custom;
  return path.join(engineRoot(), 'data');
}

/** 현장 화면 파일 폴더 */
export function uiDistDir(): string {
  const custom = process.env.SMART_MIX_UI_DIST?.trim();
  if (custom) return custom;
  return path.resolve(engineRoot(), '..', 'ui', 'dist');
}

/** 엔진 기록 폴더 */
export function logDir(): string {
  return path.join(dataDir(), 'logs');
}
