import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import fs from 'node:fs'
import path from 'node:path'

// https://vite.dev/config/
function readEnvValue(filePath: string, key: string): string | null {
  if (!fs.existsSync(filePath)) return null
  const raw = fs.readFileSync(filePath, 'utf8')
  const lines = raw.split(/\r?\n/g)
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const idx = trimmed.indexOf('=')
    if (idx <= 0) continue
    const k = trimmed.slice(0, idx).trim()
    if (k !== key) continue
    let v = trimmed.slice(idx + 1).trim()
    if (
      (v.startsWith('"') && v.endsWith('"') && v.length >= 2) ||
      (v.startsWith("'") && v.endsWith("'") && v.length >= 2)
    ) {
      v = v.slice(1, -1)
    }
    return v
  }
  return null
}

function readFrontendDefaultApiBase(): string {
  const serverEnv = path.resolve(__dirname, '../server/.env')
  const serverEnvExample = path.resolve(__dirname, '../server/.env.example')
  const fromEnv = readEnvValue(serverEnv, 'FRONTEND_DEFAULT_API_BASE')
  if (fromEnv) return fromEnv
  const fromExample = readEnvValue(serverEnvExample, 'FRONTEND_DEFAULT_API_BASE')
  if (fromExample) return fromExample
  return 'http://localhost:3004'
}

export default defineConfig(() => {
  const defaultApiBase = readFrontendDefaultApiBase()
  return {
    plugins: [react()],
    server: {
      host: '0.0.0.0',
      port: 5173,
    },
    define: {
      __DEFAULT_API_BASE__: JSON.stringify(defaultApiBase),
    },
  }
})
