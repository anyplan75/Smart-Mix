import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// 측정용 빌드(--mode profile): React Profiler가 실제로 기록하는 react-dom 판으로 dist-profile에 만듭니다
export default defineConfig(({ mode }) => ({
  plugins: [react(), tailwindcss()],
  server: {
    host: true,
    port: 43230,
    strictPort: true,
  },
  preview: {
    host: true,
    port: 43230,
    strictPort: true,
  },
  resolve: mode === 'profile' ? { alias: [{ find: /^react-dom\/client$/, replacement: 'react-dom/profiling' }] } : {},
  build: {
    sourcemap: false,
    minify: true,
    ...(mode === 'profile' ? { outDir: 'dist-profile' } : {}),
  },
}));
