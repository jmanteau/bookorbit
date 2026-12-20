vi.mock('fs/promises', () => ({
  lstat: vi.fn(),
  mkdtemp: vi.fn(),
  readdir: vi.fn(),
  readFile: vi.fn(),
  rm: vi.fn(),
}));
vi.mock('../../../common/sevenzip', () => ({
  getSevenZip: vi.fn(),
  createSevenZipTempId: (prefix: string) => `${prefix}_test`,
}));

import { lstat, mkdtemp, readdir, readFile, rm } from 'fs/promises';

import { getSevenZip } from '../../../common/sevenzip';
import { extractCb7Cover } from './cover-cb7';

const mockLstat = lstat as MockedFunction<typeof lstat>;
const mockMkdtemp = mkdtemp as MockedFunction<typeof mkdtemp>;
const mockReaddir = readdir as MockedFunction<typeof readdir>;
const mockReadFile = readFile as MockedFunction<typeof readFile>;
const mockRm = rm as MockedFunction<typeof rm>;
const mockGetSevenZip = getSevenZip as MockedFunction<typeof getSevenZip>;

function makeSevenZipFs() {
  return {
    filesystems: { NODEFS: { kind: 'NODEFS' } },
    mount: vi.fn(),
    unmount: vi.fn(),
    mkdir: vi.fn(),
    rmdir: vi.fn(),
  };
}

describe('extractCb7Cover', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mockMkdtemp.mockResolvedValue('/tmp/bookorbit-cover-test');
    mockRm.mockResolvedValue(undefined);
    mockLstat.mockResolvedValue({ isFile: () => true, size: 3 } as any);
    mockReadFile.mockResolvedValue(Buffer.from([1, 2, 3]) as unknown as Awaited<ReturnType<typeof readFile>>);
  });

  it('extracts via NODEFS without buffering the archive and cleans up mounts and temp dir', async () => {
    const fsApi = makeSevenZipFs();
    const callMain = vi.fn();
    mockReaddir.mockResolvedValue(['10.jpg', '2.jpg'] as never);
    mockGetSevenZip.mockResolvedValue({ FS: fsApi, callMain } as any);

    await expect(extractCb7Cover('/books/book.cb7')).resolves.toEqual(Buffer.from([1, 2, 3]));
    expect(fsApi.mount).toHaveBeenCalledTimes(2);
    expect(callMain).toHaveBeenCalledWith(['e', '/cover_test_input/book.cb7', '-o/cover_test_output', '-y']);
    expect(mockReadFile).not.toHaveBeenCalledWith('/books/book.cb7');
    expect(mockReadFile).toHaveBeenCalledWith('/tmp/bookorbit-cover-test/2.jpg');
    expect(fsApi.unmount).toHaveBeenCalledWith('/cover_test_output');
    expect(fsApi.unmount).toHaveBeenCalledWith('/cover_test_input');
    expect(fsApi.rmdir).toHaveBeenCalledWith('/cover_test_output');
    expect(fsApi.rmdir).toHaveBeenCalledWith('/cover_test_input');
    expect(mockRm).toHaveBeenCalledWith('/tmp/bookorbit-cover-test', { recursive: true, force: true });
  });

  it('returns null when extracted folder has no image files', async () => {
    const fsApi = makeSevenZipFs();
    mockReaddir.mockResolvedValue(['notes.txt'] as never);
    mockGetSevenZip.mockResolvedValue({ FS: fsApi, callMain: vi.fn() } as any);

    await expect(extractCb7Cover('/books/book.cb7')).resolves.toBeNull();
    expect(mockRm).toHaveBeenCalledWith('/tmp/bookorbit-cover-test', { recursive: true, force: true });
  });

  it('returns null on extraction failures', async () => {
    mockGetSevenZip.mockRejectedValue(new Error('7z unavailable'));
    await expect(extractCb7Cover('/books/book.cb7')).resolves.toBeNull();
  });

  it('unmounts and cleans up temp dir even when extraction command throws', async () => {
    const fsApi = makeSevenZipFs();
    const callMain = vi.fn().mockImplementation(() => {
      throw new Error('extract failed');
    });
    mockGetSevenZip.mockResolvedValue({ FS: fsApi, callMain } as any);

    await expect(extractCb7Cover('/books/book.cb7')).resolves.toBeNull();
    expect(fsApi.unmount).toHaveBeenCalledWith('/cover_test_output');
    expect(fsApi.unmount).toHaveBeenCalledWith('/cover_test_input');
    expect(fsApi.rmdir).toHaveBeenCalledWith('/cover_test_output');
    expect(fsApi.rmdir).toHaveBeenCalledWith('/cover_test_input');
    expect(mockRm).toHaveBeenCalledWith('/tmp/bookorbit-cover-test', { recursive: true, force: true });
  });

  it('skips hidden files and symlinks when selecting the cover image', async () => {
    const fsApi = makeSevenZipFs();
    mockReaddir.mockResolvedValue(['.01.jpg', '02.jpg', '03.jpg'] as never);
    mockLstat.mockResolvedValueOnce({ isFile: () => false, size: 10 } as any).mockResolvedValueOnce({ isFile: () => true, size: 3 } as any);
    mockGetSevenZip.mockResolvedValue({ FS: fsApi, callMain: vi.fn() } as any);

    await expect(extractCb7Cover('/books/book.cb7')).resolves.toEqual(Buffer.from([1, 2, 3]));
    expect(mockReadFile).toHaveBeenCalledWith('/tmp/bookorbit-cover-test/03.jpg');
  });
});
