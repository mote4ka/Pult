import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import pkg from './package.json' with { type: 'json' }

const { version } = pkg
const beta = process.env.PULT_BETA_BUILD
export default defineConfig({
  define: { 'import.meta.env.VITE_PULT_VERSION': JSON.stringify(beta ? `${version}-beta.${beta}` : version) },
  plugins: [react(), tailwindcss()],
  clearScreen: false,
  server: {
    host: '127.0.0.1',
    port: 1420,
    strictPort: true,
    watch: { ignored: ['**/src-tauri/**'] },
  },
  test: { setupFiles: ['./src/testLanguage.ts'], environment: 'jsdom', include: ['src/**/*.test.{ts,tsx}'] },
})
