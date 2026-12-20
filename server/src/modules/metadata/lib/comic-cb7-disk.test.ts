import { mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import { createSevenZipTempId, getSevenZip } from '../../../common/sevenzip';
import { extractCb7Metadata } from './cbz-metadata';
import { extractCb7Cover } from './cover-cb7';

async function createRealCb7(targetPath: string, entries: Record<string, Buffer | string>): Promise<void> {
  const sz = await getSevenZip();
  const buildId = createSevenZipTempId('build_cb7');
  const root = `/${buildId}`;
  sz.FS.mkdir(root);

  try {
    for (const [name, content] of Object.entries(entries)) {
      const data = typeof content === 'string' ? Buffer.from(content, 'utf8') : content;
      const fd = sz.FS.open(`${root}/${name}`, 'w+');
      sz.FS.write(fd, data, 0, data.length);
      sz.FS.close(fd);
    }

    const archiveInVfs = `${root}/comic.7z`;
    sz.callMain(['a', archiveInVfs, `${root}/*`, '-y']);
    await writeFile(targetPath, Buffer.from(sz.FS.readFile(archiveInVfs)));
  } finally {
    try {
      for (const name of sz.FS.readdir(root).filter((f) => f !== '.' && f !== '..')) {
        sz.FS.unlink(`${root}/${name}`);
      }
      sz.FS.rmdir(root);
    } catch {
      // best-effort cleanup of test archive build dir
    }
  }
}

describe('CB7 cover and metadata extraction against real 7z-wasm NODEFS', () => {
  let workspace: string;

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), 'bookorbit-cb7-real-'));
  });

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  it('extracts the naturally-sorted first visible cover and ComicInfo.xml from disk via NODEFS', async () => {
    const archivePath = join(workspace, 'issue.cb7');
    await createRealCb7(archivePath, {
      '.01-hidden.jpg': Buffer.from([0xff, 0xd8, 0x00]),
      '10.jpg': Buffer.from([0xff, 0xd8, 0x10]),
      '2.jpg': Buffer.from([0xff, 0xd8, 0x02]),
      'ComicInfo.xml': '<ComicInfo><Title>Tintin in Tibet</Title><Series>Tintin</Series><Number>20</Number></ComicInfo>',
    });

    const cover = await extractCb7Cover(archivePath);
    expect(cover).toEqual(Buffer.from([0xff, 0xd8, 0x02]));

    const metadata = await extractCb7Metadata(archivePath);
    expect(metadata?.title).toBe('Tintin in Tibet');
    expect(metadata?.seriesName).toBe('Tintin');
    expect(metadata?.seriesIndex).toBe('20');
  });
});
