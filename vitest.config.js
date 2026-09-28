import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  test: {
    globals: true,
    include: ['src/__tests__/**/*.test.{js,jsx}'],
    exclude: ['**/node_modules/**', '**/dist/**', '**/._*'],
  },
});
