import { access, copyFile, mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import { copyFileWithFallback } from './file-copy.utils';

vi.mock('fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs/promises')>();
  return {
    ...actual,
    copyFile: vi.fn(actual.copyFile),
  };
});

function errnoError(code: string): NodeJS.ErrnoException {
  const err = new Error(`${code}: simulated filesystem error`) as NodeJS.ErrnoException;
  err.code = code;
  return err;
}

describe('copyFileWithFallback', () => {
  let root: string;

  beforeEach(async () => {
    vi.clearAllMocks();
    root = await mkdtemp(join(tmpdir(), 'bookorbit-file-copy-'));
    const actual = await vi.importActual<typeof import('fs/promises')>('fs/promises');
    vi.mocked(copyFile).mockImplementation(actual.copyFile);
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('copies files using the fast copyFile path when supported', async () => {
    const source = join(root, 'source.epub');
    const destination = join(root, 'dest.epub');
    await writeFile(source, 'book-bytes');

    await copyFileWithFallback(source, destination);

    expect(copyFile).toHaveBeenCalledTimes(1);
    await expect(readFile(destination, 'utf8')).resolves.toBe('book-bytes');
  });

  it.each(['EPERM', 'ENOSYS', 'EOPNOTSUPP', 'ENOTSUP'])('falls back to stream copy when copyFile throws %s', async (code) => {
    const source = join(root, 'source.epub');
    const destination = join(root, 'dest.epub');
    await writeFile(source, 'fallback-bytes');
    vi.mocked(copyFile).mockRejectedValueOnce(errnoError(code));

    await copyFileWithFallback(source, destination);

    expect(copyFile).toHaveBeenCalledTimes(1);
    await expect(readFile(destination, 'utf8')).resolves.toBe('fallback-bytes');
  });

  it('preserves exclusive creation during stream fallback and refuses to overwrite', async () => {
    const source = join(root, 'source.epub');
    const destination = join(root, 'existing.epub');
    await writeFile(source, 'new-bytes');
    await writeFile(destination, 'existing-bytes');
    vi.mocked(copyFile).mockRejectedValueOnce(errnoError('EPERM'));

    await expect(copyFileWithFallback(source, destination, { exclusive: true })).rejects.toMatchObject({ code: 'EEXIST' });
    await expect(readFile(destination, 'utf8')).resolves.toBe('existing-bytes');
  });

  it('propagates non-fallback errors without attempting a stream copy', async () => {
    const source = join(root, 'source.epub');
    const destination = join(root, 'dest.epub');
    await writeFile(source, 'bytes');
    vi.mocked(copyFile).mockRejectedValueOnce(errnoError('EACCES'));

    await expect(copyFileWithFallback(source, destination)).rejects.toMatchObject({ code: 'EACCES' });
    await expect(access(destination)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('leaves an existing destination untouched when the source is missing during stream fallback', async () => {
    const source = join(root, 'missing-source.epub');
    const destination = join(root, 'existing.epub');
    await writeFile(destination, 'preserve-me');
    vi.mocked(copyFile).mockRejectedValueOnce(errnoError('EPERM'));

    await expect(copyFileWithFallback(source, destination)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readFile(destination, 'utf8')).resolves.toBe('preserve-me');
  });

  it('removes a partial destination file when the fallback read stream fails', async () => {
    const destination = join(root, 'dest.epub');
    vi.mocked(copyFile).mockRejectedValueOnce(errnoError('EPERM'));

    // Opening a directory succeeds on POSIX and fails during read(), exercising mid-stream cleanup.
    await expect(copyFileWithFallback(root, destination)).rejects.toMatchObject({ code: 'EISDIR' });
    await expect(access(destination)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('propagates EEXIST from the fast path when exclusive is true', async () => {
    const source = join(root, 'source.epub');
    const destination = join(root, 'existing.epub');
    await writeFile(source, 'new-bytes');
    await writeFile(destination, 'existing-bytes');

    await expect(copyFileWithFallback(source, destination, { exclusive: true })).rejects.toMatchObject({ code: 'EEXIST' });
    await expect(readFile(destination, 'utf8')).resolves.toBe('existing-bytes');
  });
});
