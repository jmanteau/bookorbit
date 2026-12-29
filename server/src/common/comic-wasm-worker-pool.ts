import { Inject, Injectable, OnModuleDestroy, Optional } from '@nestjs/common';
import { existsSync } from 'fs';
import { join } from 'path';
import { Worker } from 'worker_threads';

import type { ComicWasmTask, ComicWasmTaskResult, ComicWasmWorkerRequest, ComicWasmWorkerResponse } from './comic-wasm-worker.types';

export interface ComicWasmWorkerHandle {
  postMessage(message: ComicWasmWorkerRequest): void;
  on(event: 'message', listener: (message: ComicWasmWorkerResponse) => void): this;
  on(event: 'error', listener: (error: Error) => void): this;
  on(event: 'exit', listener: (code: number) => void): this;
  terminate(): Promise<number>;
}

export type ComicWasmWorkerFactory = () => ComicWasmWorkerHandle;

export interface ComicWasmWorkerPoolOptions {
  maxWorkers?: number;
  maxTasksPerWorker?: number;
  idleTimeoutMs?: number;
  createWorker?: ComicWasmWorkerFactory;
}

interface PendingTask {
  id: number;
  task: ComicWasmTask;
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
}

interface WorkerSlot {
  worker: ComicWasmWorkerHandle;
  busy: PendingTask | null;
  tasksCompleted: number;
  idleTimer: ReturnType<typeof setTimeout> | null;
  terminating: boolean;
}

export const COMIC_WASM_WORKER_POOL_OPTIONS = Symbol('COMIC_WASM_WORKER_POOL_OPTIONS');

const DEFAULT_MAX_WORKERS = 2;
const DEFAULT_MAX_TASKS_PER_WORKER = 8;
const DEFAULT_IDLE_TIMEOUT_MS = 30_000;

function resolveWorkerPath(): string {
  const jsPath = join(__dirname, 'comic-wasm.worker.js');
  if (existsSync(jsPath)) return jsPath;
  return join(__dirname, 'comic-wasm.worker.ts');
}

function defaultCreateWorker(): ComicWasmWorkerHandle {
  const workerPath = resolveWorkerPath();
  return new Worker(workerPath, {
    execArgv: workerPath.endsWith('.ts') ? ['--import', 'tsx'] : undefined,
  }) as unknown as ComicWasmWorkerHandle;
}

function normalizeResult(op: ComicWasmTask['op'], result: unknown): unknown {
  if ((op === 'cbr-cover' || op === 'cb7-cover') && result instanceof Uint8Array && !Buffer.isBuffer(result)) {
    return Buffer.from(result.buffer, result.byteOffset, result.byteLength);
  }
  if ((op === 'cbr-scan' || op === 'cb7-scan') && result && typeof result === 'object' && 'cover' in result) {
    const scan = result as { metadata: unknown; cover: unknown };
    if (scan.cover instanceof Uint8Array && !Buffer.isBuffer(scan.cover)) {
      return { ...scan, cover: Buffer.from(scan.cover.buffer, scan.cover.byteOffset, scan.cover.byteLength) };
    }
  }
  return result;
}

function reconstructError(response: Extract<ComicWasmWorkerResponse, { ok: false }>): Error {
  const err = new Error(response.errorMessage) as Error & { reason?: string };
  err.name = response.errorClass || 'Error';
  if (response.reason) err.reason = response.reason;
  return err;
}

/**
 * Recyclable worker_threads pool for WebAssembly comic extractors (`node-unrar-js` and `7z-wasm`).
 *
 * WebAssembly linear memory grows on demand and cannot shrink within a live V8 isolate. Recycling
 * workers after a bounded task count or idle timeout lets the OS reclaim WASM pages between bursts.
 */
@Injectable()
export class ComicWasmWorkerPool implements OnModuleDestroy {
  private readonly maxWorkers: number;
  private readonly maxTasksPerWorker: number;
  private readonly idleTimeoutMs: number;
  private readonly createWorker: ComicWasmWorkerFactory;

  private readonly slots = new Set<WorkerSlot>();
  private readonly queue: PendingTask[] = [];
  private nextId = 1;
  private destroyed = false;

  constructor(@Optional() @Inject(COMIC_WASM_WORKER_POOL_OPTIONS) options?: ComicWasmWorkerPoolOptions) {
    this.maxWorkers = Math.max(1, options?.maxWorkers ?? DEFAULT_MAX_WORKERS);
    this.maxTasksPerWorker = Math.max(1, options?.maxTasksPerWorker ?? DEFAULT_MAX_TASKS_PER_WORKER);
    this.idleTimeoutMs = Math.max(0, options?.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS);
    this.createWorker = options?.createWorker ?? defaultCreateWorker;
  }

