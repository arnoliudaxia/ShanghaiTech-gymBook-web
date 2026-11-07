import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  plugins: [vue()],
  server: {
    port: 5173,
    proxy: {
      // 保留浏览器 Origin / Host，后端按实际开发源校验 CSRF；不伪造 Origin。
      '/api': {
        target: 'http://localhost:8787',
        changeOrigin: false,
      },
    },
  },
})