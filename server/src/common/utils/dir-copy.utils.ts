import { copyFile, mkdir, open, readdir, unlink } from 'fs/promises';
import { join } from 'path';
import { pipeline } from 'stream/promises';

const COPY_FALLBACK_ERRNOS = new Set(['EPERM', 'ENOSYS', 'EOPNOTSUPP', 'ENOTSUP']);

function isCopyRefusalError(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  return typeof code === 'string' && COPY_FALLBACK_ERRNOS.has(code);
}

async function copyRegularFileWithFallback(sourcePath: string, destinationPath: string): Promise<void> {
  try {
    await copyFile(sourcePath, destinationPath);
    return;
  } catch (err) {
    if (!isCopyRefusalError(err)) throw err;
  }

  // Open source before destination so an unreadable source never truncates a target file.
  const srcHandle = await open(sourcePath, 'r');
  let dstHandle: Awaited<ReturnType<typeof open>> | null = null;
  let wroteDest = false;
  try {
    dstHandle = await open(destinationPath, 'w');
    wroteDest = true;
    await pipeline(srcHandle.createReadStream(), dstHandle.createWriteStream());
  } catch (streamErr) {
    if (wroteDest) {
      await unlink(destinationPath).catch(() => undefined);
    }
    throw streamErr;
  } finally {
    await dstHandle?.close().catch(() => undefined);
    await srcHandle.close().catch(() => undefined);
  }
}

/**
 * Recursively copies a directory tree, falling back to plain read/write streams whenever
 * `fs.copyFile` is refused by an ACL-backed NAS or FUSE mount (`EPERM`/`ENOSYS`/`EOPNOTSUPP`/`ENOTSUP`).
 * Symlinks are skipped rather than followed.
 */
export async function copyDirectoryWithFallback(sourceDir: string, targetDir: string): Promise<void> {
  await mkdir(targetDir, { recursive: true });
  const entries = await readdir(sourceDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const srcPath = join(sourceDir, entry.name);
    const dstPath = join(targetDir, entry.name);
    if (entry.isDirectory()) {
      await copyDirectoryWithFallback(srcPath, dstPath);
    } else if (entry.isFile()) {
      await copyRegularFileWithFallback(srcPath, dstPath);
    }
  }
}
