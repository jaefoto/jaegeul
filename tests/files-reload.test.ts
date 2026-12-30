// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { desktopHarness } from './fixtures/desktopHarness';

it('다시 불러올 때 저장 안 함을 눌러도 새 화면의 문서는 자동 복구할 수 있습니다', async () => {
  const { handlers, win, event, electron } = desktopHarness();
  const send = (action: string, ...args: unknown[]) => handlers.get('hancraft:' + action)!(event, ...args);
  const emit = (type: string, ...args: unknown[]) =>
    win.webContents.on.mock.calls.find(([name]) => name === type)?.[1](...args);
  const bytes = new Uint8Array(readFileSync('samples/01-korean.hwpx'));
  const first = randomUUID(), second = randomUUID();
  await send('recoveryUse', first);
  await send('recoveryWrite', first, '이전.hwpx', bytes);
  electron.dialog.showMessageBoxSync.mockReturnValueOnce(1);
  const preventDefault = vi.fn();
  emit('will-prevent-unload', { preventDefault });
  expect(preventDefault).toHaveBeenCalledOnce();
  await expect(send('recoveryUse', second)).rejects.toThrow(/닫는 중/);

  emit('did-navigate', {}, win.webContents.mainFrame.url);
  expect(await send('recoveryList')).toEqual([]);
  await send('recoveryUse', second);
  await send('recoveryWrite', second, '다음.hwpx', bytes);
  expect(await send('recoveryList')).toMatchObject([{ id: second, name: '다음.hwpx' }]);
});
