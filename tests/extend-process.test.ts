// @vitest-environment node
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { closeSync, constants, openSync, promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { desktopHarness } from './fixtures/desktopHarness';

// Darwin SDK sys/fcntl.h defines O_EXLOCK as 0x20.
const exclusive = constants.O_RDONLY | constants.O_NONBLOCK | 0x20;
const holder = `
  const fs = require('node:fs');
  const fd = fs.openSync(process.argv[1], Number(process.argv[2]));
  const timeout = setTimeout(() => process.exit(2), 15000);
  process.stdin.once('end', () => {
    fs.closeSync(fd);
    clearTimeout(timeout);
  });
  process.stdin.resume();
  process.stdout.write('locked');
`;

it.skipIf(process.platform !== 'darwin').each(['save', 'saveAs'] as const)(
  'protects a document locked by another macOS process during %s and permits retry after unlock', async mode => {
    const dir = await fs.mkdtemp(path.join(tmpdir(), 'jaegeul-process-'));
    try {
      const name = '작업 중.hwpx';
      const file = path.join(dir, name);
      const original = await fs.readFile('samples/06-inline-controls.hwpx');
      const edited = await fs.readFile('samples/07-merged-table.hwpx');
      await fs.writeFile(file, original);
      const { electron, handlers, event } = desktopHarness();
      electron.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [file] });
      electron.dialog.showSaveDialog.mockResolvedValue({ canceled: false, filePath: file });
      const { revision } = await handlers.get('hancraft:open')!(event);
      const save = () => handlers.get('hancraft:save')!(event, [...edited], name,
        mode === 'save' ? { mode, path: file, revision } : { mode });

      const child = spawn(process.execPath, ['-e', holder, file, String(exclusive)]);
      const exited = once(child, 'close');
      try {
        const [message] = await Promise.race([
          once(child.stdout, 'data'),
          exited.then(([code]) => { throw new Error('Lock holder exited before acquiring lock: ' + code); }),
        ]);
        expect(message.toString()).toBe('locked');
        // Check the lock independently of the app's error handling.
        expect(() => closeSync(openSync(file, exclusive))).toThrow(/EAGAIN|EWOULDBLOCK/);
        await expect.soft(save()).rejects.toThrow(/변경|바뀌|충돌|다른 이름|저장 중|사용 중|잠금/);
        expect((await fs.readFile(file)).equals(original)).toBe(true);
        expect(await fs.readdir(dir)).toEqual([name]);
      } finally {
        child.stdin.end();
        await exited;
      }
      expect(child.exitCode).toBe(0);
      await expect(save()).resolves.toMatchObject({ path: file });
      expect((await fs.readFile(file)).equals(edited)).toBe(true);
      expect(await fs.readdir(dir)).toEqual([name]);
    } finally {
      await fs.rm(dir, { force: true, recursive: true });
    }
  },
);
