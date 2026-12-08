import { constants, type Stats } from 'node:fs'
import { lstat, readlink, realpath, stat, open } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'

export class OutsideProject extends Error {}
export const missing = (error: unknown) => ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException)?.code ?? '')

function inside(root: string, path: string) {
  const fromRoot = relative(root, path)
  if (fromRoot === '..' || fromRoot.startsWith('..' + sep) || isAbsolute(fromRoot)) {
    throw new OutsideProject('真实路径位于项目外')
  }
  return path
}

export async function projectPath(root: string, reference: string): Promise<string> {
  if (isAbsolute(reference)) throw new OutsideProject('路径必须相对项目根目录')
  const unresolved = root + sep + reference
  inside(root, resolve(unresolved))
  try {
    return inside(root, await realpath(unresolved))
  } catch (error) {
    if (!missing(error)) throw error
  }

  // Follow dangling links too, so missing targets outside the project are errors.
  let folder = root
  let segments = reference.split(sep)
  for (let depth = 0; depth < 40; depth++) {
    let redirected = false
    for (const [index, segment] of segments.entries()) {
      const next = inside(root, resolve(folder, segment))
      try {
        if ((await lstat(next)).isSymbolicLink()) {
          const target = inside(root, resolve(folder, await readlink(next)))
          segments = [...relative(root, target).split(sep), ...segments.slice(index + 1)]
          folder = root
          redirected = true
          break
        }
      } catch (error) {
        if (!missing(error)) throw error
        return inside(root, resolve(next, ...segments.slice(index + 1)))
      }
      folder = next
    }
    if (!redirected) return folder
  }
  throw new Error('符号链接层级过多')
}

export function requireReadable(info: Stats, directory = false) {
  if (!(info.mode & 0o444) || (directory && !(info.mode & 0o111))) {
    throw new Error('没有读取权限')
  }
}

export async function openProjectFile(root: string, reference: string) {
  const path = await projectPath(root, reference)
  const previous = await stat(path)
  if (!previous.isFile()) throw new Error('路径不是普通文件')
  requireReadable(previous)
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await handle.stat()
    if (info.ino !== previous.ino || info.dev !== previous.dev || await projectPath(root, reference) !== path) {
      throw new Error('文件在打开时发生变化')
    }
    return { handle, info }
  } catch (error) {
    await handle.close()
    throw error
  }
}

export async function readProjectText(root: string, reference: string) {
  const { handle } = await openProjectFile(root, reference)
  try {
    return await handle.readFile('utf8')
  } finally {
    await handle.close()
  }
}
