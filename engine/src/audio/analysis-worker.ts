/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 소리 분석을 별도 작업 줄에서 합니다.
 * 화면이나 콘솔 제어가 분석 때문에 멈추지 않게 하려는 뼈대입니다.
 */

import { parentPort } from 'node:worker_threads';
import { bandEnergyDb, detectPitchHz } from './multitrack-analyzer.js';

interface AnalyzeRequest {
  samples: number[];
  sampleRate: number;
  lowHz: number;
  highHz: number;
}

parentPort?.on('message', (request: AnalyzeRequest) => {
  const samples = Float32Array.from(request.samples);
  parentPort?.postMessage({
    bandDb: bandEnergyDb(samples, request.sampleRate, request.lowHz, request.highHz),
    pitchHz: detectPitchHz(samples, request.sampleRate),
  });
});
