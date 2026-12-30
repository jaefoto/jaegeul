import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, promises as fs, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { useState } from 'react';
import { expect, it, vi } from 'vitest';
import { RecoveryDialog } from '../src/components/RecoveryDialog';
import type { RecoveryBridge } from '../src/native';

const { createRecoveryStore } = createRequire(import.meta.url)('../electron/recovery-store.cjs');

it('reports persistent I/O failure beside readable drafts without offering the unreadable draft for deletion', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'jaegeul-partial-'));
  const proto = HTMLDialogElement.prototype;
  const modal = Object.getOwnPropertyDescriptor(proto, 'showModal');
  try {
    proto.showModal = function () { this.open = true; };
    const blocked = randomUUID(), available = randomUUID();
    const first = readFileSync('samples/03-table.hwpx');
    const second = readFileSync('samples/07-merged-table.hwpx');
    const writer = createRecoveryStore(root);
    writer.use(blocked);
    await writer.write(blocked, '읽기 대기.hwpx', first);
    writer.use(available);
    await writer.write(available, '정상 문서.hwpx', second);

    const target = path.join(root, 'Recovery', blocked + '.draft');
    const open = fs.open.bind(fs);
    const io = vi.spyOn(fs, 'open').mockImplementation(async (file, flags, mode) => {
      if (file === target) throw Object.assign(new Error('I/O error'), { code: 'EIO' });
      return open(file, flags, mode);
    });
    const reader = createRecoveryStore(root);
    const bridge: RecoveryBridge = {
      recoveryList: reader.list, recoveryRead: reader.read,
      recoveryRemove: vi.fn(async id => reader.remove(id)),
      recoveryUse: vi.fn(), recoveryWrite: vi.fn(),
    };
    const items = await bridge.recoveryList();
    const restore = vi.fn(async () => null);
    function Prompt() {
      const [visible, show] = useState(true);
      return visible && <RecoveryDialog items={items} bridge={bridge} close={() => show(false)} restore={restore} />;
    }
    render(<Prompt />);
    expect(screen.getByRole('button', { name: /정상 문서/ }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('alert').textContent).toMatch(/읽지 못|읽을 수 없|확인하지 못/);
    expect(screen.queryByText('손상된 복구본')).toBeNull();

    const click = async (name: string) => {
      await act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
    };
    await click('복구본 열기');
    await waitFor(() => expect(restore).toHaveBeenCalledOnce());
    expect(restore).toHaveBeenCalledWith(expect.objectContaining({ id: available }), new Uint8Array(second));
    await click('복구본 버리기');
    await click('복구본 버리기');
    expect(bridge.recoveryRemove).toHaveBeenCalledExactlyOnceWith(available);
    await waitFor(() => expect(screen.queryByRole('button', { name: '복구본 버리기' })).toBeNull());
    io.mockRestore();
    expect(Buffer.from(await createRecoveryStore(root).read(blocked)).equals(first)).toBe(true);
  } finally {
    cleanup();
    vi.restoreAllMocks();
    if (modal) Object.defineProperty(proto, 'showModal', modal);
    else Reflect.deleteProperty(proto, 'showModal');
    rmSync(root, { recursive: true, force: true });
  }
});
