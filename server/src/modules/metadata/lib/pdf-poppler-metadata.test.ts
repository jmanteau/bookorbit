const { runCommand } = vi.hoisted(() => ({ runCommand: vi.fn() }));

vi.mock('child_process', () => ({
  execFile: Object.assign(vi.fn(), { [Symbol.for('nodejs.util.promisify.custom')]: runCommand }),
}));

import { extractPopplerPdfMetadata, parsePdfInfoOutput } from './pdf-poppler-metadata';

describe('parsePdfInfoOutput', () => {
  it('extracts metadata fields from pdfinfo output', () => {
    const parsed = parsePdfInfoOutput(`
Title:           Lonely Planet - Southern Italy
Keywords:        Magazine, Travel
Author:          Lonely Planet
Subject:         Travel guide
Creator:         Adobe InDesign CS6 (Windows)
Producer:        Adobe PDF Library 10.0.1
Pages:           299
Encrypted:       yes (print:yes copy:no change:no addNotes:yes algorithm:RC4)
`);

    expect(parsed).toEqual({
      title: 'Lonely Planet - Southern Italy',
      author: 'Lonely Planet',
      subject: 'Travel guide',
      keywords: 'Magazine, Travel',
      creator: 'Adobe InDesign CS6 (Windows)',
      producer: 'Adobe PDF Library 10.0.1',
      pageCount: 299,
    });
  });

  it('returns nulls for missing or blank fields', () => {
    const parsed = parsePdfInfoOutput(`
Title:
Pages:           unknown
`);

    expect(parsed).toEqual({
      title: null,
      author: null,
      subject: null,
      keywords: null,
      creator: null,
      producer: null,
      pageCount: null,
    });
  });
});

describe('extractPopplerPdfMetadata', () => {
  beforeEach(() => {
    runCommand.mockReset();
  });

  it('bounds pdfinfo subprocess calls with a timeout and SIGKILL', async () => {
    runCommand
      .mockResolvedValueOnce({ stdout: 'Title: Dune\nPages: 412\n', stderr: '' })
      .mockResolvedValueOnce({ stdout: '<x:xmpmeta></x:xmpmeta>', stderr: '' });

    const result = await extractPopplerPdfMetadata('/books/dune.pdf');

    expect(result?.title).toBe('Dune');
    expect(result?.pageCount).toBe(412);
    expect(runCommand).toHaveBeenNthCalledWith(
      1,
      'pdfinfo',
      ['/books/dune.pdf'],
      expect.objectContaining({ timeout: 30_000, killSignal: 'SIGKILL' }),
    );
    expect(runCommand).toHaveBeenNthCalledWith(
      2,
      'pdfinfo',
      ['-meta', '/books/dune.pdf'],
      expect.objectContaining({ timeout: 30_000, killSignal: 'SIGKILL' }),
    );
  });

  it('skips pdfinfo -meta when pdfinfo reports Metadata Stream: no', async () => {
    runCommand.mockResolvedValueOnce({ stdout: 'Pages: 50\nMetadata Stream: no\nEncrypted: no\n', stderr: '' });

    const result = await extractPopplerPdfMetadata('/books/comic.pdf');

    expect(runCommand).toHaveBeenCalledTimes(1);
    expect(runCommand).toHaveBeenNthCalledWith(
      1,
      'pdfinfo',
      ['/books/comic.pdf'],
      expect.objectContaining({ timeout: 30_000, killSignal: 'SIGKILL' }),
    );
    expect(result).toEqual(expect.objectContaining({ pageCount: 50, xmpXml: null }));
  });

  it('runs pdfinfo -meta when Metadata Stream is yes', async () => {
    runCommand
      .mockResolvedValueOnce({ stdout: 'Pages: 120\nMetadata Stream: yes\n', stderr: '' })
      .mockResolvedValueOnce({ stdout: '<x:xmpmeta><rdf:RDF/></x:xmpmeta>', stderr: '' });

    const result = await extractPopplerPdfMetadata('/books/xmp.pdf');

    expect(runCommand).toHaveBeenCalledTimes(2);
    expect(runCommand).toHaveBeenNthCalledWith(
      2,
      'pdfinfo',
      ['-meta', '/books/xmp.pdf'],
      expect.objectContaining({ timeout: 30_000, killSignal: 'SIGKILL' }),
    );
    expect(result).toEqual(expect.objectContaining({ pageCount: 120, xmpXml: '<x:xmpmeta><rdf:RDF/></x:xmpmeta>' }));
  });
});
