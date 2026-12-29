const { copyFileMock } = vi.hoisted(() => ({ copyFileMock: vi.fn() }));

vi.mock('fs/promises', async () => {
  const actual = await vi.importActual<typeof import('fs/promises')>('fs/promises');
  return {
    ...actual,
    copyFile: copyFileMock,
  };
});

import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import { copyDirectoryWithFallback } from './dir-copy.utils';

describe('copyDirectoryWithFallback', () => {
  let root: string;

  beforeEach(async () => {
    vi.resetAllMocks();
    root = await mkdtemp(join(tmpdir(), 'dir-copy-utils-'));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('falls back to stream copies recursively when fs.copyFile returns EPERM and skips symlinks', async () => {
    const src = join(root, 'src');
    const dst = join(root, 'dst');
    await mkdir(join(src, 'nested'), { recursive: true });
    await writeFile(join(src, 'cover.jpg'), Buffer.from([1, 2, 3, 4]));
    await writeFile(join(src, 'nested', 'thumb.webp'), Buffer.from('thumb-bytes'));
    await symlink(join(src, 'cover.jpg'), join(src, 'link.jpg'));

    copyFileMock.mockRejectedValue(Object.assign(new Error('operation not permitted'), { code: 'EPERM' }));

    await copyDirectoryWithFallback(src, dst);

    expect(await readFile(join(dst, 'cover.jpg'))).toEqual(Buffer.from([1, 2, 3, 4]));
    expect(await readFile(join(dst, 'nested', 'thumb.webp'))).toEqual(Buffer.from('thumb-bytes'));
    await expect(readFile(join(dst, 'link.jpg'))).rejects.toThrow();
  });

  it('rethrows non-refusal copyFile errors like ENOSPC', async () => {
    const src = join(root, 'src');
    const dst = join(root, 'dst');
    await mkdir(src, { recursive: true });
    await writeFile(join(src, 'cover.jpg'), Buffer.from([9, 8, 7]));

    copyFileMock.mockRejectedValue(Object.assign(new Error('no space left'), { code: 'ENOSPC' }));

    await expect(copyDirectoryWithFallback(src, dst)).rejects.toThrow('no space left');
  });
});