  run<T extends ComicWasmTask>(task: T): Promise<ComicWasmTaskResult<T['op']>> {
    if (this.destroyed) {
      return Promise.reject(new Error('Comic WASM worker pool has been shut down'));
    }

    return new Promise((resolve, reject) => {
      const pending: PendingTask = {
        id: this.nextId++,
        task,
        resolve: resolve as (value: unknown) => void,
        reject,
      };
      this.queue.push(pending);
      this.drainQueue();
    });
  }

  getActiveWorkerCount(): number {
    return this.slots.size;
  }

  async onModuleDestroy(): Promise<void> {
    this.destroyed = true;
    while (this.queue.length > 0) {
      const pending = this.queue.shift()!;
      pending.reject(new Error('Comic WASM worker pool shutting down'));
    }
    const currentSlots = [...this.slots];
    await Promise.all(currentSlots.map((slot) => this.terminateSlot(slot)));
  }

  private drainQueue(): void {
    while (this.queue.length > 0 && !this.destroyed) {
      let idleSlot: WorkerSlot | undefined;
      for (const slot of this.slots) {
        if (!slot.busy && !slot.terminating) {
          idleSlot = slot;
          break;
        }
      }

      if (!idleSlot) {
        if (this.slots.size >= this.maxWorkers) return;
        idleSlot = this.spawnSlot();
      }

      const next = this.queue.shift()!;
      this.dispatch(idleSlot, next);
    }
  }

  private spawnSlot(): WorkerSlot {
    const worker = this.createWorker();
    const slot: WorkerSlot = {
      worker,
      busy: null,
      tasksCompleted: 0,
      idleTimer: null,
      terminating: false,
    };
    this.slots.add(slot);

    worker.on('message', (response) => {
      const pending = slot.busy;
      if (!pending || response.id !== pending.id) return;
      slot.busy = null;
      slot.tasksCompleted++;

      if (response.ok) {
        pending.resolve(normalizeResult(pending.task.op, response.result));
      } else {
        pending.reject(reconstructError(response));
      }

      if (this.destroyed || slot.tasksCompleted >= this.maxTasksPerWorker) {
        void this.terminateSlot(slot).then(() => this.drainQueue());
      } else if (this.queue.length > 0) {
        this.drainQueue();
      } else {
        this.armIdleTimer(slot);
      }
    });

    worker.on('error', (error) => {
      const pending = slot.busy;
      slot.busy = null;
      if (pending) pending.reject(error);
      void this.terminateSlot(slot).then(() => this.drainQueue());
    });

    worker.on('exit', (code) => {
      this.clearIdleTimer(slot);
      this.slots.delete(slot);
      const pending = slot.busy;
      slot.busy = null;
      if (pending) {
        pending.reject(new Error(`Comic WASM worker exited unexpectedly with code ${code}`));
      }
      if (!this.destroyed) {
        this.drainQueue();
      }
    });

    return slot;
  }

  private dispatch(slot: WorkerSlot, pending: PendingTask): void {
    this.clearIdleTimer(slot);
    slot.busy = pending;
    try {
      slot.worker.postMessage({ id: pending.id, task: pending.task });
    } catch (error) {
      slot.busy = null;
      pending.reject(error);
      void this.terminateSlot(slot).then(() => this.drainQueue());
    }
  }

  private armIdleTimer(slot: WorkerSlot): void {
    this.clearIdleTimer(slot);
    if (this.idleTimeoutMs <= 0) return;
    slot.idleTimer = setTimeout(() => {
      if (!slot.busy) {
        void this.terminateSlot(slot);
      }
    }, this.idleTimeoutMs);
    slot.idleTimer.unref?.();
  }

  private clearIdleTimer(slot: WorkerSlot): void {
    if (slot.idleTimer) {
      clearTimeout(slot.idleTimer);
      slot.idleTimer = null;
    }
  }

  private async terminateSlot(slot: WorkerSlot): Promise<void> {
    if (slot.terminating) return;
    slot.terminating = true;
    this.clearIdleTimer(slot);
    this.slots.delete(slot);
    const pending = slot.busy;
    slot.busy = null;
    if (pending) {
      pending.reject(new Error('Comic WASM worker terminated'));
    }
    await slot.worker.terminate().catch(() => 0);
  }
}
