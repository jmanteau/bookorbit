vi.mock('../../../common/cbz-zip-reader', () => ({
  readCbzZipIndex: vi.fn(),
  extractCbzZipEntry: vi.fn(),
  isSupportedCbzZipCompression: vi.fn((entry: { compression: number }) => entry.compression === 0 || entry.compression === 8),
}));

vi.mock('node-unrar-js', () => {
  class MockUnrarError extends Error {}
  return {
    createExtractorFromFile: vi.fn(),
    UnrarError: MockUnrarError,
  };
});

import { writeFile } from 'fs/promises';
import { join } from 'path';
import type { MockedFunction } from 'vitest';
import { createExtractorFromFile } from 'node-unrar-js';

import { extractCbzZipEntry, readCbzZipIndex } from '../../../common/cbz-zip-reader';
import { extractCbrMetadataAndCover, extractCbzMetadataAndCover } from './comic-single-pass';

const mockReadCbzZipIndex = readCbzZipIndex as MockedFunction<typeof readCbzZipIndex>;
const mockExtractCbzZipEntry = extractCbzZipEntry as MockedFunction<typeof extractCbzZipEntry>;
const mockCreateExtractorFromFile = createExtractorFromFile as MockedFunction<typeof createExtractorFromFile>;

describe('comic-single-pass', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('extracts CBZ metadata and cover from a single central directory index read', async () => {
    const xmlEntry = { name: 'ComicInfo.xml', compression: 0, compressedSize: 50, uncompressedSize: 50, localHeaderOffset: 0, dataStart: 30 };
    const page2 = { name: '002.jpg', compression: 0, compressedSize: 10, uncompressedSize: 10, localHeaderOffset: 100, dataStart: 130 };
    const page1 = { name: '001.jpg', compression: 0, compressedSize: 10, uncompressedSize: 10, localHeaderOffset: 200, dataStart: 230 };
    mockReadCbzZipIndex.mockResolvedValue({ entries: [xmlEntry, page2, page1], comment: null });
    mockExtractCbzZipEntry
      .mockResolvedValueOnce(Buffer.from('<ComicInfo><Title>Single Pass CBZ</Title></ComicInfo>'))
      .mockResolvedValueOnce(Buffer.from([0xff, 0xd8, 0xff]));

    const result = await extractCbzMetadataAndCover('/books/comic.cbz', true);

    expect(mockReadCbzZipIndex).toHaveBeenCalledTimes(1);
    expect(mockExtractCbzZipEntry).toHaveBeenCalledTimes(2);
    expect(result.metadata?.title).toBe('Single Pass CBZ');
    expect(result.cover).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
  });

  it('skips CBZ cover extraction when includeCover is false', async () => {
    const xmlEntry = { name: 'ComicInfo.xml', compression: 0, compressedSize: 50, uncompressedSize: 50, localHeaderOffset: 0, dataStart: 30 };
    const page1 = { name: '001.jpg', compression: 0, compressedSize: 10, uncompressedSize: 10, localHeaderOffset: 100, dataStart: 130 };
    mockReadCbzZipIndex.mockResolvedValue({ entries: [xmlEntry, page1], comment: null });
    mockExtractCbzZipEntry.mockResolvedValueOnce(Buffer.from('<ComicInfo><Title>Meta Only</Title></ComicInfo>'));

    const result = await extractCbzMetadataAndCover('/books/comic.cbz', false);

    expect(mockReadCbzZipIndex).toHaveBeenCalledTimes(1);
    expect(mockExtractCbzZipEntry).toHaveBeenCalledTimes(1);
    expect(result.metadata?.title).toBe('Meta Only');
    expect(result.cover).toBeNull();
  });

  it('extracts CBR metadata and cover in a single extract pass after listing headers', async () => {
    mockCreateExtractorFromFile.mockImplementation(async (opts: { targetPath?: string; filenameTransform?: (name: string) => string }) => {
      if (!opts.targetPath) {
        return {
          getFileList: () => ({
            fileHeaders: [
              { name: '002.jpg', flags: { directory: false } },
              { name: 'ComicInfo.xml', flags: { directory: false } },
              { name: '001.jpg', flags: { directory: false } },
            ],
          }),
        } as never;
      }
      const targetDir = opts.targetPath;
      const transform = opts.filenameTransform ?? ((n: string) => n);
      await writeFile(join(targetDir, transform('ComicInfo.xml')), '<ComicInfo><Title>Single Pass CBR</Title></ComicInfo>');
      await writeFile(join(targetDir, transform('001.jpg')), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
      return {
        extract: vi.fn((arg: { files: string[] }) => ({
          files: arg.files.map((name) => ({ fileHeader: { name, flags: { directory: false } } })),
        })),
      } as never;
    });

    const result = await extractCbrMetadataAndCover('/books/comic.cbr', true);

    expect(mockCreateExtractorFromFile).toHaveBeenCalledTimes(2);
    expect(result.metadata?.title).toBe('Single Pass CBR');
    expect(result.cover).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  });
});
