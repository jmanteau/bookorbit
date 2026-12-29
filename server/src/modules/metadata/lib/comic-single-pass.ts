import { lstat, mkdtemp, readdir, readFile, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { extname, join } from 'path';
import { createExtractorFromFile, UnrarError } from 'node-unrar-js';

import { extractCbzZipEntry, isSupportedCbzZipCompression, readCbzZipIndex } from '../../../common/cbz-zip-reader';
import { compareArchiveEntryNames, isArchiveImageFile, isHiddenArchivePath } from './archive-image-utils';
import { parseComicBookInfoJson, parseComicInfoXml, type ParsedCbzMetadata } from './cbz-metadata';
import { withMountedSevenZip } from './sevenzip-vfs';

const MAX_COMIC_INFO_BYTES = 8 * 1024 * 1024;
const MAX_COMIC_COVER_BYTES = 32 * 1024 * 1024;

export interface ComicMetadataAndCover {
  metadata: ParsedCbzMetadata | null;
  cover: Buffer | null;
}

/**
 * Extracts CBZ metadata and (optionally) cover from a single ZIP central directory index read.
 */
export async function extractCbzMetadataAndCover(absolutePath: string, includeCover = true): Promise<ComicMetadataAndCover> {
  try {
    const index = await readCbzZipIndex(absolutePath);
    if (!index) return { metadata: null, cover: null };

    let metadata: ParsedCbzMetadata | null = null;
    const comicInfoEntry = index.entries.find((entry) => entry.name.toLowerCase() === 'comicinfo.xml' && isSupportedCbzZipCompression(entry));
    if (comicInfoEntry) {
      const comicInfoBuf = await extractCbzZipEntry(absolutePath, comicInfoEntry, MAX_COMIC_INFO_BYTES).catch(() => null);
      if (comicInfoBuf) {
        metadata = parseComicInfoXml(comicInfoBuf);
      }
    }
    if (!metadata && index.comment) {
      metadata = parseComicBookInfoJson(index.comment);
    }

    let cover: Buffer | null = null;
    if (includeCover) {
      const images = index.entries
        .filter(
          (entry) =>
            !entry.name.endsWith('/') && !isHiddenArchivePath(entry.name) && isArchiveImageFile(entry.name) && isSupportedCbzZipCompression(entry),
        )
        .sort((a, b) => compareArchiveEntryNames(a.name, b.name));

      for (const image of images) {
        try {
          const extracted = await extractCbzZipEntry(absolutePath, image, MAX_COMIC_COVER_BYTES);
          if (extracted) {
            cover = extracted;
            break;
          }
        } catch {
          continue;
        }
      }
    }

    return { metadata, cover };
  } catch {
    return { metadata: null, cover: null };
  }
}

/**
 * Extracts CBR metadata and (optionally) cover from disk without opening the archive separately
 * for metadata and cover.
 */
export async function extractCbrMetadataAndCover(absolutePath: string, includeCover = true): Promise<ComicMetadataAndCover> {
  let tempDir: string | null = null;

  try {
    const listExtractor = await createExtractorFromFile({ filepath: absolutePath });
    const { fileHeaders } = listExtractor.getFileList();

    let comicInfoName: string | null = null;
    const images: string[] = [];

    try {
      for (const h of fileHeaders) {
        if (h.flags.directory) continue;
        if (!comicInfoName && h.name.toLowerCase() === 'comicinfo.xml') {
          comicInfoName = h.name;
        } else if (includeCover && isArchiveImageFile(h.name) && !isHiddenArchivePath(h.name)) {
          images.push(h.name);
        }
      }
    } catch (err) {
      if (!(err instanceof UnrarError) || (!comicInfoName && images.length === 0)) throw err;
    }

    images.sort(compareArchiveEntryNames);
    const firstImageName = includeCover && images.length > 0 ? images[0] : null;
    const targets: string[] = [];
    if (comicInfoName) targets.push(comicInfoName);
    if (firstImageName) targets.push(firstImageName);

    if (targets.length === 0) {
      return { metadata: null, cover: null };
    }

    tempDir = await mkdtemp(join(tmpdir(), 'bookorbit-cbr-scan-'));
    const coverFileName = firstImageName ? `cover${extname(firstImageName)}` : 'cover.img';
    const extractExtractor = await createExtractorFromFile({
      filepath: absolutePath,
      targetPath: tempDir,
      filenameTransform: (name) => (comicInfoName && name === comicInfoName ? 'ComicInfo.xml' : coverFileName),
    });

    const { files } = extractExtractor.extract({ files: targets });
    let extractedMeta = false;
    let extractedCover = false;
    try {
      for (const file of files) {
        if (file.fileHeader.flags.directory) continue;
        if (comicInfoName && file.fileHeader.name === comicInfoName) extractedMeta = true;
        if (firstImageName && file.fileHeader.name === firstImageName) extractedCover = true;
      }
    } catch (err) {
      if (!(err instanceof UnrarError) || (!extractedMeta && !extractedCover)) throw err;
    }

    let metadata: ParsedCbzMetadata | null = null;
    if (extractedMeta) {
      const xmlPath = join(tempDir, 'ComicInfo.xml');
      const info = await lstat(xmlPath).catch(() => null);
      if (info && info.isFile() && info.size <= MAX_COMIC_INFO_BYTES) {
        metadata = parseComicInfoXml(await readFile(xmlPath));
      }
    }

    let cover: Buffer | null = null;
    if (extractedCover) {
      const coverPath = join(tempDir, coverFileName);
      const info = await lstat(coverPath).catch(() => null);
      if (info && info.isFile() && info.size <= MAX_COMIC_COVER_BYTES) {
        cover = await readFile(coverPath);
      }
    }

    return { metadata, cover };
  } catch {
    return { metadata: null, cover: null };
  } finally {
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

/**
 * Extracts CB7 metadata and (optionally) cover in a single NODEFS-mounted 7z pass.
 */
export async function extractCb7MetadataAndCover(absolutePath: string, includeCover = true): Promise<ComicMetadataAndCover> {
  try {
    return await withMountedSevenZip(absolutePath, includeCover ? 'scan' : 'meta', async ({ sz, archiveMountPath, outputMountPath, outputDir }) => {
      if (includeCover) {
        sz.callMain(['e', archiveMountPath, `-o${outputMountPath}`, '-y']);
      } else {
        sz.callMain(['e', archiveMountPath, `-o${outputMountPath}`, 'ComicInfo.xml', '-y']);
      }

      const entries = (await readdir(outputDir)).filter((f) => f !== '.' && f !== '..');
      let metadata: ParsedCbzMetadata | null = null;
      const xmlEntry = entries.find((f) => f.toLowerCase() === 'comicinfo.xml');
      if (xmlEntry) {
        const xmlPath = join(outputDir, xmlEntry);
        const info = await lstat(xmlPath).catch(() => null);
        if (info && info.isFile() && info.size <= MAX_COMIC_INFO_BYTES) {
          metadata = parseComicInfoXml(await readFile(xmlPath));
        }
      }

      let cover: Buffer | null = null;
      if (includeCover) {
        const images = entries.filter((f) => isArchiveImageFile(f) && !isHiddenArchivePath(f)).sort(compareArchiveEntryNames);
        for (const file of images) {
          const candidate = join(outputDir, file);
          const info = await lstat(candidate).catch(() => null);
          if (!info || !info.isFile() || info.size > MAX_COMIC_COVER_BYTES) continue;
          cover = await readFile(candidate);
          break;
        }
      }

      return { metadata, cover };
    });
  } catch {
    return { metadata: null, cover: null };
  }
}
