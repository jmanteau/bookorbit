import { lstat, readdir, readFile } from 'fs/promises';
import { join } from 'path';
import { compareArchiveEntryNames, isArchiveImageFile, isHiddenArchivePath } from './archive-image-utils';
import { withMountedSevenZip } from './sevenzip-vfs';

const MAX_COMIC_COVER_BYTES = 32 * 1024 * 1024;

export async function extractCb7Cover(absolutePath: string): Promise<Buffer | null> {
  try {
    return await withMountedSevenZip(absolutePath, 'cover', async ({ sz, archiveMountPath, outputMountPath, outputDir }) => {
      sz.callMain(['e', archiveMountPath, `-o${outputMountPath}`, '-y']);

      const files = (await readdir(outputDir))
        .filter((f) => f !== '.' && f !== '..' && isArchiveImageFile(f) && !isHiddenArchivePath(f))
        .sort(compareArchiveEntryNames);

      for (const file of files) {
        const candidate = join(outputDir, file);
        const info = await lstat(candidate).catch(() => null);
        if (!info || !info.isFile() || info.size > MAX_COMIC_COVER_BYTES) continue;
        return await readFile(candidate);
      }

      return null;
    });
  } catch {
    return null;
  }
}
