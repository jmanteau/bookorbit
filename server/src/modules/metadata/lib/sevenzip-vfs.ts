import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { basename, dirname, join } from 'path';
import { createSevenZipTempId, getSevenZip } from '../../../common/sevenzip';

export type SevenZipInstance = Awaited<ReturnType<typeof getSevenZip>>;

/** Re-exported so the callers here keep one import; the helper itself is shared. */
export { createSevenZipTempId } from '../../../common/sevenzip';

export interface MountedSevenZipContext {
  sz: SevenZipInstance;
  archiveMountPath: string;
  outputMountPath: string;
  outputDir: string;
}

/**
 * Mounts the archive's parent directory and a private temp output directory into
 * the shared 7z-wasm instance via NODEFS so neither the archive nor its extracted
 * entries have to be buffered in RAM.
 */
export async function withMountedSevenZip<T>(absolutePath: string, prefix: string, run: (context: MountedSevenZipContext) => Promise<T>): Promise<T> {
  const sz = await getSevenZip();
  const outputDir = await mkdtemp(join(tmpdir(), `bookorbit-${prefix}-`));
  const mountId = createSevenZipTempId(prefix);
  const inputMount = `/${mountId}_input`;
  const outputMount = `/${mountId}_output`;
  let inputMounted = false;
  let outputMounted = false;

  try {
    sz.FS.mkdir(inputMount);
    sz.FS.mkdir(outputMount);
    sz.FS.mount(sz.FS.filesystems.NODEFS, { root: dirname(absolutePath) }, inputMount);
    inputMounted = true;
    sz.FS.mount(sz.FS.filesystems.NODEFS, { root: outputDir }, outputMount);
    outputMounted = true;

    return await run({
      sz,
      archiveMountPath: `${inputMount}/${basename(absolutePath)}`,
      outputMountPath: outputMount,
      outputDir,
    });
  } finally {
    if (outputMounted) {
      try {
        sz.FS.unmount(outputMount);
      } catch {
        // mount may already be torn down
      }
    }
    if (inputMounted) {
      try {
        sz.FS.unmount(inputMount);
      } catch {
        // mount may already be torn down
      }
    }
    try {
      sz.FS.rmdir(outputMount);
    } catch {
      // directory may not exist
    }
    try {
      sz.FS.rmdir(inputMount);
    } catch {
      // directory may not exist
    }
    await rm(outputDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export function cleanupSevenZipArtifacts(sevenZip: SevenZipInstance, archivePath: string, outDir: string): void {
  try {
    for (const fileName of sevenZip.FS.readdir(outDir).filter((f) => f !== '.' && f !== '..')) {
      sevenZip.FS.unlink(`${outDir}/${fileName}`);
    }
    sevenZip.FS.rmdir(outDir);
  } catch {
    // directory may not exist or may already be deleted
  }

  try {
    sevenZip.FS.unlink(archivePath);
  } catch {
    // archive may not exist or may already be deleted
  }
}
