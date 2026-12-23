// Builds the phone preview: the whole app in one HTML file, with a stand-in
// server inside it. See src/demo/server.ts.
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { viteSingleFile } from 'vite-plugin-singlefile'

export default defineConfig({
  plugins: [react(), viteSingleFile()],
  publicDir: false,
  build: { outDir: 'dist-demo', rollupOptions: { input: 'demo.html' } },
})
