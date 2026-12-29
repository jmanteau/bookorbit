import { execFile } from 'child_process';
import { mkdtemp, readFile, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);
const FIRST_PAGE = ['-f', '1', '-l', '1'];
const PDF_COVER_DPI = 150;
const PDF_POINTS_PER_INCH = 72;
const PDF_COVER_MAX_EDGE_PX = 2400;
const PDF_COVER_RENDER_TIMEOUT_MS = 30_000;

export type PdfCoverRenderer = 'poppler' | 'mutool';

export interface ExtractPdfCoverOptions {
  renderer?: PdfCoverRenderer;
}

function isMissingBinaryError(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT';
}

async function renderEdge(absolutePath: string): Promise<number> {
  const info = await execFileAsync('pdfinfo', [...FIRST_PAGE, absolutePath], {
    env: { ...process.env, LC_ALL: 'C' },
    timeout: 5_000,
    killSignal: 'SIGKILL',
  }).catch(() => null);
  const size = info?.stdout.match(/^Page\s+1\s+size:\s+(\d+(?:\.\d+)?)\s+x\s+(\d+(?:\.\d+)?)\s+pts\b/m);
  if (!size) return PDF_COVER_MAX_EDGE_PX;

  // Keep the old rendering resolution for ordinary pages. Poppler still caps its output if the reported size is wrong.
  const longestEdge = (Math.max(Number(size[1]), Number(size[2])) * PDF_COVER_DPI) / PDF_POINTS_PER_INCH;
  return Math.min(PDF_COVER_MAX_EDGE_PX, Math.max(1, Math.ceil(longestEdge)));
}

async function renderWithMutool(absolutePath: string, tmpDir: string): Promise<Buffer> {
  const outPath = join(tmpDir, 'cover.png');
  await execFileAsync(
    'mutool',
    [
      'draw',
      '-q',
      '-r',
      String(PDF_COVER_DPI),
      '-w',
      String(PDF_COVER_MAX_EDGE_PX),
      '-h',
      String(PDF_COVER_MAX_EDGE_PX),
      '-o',
      outPath,
      absolutePath,
      '1',
    ],
    {
      timeout: PDF_COVER_RENDER_TIMEOUT_MS,
      killSignal: 'SIGKILL',
    },
  );
  return readFile(outPath);
}

async function renderWithPoppler(absolutePath: string, tmpDir: string): Promise<Buffer> {
  const outPrefix = join(tmpDir, 'cover');
  const edge = await renderEdge(absolutePath);
  await execFileAsync('pdftoppm', ['-jpeg', '-singlefile', '-cropbox', '-scale-to', String(edge), ...FIRST_PAGE, absolutePath, outPrefix], {
    timeout: PDF_COVER_RENDER_TIMEOUT_MS,
    killSignal: 'SIGKILL',
  });
  return readFile(`${outPrefix}.jpg`);
}

export async function extractPdfCover(absolutePath: string, options?: ExtractPdfCoverOptions): Promise<Buffer | null> {
  const tmpDir = await mkdtemp(join(tmpdir(), 'pdf-cover-'));

  try {
    if (options?.renderer === 'mutool') {
      try {
        return await renderWithMutool(absolutePath, tmpDir);
      } catch (error) {
        if (!isMissingBinaryError(error)) throw error;
      }
    }
    return await renderWithPoppler(absolutePath, tmpDir);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
}
