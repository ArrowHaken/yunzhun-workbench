import fs from 'node:fs';
import { join, dirname, resolve, normalize } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

/**
 * 私有原件落盘存储管理器（严格执行：先 fsync 落盘，再 COMMIT 数据库引用；
 * 无引用孤儿文件仅回收创建满 24 小时以上的记录，避免与在线热备竞态）。
 */
export function createPrivateFileStore(storageRoot) {
  const root = resolve(storageRoot);
  fs.mkdirSync(root, { mode: 0o700, recursive: true });

  function safePath(relPath) {
    const target = normalize(join(root, relPath));
    if (!target.startsWith(root)) throw new Error('非法的文件存储路径');
    return target;
  }

  function writeBytesSync(category, fileKey, bytes) {
    if (!Buffer.isBuffer(bytes)) bytes = Buffer.from(bytes);
    const id = randomUUID();
    const month = new Date().toISOString().slice(0, 7);
    const safeCat = String(category).replace(/[^a-z0-9_-]/gi, '_');
    const safeName = `${id}-${String(fileKey).replace(/[^a-zA-Z0-9._-]/g, '_').slice(-64)}`;
    const relPath = `${safeCat}/${month}/${safeName}`;
    const fullPath = safePath(relPath);
    fs.mkdirSync(dirname(fullPath), { mode: 0o700, recursive: true });

    const tmpPath = `${fullPath}.${randomUUID()}.tmp`;
    const fd = fs.openSync(tmpPath, 'wx', 0o600);
    try {
      fs.writeFileSync(fd, bytes);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmpPath, fullPath);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    return { id, relPath, sizeBytes: bytes.length, sha256 };
  }

  function readBytesSync(relPath) {
    const fullPath = safePath(relPath);
    return fs.readFileSync(fullPath);
  }

  function existsSync(relPath) {
    try {
      return fs.existsSync(safePath(relPath));
    } catch {
      return false;
    }
  }

  function removeFileQuietly(relPath) {
    try {
      fs.rmSync(safePath(relPath), { force: true });
    } catch {}
  }

  return {
    root,
    writeBytesSync,
    readBytesSync,
    existsSync,
    removeFileQuietly,
  };
}
