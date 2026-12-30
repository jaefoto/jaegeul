import type { RecoveryBridge } from '../native';
import type { Studio } from './studio';
import { prepareStudioExport, type StudioSource } from '../core/hwpx';

export function recoveryBridge(host: Window['hancraft']) {
  if (host?.recoveryList && host.recoveryRead && host.recoveryUse && host.recoveryWrite && host.recoveryRemove) {
    return host as RecoveryBridge;
  }
}

type RecoveryStudio = Pick<Studio, 'exportHwpx' | 'commands' | '_request'>;

// Only conflict recovery passes the currently locked ID when writing a new one.
interface SnapshotBridge extends RecoveryBridge {
  recoveryWrite(id: string, name: string, bytes: Uint8Array, previous?: string): Promise<void>;
}

function isRecoveryConflict(error: unknown) {
  // Electron may forward only the message of a rejected IPC invocation.
  if (typeof error !== 'object' || error === null) return false;
  if ('code' in error && error.code === 'RECOVERY_CONFLICT') return true;
  if (!('message' in error) || typeof error.message !== 'string') return false;
  return error.message.includes('다른 창에서 복구본을 변경했습니다.') ||
    error.message.includes('다른 창에서 이 복구본을 사용 중입니다.');
}

// Studio flushes deferred pagination before exporting, which may itself advance the
// revision. Only the revision captured synchronously with the bytes is safe to use.
async function exportSnapshot(studio: RecoveryStudio, revision: number) {
  if (!studio._request) return { bytes: await studio.exportHwpx(), revision };
  const result = await studio._request('exportHwpx', { includeRecoveryRevision: true });
  if (result === null) return null; // Composition began or the document became clean.
  // Older Studios ignore the option and return plain bytes, or a legacy number array.
  if (result instanceof Uint8Array) return { bytes: result, revision };
  if (Array.isArray(result)) return { bytes: new Uint8Array(result), revision };
  if (typeof result !== 'object' || !('bytes' in result) || !(result.bytes instanceof Uint8Array) ||
      !('recoveryRevision' in result) || typeof result.recoveryRevision !== 'number' ||
      !Number.isSafeInteger(result.recoveryRevision) || result.recoveryRevision < revision) {
    throw new Error('복구본의 변경 정보를 확인할 수 없습니다.');
  }
  return { bytes: result.bytes, revision: result.recoveryRevision };
}

// Reuse the cheap studio poll. No hashing or document export on clean or unchanged polls.
export class Recovery {
  private id: string | null = null;
  private session = 0;
  private observed = -1;
  private written = -1;
  private writtenName?: string;
  private pendingSince?: number;
  private lastEdit = 0;
  private retryAt = 0;
  private busy = false;
  private pendingFork?: Promise<void>;
  private warned = false;
  private idle = 1500;
  restored = false;
  pages = 1;

  constructor(private bridge: SnapshotBridge, private warn: (message: string) => void) {}

  // An uncertain document swap detaches the old draft without deleting it.
  async replace(id: string | null = null, preservePrevious = false) {
    // The main process may have switched to the separate draft already.
    // Wait only for that handoff, never for ordinary writes or exports.
    if (this.pendingFork) {
      try { await this.pendingFork; }
      catch { preservePrevious = true; } // The shared draft belongs to another editor.
    }
    const session = ++this.session;
    const previous = this.id;
    this.id = id;
    this.restored = Boolean(id);
    this.observed = this.written = -1;
    this.writtenName = undefined;
    this.pendingSince = undefined;
    this.idle = 1500;
    this.pages = 1;
    this.retryAt = 0;
    this.warned = false;
    if (!previous && !id) return;
    // A locked app can remove only its active draft. Send removal first, then
    // switch IDs without yielding so a later replacement cannot be overtaken.
    const [removed, used] = await Promise.allSettled([
      !preservePrevious && previous && previous !== id ? this.bridge.recoveryRemove(previous) : undefined,
      this.bridge.recoveryUse(id),
    ]);
    if (removed.status === 'fulfilled' && used.status === 'fulfilled') return true;
    if (session === this.session) {
      // Keep the unsaved guard for the restored bytes, but let the next edit
      // create a fresh draft when the old ID is no longer usable.
      if (used.status === 'rejected') this.id = null;
      this.warn('복구본 상태를 갱신하지 못했습니다. 다음에 다시 표시될 수 있습니다.');
    }
    return false;
  }

