import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { fileURLToPath } from 'node:url'
import { extname } from 'node:path'
import type { DEFAULT_WINDOWS } from '../../shared/duration.js'
import { missing, openProjectFile, OutsideProject } from '../paths.js'
import { selflog } from '../selflog.js'
import { Stream } from '../stream/index.js'

const webRoot = fileURLToPath(new URL('../../web/', import.meta.url)).replace(/[\\/]$/, '')
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.wasm': 'application/wasm',
}

async function staticFile(request: IncomingMessage, response: ServerResponse, path: string) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { Allow: 'GET, HEAD' }).end('不支持此请求方法')
    return
  }
  const file = path.slice(1) || 'index.html'
  let opened
  let entry = file
  try {
    opened = await openProjectFile(webRoot, file)
  } catch (error) {
    if (error instanceof OutsideProject) throw error
    if (extname(file)) throw error
    entry = 'index.html'
    opened = await openProjectFile(webRoot, entry)
  }
  const { handle, info } = opened
  response.writeHead(200, {
    'Content-Type': MIME[extname(entry)] ?? 'application/octet-stream',
    'Content-Length': info.size,
    'Cache-Control': entry.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    'X-Content-Type-Options': 'nosniff',
  })
  if (request.method === 'HEAD') {
    await handle.close()
    response.end()
  } else {
    const stream = handle.createReadStream()
    response.once('close', () => stream.destroy())
    stream.once('error', error => response.destroy(error))
    stream.pipe(response)
  }
}

export function createHttp(root: string, windows: typeof DEFAULT_WINDOWS, file?: string) {
  const stream = new Stream(root, windows, file)
  return createServer(async (request, response) => {
    const received = performance.now()
    const rawPath = (request.url ?? '/').split('?')[0]
    let path = rawPath
    if (path === '/api/stream' && request.method === 'GET') {
      stream.subscribe(response)
      return
    }
    response.once('finish', () => {
      const failed = response.statusCode >= 400
      selflog('http', failed ? 'WARN' : 'INFO',
        `${failed ? '请求失败' : '请求完成'} method=${request.method} path=${JSON.stringify(path).replace(/^"(\S*)"$/, '$1')} status=${response.statusCode} ms=${Math.round(performance.now() - received)}`)
    })
    try {
      path = decodeURIComponent(rawPath)
      if (!path.startsWith('/') || /[\\\0]/.test(path) || path.split('/').includes('..')) {
        throw new OutsideProject('路径无效')
      }
      if (path === '/api/stream') {
        response.writeHead(405, { Allow: 'GET' }).end('不支持此请求方法')
      } else if (path.startsWith('/api/')) {
        response.writeHead(404).end('接口不存在')
      } else {
        await staticFile(request, response, path)
      }
    } catch (error) {
      if (response.headersSent) {
        response.destroy()
        return
      }
      const status = error instanceof OutsideProject ? 403 : error instanceof URIError ? 400 : missing(error) ? 404 : 500
      response.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' })
      response.end(({ 403: '路径无效', 400: '请求地址无效', 404: '文件不存在', 500: '无法读取网页文件' })[status])
    }
  })
}
