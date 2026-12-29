vi.mock('child_process', () => ({
  execFile: vi.fn(),
}));

import { execFile } from 'child_process';
import type { MockedFunction } from 'vitest';
import { extractPopplerPdfMetadata, parsePdfInfoOutput } from './pdf-poppler-metadata';

const mockExecFile = execFile as unknown as MockedFunction<
  (file: string, args: string[], opts: unknown, cb: (err: Error | null, res: { stdout: string; stderr: string }) => void) => void
>;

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
  beforeEach(() => vi.clearAllMocks());

  it('skips pdfinfo -meta when pdfinfo reports Metadata Stream: no', async () => {
    mockExecFile.mockImplementation((_file, _args, _opts, cb) => {
      cb(null, { stdout: 'Pages: 50\nMetadata Stream: no\nEncrypted: no\n', stderr: '' });
    });

    const result = await extractPopplerPdfMetadata('/books/comic.pdf');

    expect(mockExecFile).toHaveBeenCalledTimes(1);
    expect(mockExecFile.mock.calls[0][1]).toEqual(['/books/comic.pdf']);
    expect(result).toEqual(expect.objectContaining({ pageCount: 50, xmpXml: null }));
  });

  it('runs pdfinfo -meta when Metadata Stream is yes', async () => {
    mockExecFile
      .mockImplementationOnce((_file, _args, _opts, cb) => {
        cb(null, { stdout: 'Pages: 120\nMetadata Stream: yes\n', stderr: '' });
      })
      .mockImplementationOnce((_file, _args, _opts, cb) => {
        cb(null, { stdout: '<x:xmpmeta><rdf:RDF/></x:xmpmeta>', stderr: '' });
      });

    const result = await extractPopplerPdfMetadata('/books/xmp.pdf');

    expect(mockExecFile).toHaveBeenCalledTimes(2);
    expect(mockExecFile.mock.calls[1][1]).toEqual(['-meta', '/books/xmp.pdf']);
    expect(result).toEqual(expect.objectContaining({ pageCount: 120, xmpXml: '<x:xmpmeta><rdf:RDF/></x:xmpmeta>' }));
  });
});
