import { ComicWasmWorkerPool } from '../../../common/comic-wasm-worker-pool';
import {
  extractCb7MetadataAndCover,
  extractCbrMetadataAndCover,
  extractCbzMetadataAndCover,
  type ComicMetadataAndCover,
} from '../lib/comic-single-pass';
import { parseBookFilename } from '../lib/filename-parser';
import { detectComicContainerFormat } from '../../../common/comic-format-detect';
import type { FormatExtractOptions, FormatExtractor, ParsedBookData } from './format-extractor.interface';

type ComicFormat = 'cbz' | 'cbr' | 'cb7';

const combinedExtractors: Record<ComicFormat, (path: string, includeCover: boolean) => Promise<ComicMetadataAndCover>> = {
  cbz: extractCbzMetadataAndCover,
  cbr: extractCbrMetadataAndCover,
  cb7: extractCb7MetadataAndCover,
};

export class ComicFormatExtractor implements FormatExtractor {
  constructor(
    private readonly format: ComicFormat,
    private readonly wasmPool?: ComicWasmWorkerPool,
  ) {}

  async extract(absolutePath: string, options?: FormatExtractOptions): Promise<ParsedBookData | null> {
    const actualFormat = await detectComicContainerFormat(absolutePath, this.format);
    const includeCover = options?.cover !== false;
    const { metadata: comicMetadata, cover } =
      this.wasmPool && (actualFormat === 'cbr' || actualFormat === 'cb7')
        ? await this.wasmPool
            .run({ op: actualFormat === 'cbr' ? 'cbr-scan' : 'cb7-scan', filePath: absolutePath, includeCover })
            .catch(() => ({ metadata: null, cover: null }))
        : await combinedExtractors[actualFormat](absolutePath, includeCover);

    const fb = parseBookFilename(absolutePath);
    return {
      title: comicMetadata?.title ?? fb.title,
      description: comicMetadata?.description ?? null,
      isbn10: comicMetadata?.isbn10 ?? null,
      isbn13: comicMetadata?.isbn13 ?? null,
      publisher: comicMetadata?.publisher ?? null,
      publishedDate: comicMetadata?.publishedDate ?? null,
      publishedYear: comicMetadata?.publishedYear ?? fb.publishedYear ?? null,
      publishedMonth: comicMetadata?.publishedMonth ?? null,
      language: comicMetadata?.language ?? null,
      seriesName: comicMetadata?.seriesName ?? null,
      seriesIndex: comicMetadata?.seriesIndex ?? null,
      seriesTotalBooks: comicMetadata?.seriesTotalBooks ?? null,
      authors: comicMetadata?.authors ?? [],
      genres: comicMetadata?.genres ?? [],
      tags: comicMetadata?.tags ?? [],
      googleBooksId: comicMetadata?.googleBooksId ?? null,
      goodreadsId: comicMetadata?.goodreadsId ?? null,
      amazonId: comicMetadata?.amazonId ?? null,
      hardcoverId: comicMetadata?.hardcoverId ?? null,
      hardcoverEditionId: comicMetadata?.hardcoverEditionId ?? null,
      openLibraryId: comicMetadata?.openLibraryId ?? null,
      ranobedbId: comicMetadata?.ranobedbId ?? null,
      koboId: comicMetadata?.koboId ?? null,
      comicvineId: comicMetadata?.comicvineId ?? null,
      lubimyczytacId: comicMetadata?.lubimyczytacId ?? null,
      aladinId: comicMetadata?.aladinId ?? null,
      itunesId: comicMetadata?.itunesId ?? null,
      cover: cover ?? null,
      comicMetadata: comicMetadata?.comicMetadata ?? null,
    };
  }
}
