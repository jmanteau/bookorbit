import { access, chmod, mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import { replaceFileAtomically } from './atomic-file-replace';

vi.mock('fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs/promises')>();
  return {
    ...actual,
    chmod: vi.fn(actual.chmod),
  };
});

function errnoError(code: string): NodeJS.ErrnoException {
  const err = new Error(`${code}: simulated chmod error`) as NodeJS.ErrnoException;
  err.code = code;
  return err;
}

describe('replaceFileAtomically chmod error handling', () => {
  let dir: string;

  beforeEach(async () => {
    vi.clearAllMocks();
    dir = await mkdtemp(join(tmpdir(), 'bookorbit-atomic-chmod-'));
    const actual = await vi.importActual<typeof import('fs/promises')>('fs/promises');
    vi.mocked(chmod).mockImplementation(actual.chmod);
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it.each(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'EINVAL'])('still replaces the target when chmod fails with %s', async (code) => {
    const target = join(dir, 'book.epub');
    const temp = join(dir, '.epub-write-temp');
    await writeFile(target, 'old');
    await writeFile(temp, 'new');
    vi.mocked(chmod).mockRejectedValueOnce(errnoError(code));

    await replaceFileAtomically(temp, target);

    expect(await readFile(target, 'utf8')).toBe('new');
    await expect(access(temp)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it.each(['EIO', 'EACCES'])('propagates %s from chmod and removes the temp file', async (code) => {
    const target = join(dir, 'book.epub');
    const temp = join(dir, '.epub-write-temp');
    await writeFile(target, 'old');
    await writeFile(temp, 'new');
    vi.mocked(chmod).mockRejectedValueOnce(errnoError(code));

    await expect(replaceFileAtomically(temp, target)).rejects.toMatchObject({ code });
    expect(await readFile(target, 'utf8')).toBe('old');
    await expect(access(temp)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
