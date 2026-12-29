import { Module } from '@nestjs/common';

import { ComicWasmWorkerPool } from './comic-wasm-worker-pool';
import { FileLockService } from './services/file-lock.service';
import { LibraryOperationGate } from './services/library-operation-gate.service';
import { PermissionService } from './services/permission.service';
import { AuthenticationPolicyService } from './services/authentication-policy.service';

@Module({
  providers: [PermissionService, AuthenticationPolicyService, FileLockService, LibraryOperationGate, ComicWasmWorkerPool],
  exports: [PermissionService, AuthenticationPolicyService, FileLockService, LibraryOperationGate, ComicWasmWorkerPool],
})
export class CommonModule {}
