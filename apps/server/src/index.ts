import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { buildApp } from './app.js'
import { loadConfig } from './qoder/config.js'

async function main(): Promise<void> {
  const config = loadConfig()
  if (!config.webDist) {
    const here = path.dirname(fileURLToPath(import.meta.url))
    const candidate = path.resolve(here, '../../web/dist')
    config.webDist = candidate
  }
  const app = buildApp({ config })
  await app.listen({ host: config.host, port: config.port })
  console.log(`qoder2api ${config.version} 已启动：http://${config.host === '0.0.0.0' ? '127.0.0.1' : config.host}:${config.port}`)
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
})
