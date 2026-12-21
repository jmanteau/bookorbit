import { lstat, mkdtemp, readFile, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { extname, join } from 'path';
import { createExtractorFromFile, UnrarError } from 'node-unrar-js';
import { compareArchiveEntryNames, isArchiveImageFile, isHiddenArchivePath } from './archive-image-utils';

const MAX_COMIC_COVER_BYTES = 32 * 1024 * 1024;

export async function extractCbrCover(absolutePath: string): Promise<Buffer | null> {
  let tempDir: string | null = null;

  try {
    // First pass: list headers directly from disk to find the first image, sorted naturally.
    const listExtractor = await createExtractorFromFile({ filepath: absolutePath });
    const { fileHeaders } = listExtractor.getFileList();
    const images: { name: string }[] = [];
    try {
      for (const h of fileHeaders) {
        if (!h.flags.directory && isArchiveImageFile(h.name) && !isHiddenArchivePath(h.name)) {
          images.push(h);
        }
      }
    } catch (err) {
      // Some RAR 1.5 archives throw ERAR_BAD_DATA at the end-of-archive marker
      // instead of ERAR_END_ARCHIVE. Accept partial results if we have images.
      if (!(err instanceof UnrarError) || images.length === 0) throw err;
    }
    images.sort((a, b) => compareArchiveEntryNames(a.name, b.name));

    if (images.length === 0) return null;
    const firstName = images[0].name;

    tempDir = await mkdtemp(join(tmpdir(), 'bookorbit-cbr-cover-'));
    const extractedName = `cover${extname(firstName)}`;

    // Second pass: pass an array so the extractor stops after the first match
    // and never hits the malformed end-of-archive marker in some RAR 1.5 files.
    const extractExtractor = await createExtractorFromFile({
      filepath: absolutePath,
      targetPath: tempDir,
      filenameTransform: () => extractedName,
    });
    const { files } = extractExtractor.extract({ files: [firstName] });
    let found = false;
    for (const file of files) {
      if (!file.fileHeader.flags.directory) found = true;
    }

    if (!found) return null;
    const extractedPath = join(tempDir, extractedName);
    const info = await lstat(extractedPath).catch(() => null);
    if (!info || !info.isFile() || info.size > MAX_COMIC_COVER_BYTES) return null;
    return await readFile(extractedPath);
  } catch {
    return null;
  } finally {
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}
