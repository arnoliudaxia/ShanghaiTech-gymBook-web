import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

/**
 * 在同一目录完整写入临时文件后原子替换，避免崩溃留下半个 JSON。
 * 默认仅属主可读写；调用方不能把上游错误文本或凭据写进日志。
 */
export function writeJsonAtomic(file, value, { mode = 0o600 } = {}) {
  const directory = path.dirname(file)
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
  const temporary = path.join(directory, `.${path.basename(file)}.${randomUUID()}.tmp`)
  let descriptor
  try {
    descriptor = fs.openSync(temporary, 'wx', mode)
    fs.writeFileSync(descriptor, JSON.stringify(value), 'utf8')
    fs.fsyncSync(descriptor)
    fs.closeSync(descriptor)
    descriptor = undefined
    fs.renameSync(temporary, file)
    fs.chmodSync(file, mode)
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor)
    try { fs.unlinkSync(temporary) } catch (error) { if (error.code !== 'ENOENT') throw error }
  }
}
