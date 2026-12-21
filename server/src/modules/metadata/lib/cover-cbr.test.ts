vi.mock('fs/promises', () => ({
  lstat: vi.fn(),
  mkdtemp: vi.fn(),
  readFile: vi.fn(),
  rm: vi.fn(),
}));
vi.mock('node-unrar-js', () => ({
  createExtractorFromFile: vi.fn(),
  UnrarError: class MockUnrarError extends Error {},
}));

import { lstat, mkdtemp, readFile, rm } from 'fs/promises';
import { createExtractorFromFile } from 'node-unrar-js';

import { extractCbrCover } from './cover-cbr';

const mockLstat = lstat as MockedFunction<typeof lstat>;
const mockMkdtemp = mkdtemp as MockedFunction<typeof mkdtemp>;
const mockReadFile = readFile as MockedFunction<typeof readFile>;
const mockRm = rm as MockedFunction<typeof rm>;
const mockCreateExtractorFromFile = createExtractorFromFile as MockedFunction<typeof createExtractorFromFile>;

describe('extractCbrCover', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mockMkdtemp.mockResolvedValue('/tmp/bookorbit-cbr-cover-test');
    mockRm.mockResolvedValue(undefined);
    mockLstat.mockResolvedValue({ isFile: () => true, size: 3 } as any);
    mockReadFile.mockResolvedValue(Buffer.from([7, 7, 7]) as unknown as Awaited<ReturnType<typeof readFile>>);
  });

  it('lists and extracts only the naturally-sorted first visible image from disk without reading the archive', async () => {
    const extract = vi.fn(() => ({ files: [{ fileHeader: { flags: { directory: false } } }] }));
    mockCreateExtractorFromFile
      .mockResolvedValueOnce({
        getFileList: () => ({
          fileHeaders: [
            { name: '10.jpg', flags: { directory: false } },
            { name: '2.jpg', flags: { directory: false } },
            { name: '.hidden.jpg', flags: { directory: false } },
          ],
        }),
      } as any)
      .mockResolvedValueOnce({ extract } as any);

    await expect(extractCbrCover('/books/comic.cbr')).resolves.toEqual(Buffer.from([7, 7, 7]));
    expect(extract).toHaveBeenCalledWith({ files: ['2.jpg'] });
    expect(mockReadFile).not.toHaveBeenCalledWith('/books/comic.cbr');
    expect(mockReadFile).toHaveBeenCalledWith('/tmp/bookorbit-cbr-cover-test/cover.jpg');
    expect(mockRm).toHaveBeenCalledWith('/tmp/bookorbit-cbr-cover-test', { recursive: true, force: true });
  });

  it('chooses a complete base filename before a filename that extends its stem', async () => {
    mockReadFile.mockResolvedValue(Buffer.from([1]) as unknown as Awaited<ReturnType<typeof readFile>>);
    const extract = vi.fn(() => ({ files: [{ fileHeader: { flags: { directory: false } } }] }));
    mockCreateExtractorFromFile
      .mockResolvedValueOnce({
        getFileList: () => ({
          fileHeaders: [
            { name: 'IMG_0004_Seite_001_1L.jpg', flags: { directory: false } },
            { name: 'IMG.jpg', flags: { directory: false } },
          ],
        }),
      } as any)
      .mockResolvedValueOnce({ extract } as any);

    await expect(extractCbrCover('/books/comic.cbr')).resolves.toEqual(Buffer.from([1]));
    expect(extract).toHaveBeenCalledWith({ files: ['IMG.jpg'] });
  });

  it('returns null when archive has no visible image files', async () => {
    mockCreateExtractorFromFile.mockResolvedValue({
      getFileList: () => ({ fileHeaders: [{ name: 'notes.txt', flags: { directory: false } }] }),
    } as any);

    await expect(extractCbrCover('/books/comic.cbr')).resolves.toBeNull();
    expect(mockMkdtemp).not.toHaveBeenCalled();
  });

  it('cleans up the temp directory when extraction throws', async () => {
    mockCreateExtractorFromFile
      .mockResolvedValueOnce({
        getFileList: () => ({ fileHeaders: [{ name: '01.jpg', flags: { directory: false } }] }),
      } as any)
      .mockRejectedValueOnce(new Error('bad rar'));

    await expect(extractCbrCover('/books/comic.cbr')).resolves.toBeNull();
    expect(mockRm).toHaveBeenCalledWith('/tmp/bookorbit-cbr-cover-test', { recursive: true, force: true });
  });

  it('rejects symlinks and oversized extracted covers', async () => {
    const extract = vi.fn(() => ({ files: [{ fileHeader: { flags: { directory: false } } }] }));
    mockCreateExtractorFromFile
      .mockResolvedValueOnce({ getFileList: () => ({ fileHeaders: [{ name: '01.jpg', flags: { directory: false } }] }) } as any)
      .mockResolvedValueOnce({ extract } as any);
    mockLstat.mockResolvedValueOnce({ isFile: () => false, size: 100 } as any);

    await expect(extractCbrCover('/books/comic.cbr')).resolves.toBeNull();
    expect(mockReadFile).not.toHaveBeenCalled();

    mockCreateExtractorFromFile
      .mockResolvedValueOnce({ getFileList: () => ({ fileHeaders: [{ name: '01.jpg', flags: { directory: false } }] }) } as any)
      .mockResolvedValueOnce({ extract } as any);
    mockLstat.mockResolvedValueOnce({ isFile: () => true, size: 40 * 1024 * 1024 } as any);

    await expect(extractCbrCover('/books/comic.cbr')).resolves.toBeNull();
    expect(mockReadFile).not.toHaveBeenCalled();
  });
});
