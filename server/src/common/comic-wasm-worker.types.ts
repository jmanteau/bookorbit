import type { ComicMetadataAndCover } from '../modules/metadata/lib/comic-single-pass';
import type { ParsedCbzMetadata } from '../modules/metadata/lib/cbz-metadata';

export type ComicWasmTask =
  | { op: 'cbr-list'; filePath: string }
  | { op: 'cbr-extract-page'; filePath: string; pageName: string; targetDir: string; extractedName: string }
  | { op: 'cbr-scan'; filePath: string; includeCover: boolean }
  | { op: 'cb7-scan'; filePath: string; includeCover: boolean }
  | { op: 'cbr-cover'; filePath: string }
  | { op: 'cbr-meta'; filePath: string }
  | { op: 'cb7-cover'; filePath: string }
  | { op: 'cb7-meta'; filePath: string };

export type ComicWasmTaskResult<T extends ComicWasmTask['op']> = T extends 'cbr-list'
  ? string[]
  : T extends 'cbr-extract-page'
    ? { found: boolean }
    : T extends 'cbr-scan' | 'cb7-scan'
      ? ComicMetadataAndCover
      : T extends 'cbr-cover' | 'cb7-cover'
        ? Buffer | null
        : T extends 'cbr-meta' | 'cb7-meta'
          ? ParsedCbzMetadata | null
          : never;

export interface ComicWasmWorkerRequest {
  id: number;
  task: ComicWasmTask;
}

export type ComicWasmWorkerResponse =
  | { id: number; ok: true; result: unknown }
  | { id: number; ok: false; errorClass: string; errorMessage: string; reason?: string };
