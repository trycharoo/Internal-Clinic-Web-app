import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    // Hostnames other than localhost and IP addresses are refused by default. When Compose publishes the dev server
    // beyond loopback (FRONTEND_BIND_HOST), accept any Host so a phone on the same network can load it.
    allowedHosts: (process.env.FRONTEND_BIND_HOST ?? '127.0.0.1') !== '127.0.0.1' ? true : undefined,
    proxy: { '/api': process.env.VITE_API_PROXY_TARGET || 'http://127.0.0.1:3000' },
  },
})
