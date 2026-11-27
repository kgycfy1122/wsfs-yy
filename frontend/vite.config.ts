import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import { fileURLToPath } from 'node:url'
import { defineConfig, loadEnv } from 'vite'

const projectRoot = fileURLToPath(new URL('..', import.meta.url))

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, projectRoot, '')

  return {
    envDir: projectRoot,
    plugins: [vue(), tailwindcss()],
    server: {
      proxy: {
        '/api': {
          target: `http://127.0.0.1:${env.API_PORT || '3000'}`,
          changeOrigin: true,
        },
      },
    },
  }
})
