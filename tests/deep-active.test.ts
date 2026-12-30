// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Recovery } from '../src/rhwp/recovery';
import { desktopHarness } from './fixtures/desktopHarness';

const name = '작업 중.hwpx';
const first = readFileSync('samples/01-korean.hwpx');
const latest = readFileSync('samples/03-table.hwpx');
let root: string;
const dispose: (() => void)[] = [];
beforeEach(() => { root = mkdtempSync(path.join(tmpdir(), 'jaegeul-active-')); });
afterEach(() => {
  for (const close of dispose.splice(0)) close();
  rmSync(root, { recursive: true, force: true });
});

// The two shells share only the profile. Each runs main.cjs with its own
// renderer, recovery IPC handlers, version map and native close decision.
function shell() {
  const { electron, event, handlers, ready, win } = desktopHarness(true, '', name, true);
  electron.app.getPath.mockReturnValue(root);
  ready();
  dispose.push(() => win.on.mock.calls.find(c => c[0] === 'closed')![1]());
  const ipc = (id: string, ...args: unknown[]) => handlers.get('hancraft:recovery' + id)!(event, ...args);
  const emit = (id: string, ...args: unknown[]) => win.webContents.on.mock.calls.find(c => c[0] === id)![1](...args);
  return { ipc, emit, electron };
}

it.skipIf(process.platform !== 'darwin')('keeps the active snapshot after another shell discards from the list and the writer then crashes', async () => {
  const writer = shell(), other = shell(), id = randomUUID();
  await writer.ipc('Use', id);
  await writer.ipc('Write', id, name, first);
  await writer.ipc('Write', id, name, latest);
  expect(await other.ipc('List')).toMatchObject([{ id, name }]);
  // No new version exists between listing and removal. No future poll can
  // recreate the only copy once the renderer crashes.
  const removal = await other.ipc('Remove', id).then(() => '', (error: Error) => error.message);
  expect.soft(removal).toMatch(/다른 창|사용 중/);
  writer.emit('render-process-gone', {}, { reason: 'crashed' });
  expect(await writer.ipc('List')).toMatchObject([{ id, name }]);
  expect(Buffer.from(await writer.ipc('Read', id))).toEqual(latest);
  await other.ipc('Remove', id);
  expect(await writer.ipc('List')).toEqual([]);
});

it.skipIf(process.platform !== 'darwin').each(['successful save', 'native discard'])(
  'detaches just one restored editor on %s while the other still needs the same snapshot', async action => {
    const owner = shell(), second = shell(), id = randomUUID();
    await owner.ipc('Use', id);
    await owner.ipc('Write', id, name, first);
    owner.emit('render-process-gone', {}, { reason: 'crashed' });
    for (const { ipc } of [owner, second]) {
      expect(await ipc('List')).toMatchObject([{ id }]);
      expect(Buffer.from(await ipc('Read', id))).toEqual(first);
      await ipc('Use', id);
    }
    if (action === 'successful save') {
      // Same order as Recovery.replace(null) after the copy has been saved.
      await Promise.all([second.ipc('Remove', id), second.ipc('Use', null)]);
    } else {
      second.electron.dialog.showMessageBoxSync.mockReturnValue(1);
      const preventDefault = vi.fn();
      second.emit('will-prevent-unload', { preventDefault });
      expect(preventDefault).toHaveBeenCalledOnce();
    }
    expect(await owner.ipc('List')).toMatchObject([{ id }]);
    expect(Buffer.from(await owner.ipc('Read', id))).toEqual(first);
    await owner.ipc('Write', id, name, latest);
    await owner.ipc('Remove', id);
    expect(await shell().ipc('List')).toEqual([]);
  },
);

