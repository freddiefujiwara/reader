import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

export default defineConfig({
  plugins: [vue()],
  base: '/reader/',
  test: {
    environment: 'jsdom',
    coverage: {
      provider: 'v8',
      reportsDirectory: './coverage',
      reporter: ['text', 'html'],
      include: ['src/**/*.{js,vue}'],
      all: true,
      // presence 方式 (src 全体を対象) への移行中。目標は全て 100 で、
      // ここは現時点で到達済みの水準 (lines/statements 96.77, branches 89.24,
      // functions 91.83) を下回らないための床 (ratchet)。
      // 残りは主に App.vue と lib/* の分岐。
      thresholds: {
        lines: 96,
        functions: 91,
        branches: 88,
        statements: 96
      }
    }
  }
});