  async poll(context: Record<string, unknown>, studio: RecoveryStudio,
             name: string, current: () => boolean, now = performance.now(),
             epochMatches?: () => Promise<boolean>, customSource?: StudioSource) {
    const revision = context.recoveryRevision;
    if (!current() || typeof revision !== 'number' || !context.isDirty) return;
    // Save As can finish after a later edit was already captured under the old name.
    if (revision === this.written && name === this.writtenName) return;
    if (this.observed !== revision || context.composing) {
      this.observed = revision;
      this.lastEdit = now;
      this.pendingSince ??= now;
    }
    // Avoid long synchronous exports during a short pause in a large document.
    const idle = Math.max(this.idle, this.pages >= 200 ? 8000 : this.pages >= 50 ? 5000 : 1500);
    const deadline = idle >= 8000 ? 90000 : idle >= 5000 ? 60000 : 20000;
    if (this.busy || context.composing !== false || now < this.retryAt ||
        (now - this.lastEdit < idle && now - (this.pendingSince ?? now) < deadline)) return;
    this.busy = true;
    const session = this.session;
    let id = this.id ??= crypto.randomUUID();
    const valid = () => current() && session === this.session && id === this.id;
    let activated = false;
    try {
      await this.bridge.recoveryUse(id);
      activated = true;
      if (!valid()) return;
      const before = await studio.commands.context();
      if (!valid() || !before.isDirty || before.composing !== false) return;
      // A timed-out load can switch the Studio document without a new host session.
      if (epochMatches && (!await epochMatches() || !valid())) return;
      const start = performance.now();
      const snapshot = await exportSnapshot(studio, revision);
      if (!valid() || !snapshot) return;
      // Heavy exports use longer idle intervals. Continuous typing still has a deadline.
      const elapsed = performance.now() - start;
      this.idle = Math.max(this.idle, elapsed > 500 ? 8000 : elapsed > 100 ? 5000 : 1500);
      const after = await studio.commands.context();
      if (!valid() || !after.isDirty || after.composing !== false) return;
      if (epochMatches && (!await epochMatches() || !valid())) return;
      const bytes = prepareStudioExport(snapshot.bytes, customSource);
      try {
        await this.bridge.recoveryWrite(id, name, bytes);
      } catch (error) {
        if (!valid()) return;
        if (!isRecoveryConflict(error)) throw error;
        // The other window owns the newer version. Keep both its draft and
        // our unsaved guard, and publish the captured bytes under a fresh ID.
        if (epochMatches && (!await epochMatches() || !valid())) return;
        const next = crypto.randomUUID();
        this.pendingFork = this.bridge.recoveryWrite(next, name, bytes, id);
        try { await this.pendingFork; }
        finally { this.pendingFork = undefined; }
        // The store already switched IDs. A temporary pause in polling must
        // not leave cleanup pointing at the other window's original draft.
        if (session !== this.session || id !== this.id) return;
        id = this.id = next;
        if (!current()) return;
        this.warn('다른 창에서 복구본을 변경해 이 창의 편집 내용은 별도 복구본으로 저장했습니다.');
      }
      if (!valid()) return;
      // Edits while the reply or disk write was in flight still need a snapshot.
      this.written = snapshot.revision;
      this.writtenName = name;
      this.pendingSince = this.observed <= this.written ? undefined : now;
      this.warned = false;
    } catch {
      if (valid()) {
        if (!activated) this.id = null;
        this.retryAt = now + 10000;
        if (!this.warned) this.warn('복구본을 만들지 못했습니다. 문서를 직접 저장해 주세요.');
        this.warned = true;
      }
    } finally { this.busy = false; }
  }
}