it.skipIf(process.platform !== 'darwin')('protects the current copy across processes until switching drafts', async () => {
  const owner = shell(), id = randomUUID();
  await owner.ipc('Use', id);
  await owner.ipc('Write', id, name, first);
  const attempt = () => {
    const result = spawnSync(process.execPath, ['-e', `
      const { createRecoveryStore } = require('./electron/recovery-store.cjs');
      const store = createRecoveryStore(process.argv[1], undefined, { protectActive: true });
      store.list().then(([draft]) => {
        try { store.remove(draft.id); process.stdout.write('removed'); }
        catch (error) { process.stdout.write(error.code); }
      });
    `, root], { timeout: 5000, encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(0);
    return result.stdout;
  };
  expect(attempt()).toBe('RECOVERY_CONFLICT');
  await owner.ipc('Use', randomUUID());
  expect(attempt()).toBe('removed');
  expect(await owner.ipc('List')).toEqual([]);
});

it.skipIf(process.platform !== 'darwin').each(['successful save', 'native discard'])(
  'keeps the shared draft for the other window after one window edits and closes via %s', async action => {
    const seed = shell(), firstWin = shell(), secondWin = shell(), id = randomUUID();
    await seed.ipc('Use', id);
    await seed.ipc('Write', id, name, first);
    seed.emit('render-process-gone', {}, { reason: 'crashed' });

    const bridgeOf = (win: ReturnType<typeof shell>) => ({
      recoveryList: () => win.ipc('List'),
      recoveryRead: (key: string) => win.ipc('Read', key),
      recoveryUse: (key: string | null) => win.ipc('Use', key),
      recoveryWrite: (key: string, title: string, bytes: Uint8Array, previous?: string) =>
        win.ipc('Write', key, title, bytes, previous),
      recoveryRemove: (key: string) => win.ipc('Remove', key),
    });

    const warn = vi.fn();
    const recA = new Recovery(bridgeOf(firstWin), warn);
    const recB = new Recovery(bridgeOf(secondWin), vi.fn());
    for (const [win, rec] of [[firstWin, recA], [secondWin, recB]] as const) {
      expect(await win.ipc('List')).toMatchObject([{ id }]);
      expect(Buffer.from(await win.ipc('Read', id))).toEqual(first);
      await rec.replace(id);
    }

    // Window A edits: must not replace the shared inode out from under Window B.
    const stateA = { isDirty: true, composing: false, recoveryRevision: 1 };
    const studioA = {
      commands: { context: async () => ({ ...stateA }), execute: vi.fn() },
      exportHwpx: async () => latest,
    };
    await recA.poll(stateA, studioA, name, () => true, 0);
    await recA.poll(stateA, studioA, name, () => true, 1600);

    // Window A now saves or discards on close.
    if (action === 'successful save') {
      await recA.replace(null);
    } else {
      firstWin.electron.dialog.showMessageBoxSync.mockReturnValue(1);
      const preventDefault = vi.fn();
      firstWin.emit('will-prevent-unload', { preventDefault });
      expect(preventDefault).toHaveBeenCalledOnce();
    }

    // Window B's unsaved restored draft must still exist with its original content.
    const observer = shell();
    expect(await observer.ipc('List')).toMatchObject([{ id }]);
    expect(Buffer.from(await observer.ipc('Read', id))).toEqual(first);

    // Once Window B saves/closes, the draft is cleanly removed with no leftover files.
    await recB.replace(null);
    expect(await observer.ipc('List')).toEqual([]);
    expect(readdirSync(path.join(root, 'Recovery')).filter(file => file !== 'diagnostics.jsonl')).toEqual([]);
  },
);

it.skipIf(process.platform !== 'darwin')('releases shared draft protection immediately after SIGKILL with no leftover lock files', async () => {
  const seed = shell(), id = randomUUID();
  await seed.ipc('Use', id);
  await seed.ipc('Write', id, name, first);
  seed.emit('render-process-gone', {}, { reason: 'crashed' });

  const child = spawnSync(process.execPath, ['-e', `
    const { createRecoveryStore } = require('./electron/recovery-store.cjs');
    const store = createRecoveryStore(process.argv[1], undefined, { protectActive: true });
    store.read(process.argv[2]).then(() => {
      store.use(process.argv[2]);
      process.kill(process.pid, 'SIGKILL');
    });
  `, root, id], { timeout: 5000, encoding: 'utf8' });
  expect(child.signal).toBe('SIGKILL');

  // After crash, another window can edit and remove the draft cleanly without getting stuck.
  const survivor = shell();
  expect(await survivor.ipc('List')).toMatchObject([{ id }]);
  expect(Buffer.from(await survivor.ipc('Read', id))).toEqual(first);
  await survivor.ipc('Use', id);
  await survivor.ipc('Write', id, name, latest);
  await survivor.ipc('Remove', id);
  expect(await shell().ipc('List')).toEqual([]);
  expect(readdirSync(path.join(root, 'Recovery')).filter(file => file !== 'diagnostics.jsonl')).toEqual([]);
});

it.skipIf(process.platform !== 'darwin')('rejects direct overwrite while another window holds the draft and keeps its lock', async () => {
  const seed = shell(), winA = shell(), winB = shell(), id = randomUUID();
  await seed.ipc('Use', id);
  await seed.ipc('Write', id, name, first);
  seed.emit('render-process-gone', {}, { reason: 'crashed' });
  for (const win of [winA, winB]) {
    expect(await win.ipc('List')).toMatchObject([{ id }]);
    await win.ipc('Read', id);
    await win.ipc('Use', id);
  }
  await expect(winA.ipc('Write', id, name, latest)).rejects.toThrow(/사용 중/);
  // Window A detaching or closing still leaves Window B's original snapshot intact.
  await winA.ipc('Remove', id);
  const observer = shell();
  expect(await observer.ipc('List')).toMatchObject([{ id }]);
  expect(Buffer.from(await observer.ipc('Read', id))).toEqual(first);
  await winB.ipc('Remove', id);
  expect(await observer.ipc('List')).toEqual([]);
});

it.skipIf(process.platform !== 'darwin')('offers the other editor’s updated draft after a renderer restart', async () => {
  const owner = shell(), second = shell(), id = randomUUID();
  await owner.ipc('Use', id);
  await owner.ipc('Write', id, name, first);
  await second.ipc('Read', id);
  await second.ipc('Use', id);
  await second.ipc('Remove', id);
  await second.ipc('Use', null);
  await owner.ipc('Write', id, name, latest);
  owner.emit('render-process-gone', {}, { reason: 'crashed' });
  second.emit('render-process-gone', {}, { reason: 'crashed' });
  expect(await second.ipc('List')).toMatchObject([{ id, name }]);
  expect(Buffer.from(await second.ipc('Read', id))).toEqual(latest);
});
