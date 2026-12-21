import { constants } from 'fs';
import { copyFile, open, unlink, type FileHandle } from 'fs/promises';
import { pipeline } from 'stream/promises';

const COPY_FALLBACK_CODES = new Set(['EPERM', 'ENOSYS', 'EOPNOTSUPP', 'ENOTSUP']);

export interface CopyFileOptions {
  exclusive?: boolean;
}

function getErrorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error ? String((error as NodeJS.ErrnoException).code) : undefined;
}

/**
 * Copies a file using `fs.copyFile` on the fast path, falling back to a plain
 * read/write stream when kernel copy or attribute preservation fails on
 * ACL-backed or network filesystems (NFS, SMB/CIFS, ZFS bind mounts).
 */
export async function copyFileWithFallback(source: string, destination: string, options: CopyFileOptions = {}): Promise<void> {
  const exclusive = options.exclusive ?? false;
  try {
    await copyFile(source, destination, exclusive ? constants.COPYFILE_EXCL : 0);
    return;
  } catch (error) {
    const code = getErrorCode(error);
    if (!code || !COPY_FALLBACK_CODES.has(code)) {
      throw error;
    }
  }

  const sourceHandle = await open(source, 'r');
  let destinationHandle: FileHandle | null = null;
  try {
    destinationHandle = await open(destination, exclusive ? 'wx' : 'w');
    await pipeline(sourceHandle.createReadStream(), destinationHandle.createWriteStream());
  } catch (error) {
    await sourceHandle.close().catch(() => undefined);
    if (destinationHandle) {
      await destinationHandle.close().catch(() => undefined);
      await unlink(destination).catch(() => undefined);
    }
    throw error;
  }
}
