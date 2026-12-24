/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 */

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import './index.css';

const boot = document.getElementById('boot');
if (boot) boot.remove();

const root = document.getElementById('root');
if (!root) {
  throw new Error('화면을 붙일 자리가 없습니다');
}

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
