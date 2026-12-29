import { parentPort } from 'worker_threads';
import { createExtractorFromFile, UnrarError } from 'node-unrar-js';

import { compareArchiveEntryNames } from './archive-entry-sort';
import { isArchiveImageFile, isHiddenArchivePath } from '../modules/metadata/lib/archive-image-utils';
import { extractCb7Metadata, extractCbrMetadata } from '../modules/metadata/lib/cbz-metadata';
import { extractCb7MetadataAndCover, extractCbrMetadataAndCover } from '../modules/metadata/lib/comic-single-pass';
import { extractCb7Cover } from '../modules/metadata/lib/cover-cb7';
import { extractCbrCover } from '../modules/metadata/lib/cover-cbr';
import type { ComicWasmTask, ComicWasmWorkerRequest, ComicWasmWorkerResponse } from './comic-wasm-worker.types';

function isUnrarError(err: unknown): err is Error & { reason?: string } {
  if (typeof UnrarError === 'function' && err instanceof UnrarError) return true;
  if (!(err instanceof Error)) return false;
  const reason = (err as Error & { reason?: unknown }).reason;
  return typeof reason === 'string' && reason.startsWith('ERAR_');
}

async function listCbrPages(filePath: string): Promise<string[]> {
  const pages: string[] = [];
  try {
    const extractor = await createExtractorFromFile({ filepath: filePath });
    const { fileHeaders } = extractor.getFileList();
    for (const h of fileHeaders) {
      if (!h.flags.directory && isArchiveImageFile(h.name) && !isHiddenArchivePath(h.name)) {
        pages.push(h.name);
      }
    }
  } catch (err) {
    if (!isUnrarError(err) || pages.length === 0) {
      throw err;
    }
  }
  pages.sort(compareArchiveEntryNames);
  return pages;
}

async function extractCbrPage(filePath: string, pageName: string, targetDir: string, extractedName: string): Promise<{ found: boolean }> {
  const extractor = await createExtractorFromFile({
    filepath: filePath,
    targetPath: targetDir,
    filenameTransform: () => extractedName,
  });
  const { files } = extractor.extract({ files: [pageName] });
  let found = false;
  for (const file of files) {
    if (!file.fileHeader.flags.directory) found = true;
  }
  return { found };
}

async function executeTask(task: ComicWasmTask): Promise<unknown> {
  switch (task.op) {
    case 'cbr-list':
      return listCbrPages(task.filePath);
    case 'cbr-extract-page':
      return extractCbrPage(task.filePath, task.pageName, task.targetDir, task.extractedName);
    case 'cbr-scan':
      return extractCbrMetadataAndCover(task.filePath, task.includeCover);
    case 'cb7-scan':
      return extractCb7MetadataAndCover(task.filePath, task.includeCover);
    case 'cbr-cover':
      return extractCbrCover(task.filePath);
    case 'cbr-meta':
      return extractCbrMetadata(task.filePath);
    case 'cb7-cover':
      return extractCb7Cover(task.filePath);
    case 'cb7-meta':
      return extractCb7Metadata(task.filePath);
  }
}

if (!parentPort) {
  throw new Error('Comic WASM worker requires a parent port');
}

const port = parentPort;

port.on('message', (raw: ComicWasmWorkerRequest) => {
  void (async () => {
    try {
      const result = await executeTask(raw.task);
      const response: ComicWasmWorkerResponse = { id: raw.id, ok: true, result };
      port.postMessage(response);
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      const reason = typeof (error as { reason?: unknown })?.reason === 'string' ? (error as { reason: string }).reason : undefined;
      const response: ComicWasmWorkerResponse = {
        id: raw.id,
        ok: false,
        errorClass: err.name,
        errorMessage: err.message,
        reason,
      };
      port.postMessage(response);
    }
  })();
});
