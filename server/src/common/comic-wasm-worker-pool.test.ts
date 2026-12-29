import { Test } from '@nestjs/testing';
import { EventEmitter } from 'events';
import { ComicWasmWorkerPool, type ComicWasmWorkerHandle } from './comic-wasm-worker-pool';
import type { ComicWasmWorkerRequest, ComicWasmWorkerResponse } from './comic-wasm-worker.types';

class FakeWorker extends EventEmitter implements ComicWasmWorkerHandle {
  terminated = false;
  received: ComicWasmWorkerRequest[] = [];

  constructor(private readonly handler: (req: ComicWasmWorkerRequest, worker: FakeWorker) => void) {
    super();
  }

  postMessage(message: ComicWasmWorkerRequest): void {
    this.received.push(message);
    queueMicrotask(() => this.handler(message, this));
  }

  terminate(): Promise<number> {
    this.terminated = true;
    this.emit('exit', 0);
    return Promise.resolve(0);
  }
}

describe('ComicWasmWorkerPool', () => {
  it('recycles a worker after maxTasksPerWorker so WASM linear memory is reclaimed', async () => {
    const workers: FakeWorker[] = [];
    const pool = new ComicWasmWorkerPool({
      maxWorkers: 1,
      maxTasksPerWorker: 2,
      idleTimeoutMs: 0,
      createWorker: () => {
        const w = new FakeWorker((req, self) => {
          const resp: ComicWasmWorkerResponse = { id: req.id, ok: true, result: ['001.jpg'] };
          self.emit('message', resp);
        });
        workers.push(w);
        return w;
      },
    });

    await expect(pool.run({ op: 'cbr-list', filePath: '/books/a.cbr' })).resolves.toEqual(['001.jpg']);
    expect(workers).toHaveLength(1);
    expect(workers[0].terminated).toBe(false);

    await expect(pool.run({ op: 'cbr-list', filePath: '/books/b.cbr' })).resolves.toEqual(['001.jpg']);
    expect(workers[0].terminated).toBe(true);

    await expect(pool.run({ op: 'cbr-list', filePath: '/books/c.cbr' })).resolves.toEqual(['001.jpg']);
    expect(workers).toHaveLength(2);
    expect(workers[1].terminated).toBe(false);

    await pool.onModuleDestroy();
    expect(workers[1].terminated).toBe(true);
  });

  it('terminates idle workers after idleTimeoutMs', async () => {
    vi.useFakeTimers();
    const workers: FakeWorker[] = [];
    try {
      const pool = new ComicWasmWorkerPool({
        maxWorkers: 1,
        maxTasksPerWorker: 10,
        idleTimeoutMs: 5_000,
        createWorker: () => {
          const w = new FakeWorker((req, self) => {
            self.emit('message', { id: req.id, ok: true, result: ['001.jpg'] });
          });
          workers.push(w);
          return w;
        },
      });

      await pool.run({ op: 'cbr-list', filePath: '/books/a.cbr' });
      expect(pool.getActiveWorkerCount()).toBe(1);

      vi.advanceTimersByTime(5_000);
      await Promise.resolve();

      expect(workers[0].terminated).toBe(true);
      expect(pool.getActiveWorkerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('normalizes Uint8Array covers back to Buffer and preserves UnrarError reason', async () => {
    const pool = new ComicWasmWorkerPool({
      maxWorkers: 1,
      maxTasksPerWorker: 5,
      idleTimeoutMs: 0,
      createWorker: () =>
        new FakeWorker((req, self) => {
          if (req.task.op === 'cbr-cover') {
            self.emit('message', { id: req.id, ok: true, result: new Uint8Array([0xff, 0xd8, 0xff]) });
          } else {
            self.emit('message', {
              id: req.id,
              ok: false,
              errorClass: 'UnrarError',
              errorMessage: 'bad archive',
              reason: 'ERAR_BAD_ARCHIVE',
            });
          }
        }),
    });

    const cover = await pool.run({ op: 'cbr-cover', filePath: '/books/a.cbr' });
    expect(Buffer.isBuffer(cover)).toBe(true);
    expect(cover).toEqual(Buffer.from([0xff, 0xd8, 0xff]));

    await expect(pool.run({ op: 'cbr-list', filePath: '/books/bad.cbr' })).rejects.toMatchObject({
      name: 'UnrarError',
      message: 'bad archive',
      reason: 'ERAR_BAD_ARCHIVE',
    });

    await pool.onModuleDestroy();
  });

  it('recovers when a worker crashes mid-task and continues serving queued tasks', async () => {
    let count = 0;
    const pool = new ComicWasmWorkerPool({
      maxWorkers: 1,
      maxTasksPerWorker: 5,
      idleTimeoutMs: 0,
      createWorker: () => {
        count++;
        const workerNum = count;
        return new FakeWorker((req, self) => {
          if (workerNum === 1) {
            self.emit('exit', 1);
          } else {
            self.emit('message', { id: req.id, ok: true, result: { found: true } });
          }
        });
      },
    });

    const first = pool.run({ op: 'cbr-extract-page', filePath: '/a.cbr', pageName: '001.jpg', targetDir: '/tmp/x', extractedName: 'p.jpg' });
    const second = pool.run({ op: 'cbr-extract-page', filePath: '/b.cbr', pageName: '001.jpg', targetDir: '/tmp/y', extractedName: 'p.jpg' });

    await expect(first).rejects.toThrow('exited unexpectedly with code 1');
    await expect(second).resolves.toEqual({ found: true });

    await pool.onModuleDestroy();
  });

  it('can be instantiated via NestJS DI without an explicit options provider', async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [ComicWasmWorkerPool],
    }).compile();

    const pool = moduleRef.get(ComicWasmWorkerPool);
    expect(pool).toBeInstanceOf(ComicWasmWorkerPool);
    expect(pool.getActiveWorkerCount()).toBe(0);
    await moduleRef.close();
  });
});
