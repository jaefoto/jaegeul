// @vitest-environment node
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
const require = createRequire(import.meta.url);

function harness(platform = 'darwin') {
  const addon = { install: vi.fn(() => ({ native: true })), dispose: vi.fn() };
  const listeners = new Map<string, (...args: any[]) => void>();
  const window = { getNativeWindowHandle: vi.fn(() => Buffer.alloc(8)), once: vi.fn((id: string, callback: any) => listeners.set(id, callback)) };
  const module = { exports: {} as any };
  const loaded: string[] = [];
  const filename = path.resolve('electron/window-controls.cjs');
  runInNewContext(readFileSync(filename, 'utf8'), {
    module, __dirname: path.dirname(filename), process: { platform },
    require: (id: string) => { if (id.endsWith('.node')) { loaded.push(id); return addon; } return require(id); },
  });
  return { install: module.exports.installWindowControls, addon, listeners, window, loaded };
}

describe('public AppKit standard window controls', () => {
  it('loads a main-only relative addon and disposes its observer when its own window closes', () => {
    const f = harness();
    f.install(f.window);
    expect(f.loaded).toEqual([path.resolve('native/window-controls.node')]);
    expect(f.addon.install).toHaveBeenCalledExactlyOnceWith(Buffer.alloc(8));
    expect(f.window.once).toHaveBeenCalledExactlyOnceWith('closed', expect.any(Function));
    f.listeners.get('closed')!();
    expect(f.addon.dispose).toHaveBeenCalledExactlyOnceWith({ native: true });
  });
  it('does not load AppKit or install listeners on another OS', () => {
    const f = harness('win32'); f.install(f.window);
    expect(f.loaded).toEqual([]); expect(f.window.getNativeWindowHandle).not.toHaveBeenCalled();
    expect(f.window.once).not.toHaveBeenCalled();
  });
  it('propagates a missing or incompatible native addon instead of claiming controls were adjusted', () => {
    const f = harness(); f.addon.install.mockImplementation(() => { throw new Error('Native module unavailable'); });
    expect(() => f.install(f.window)).toThrow('Native module unavailable');
    expect(f.window.once).not.toHaveBeenCalled();
  });
});
