import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import App from '../src/App';
import { createDocument, openHwpx, saveHwpx } from '../src/core/hwpx';

const createStudio = vi.hoisted(() => vi.fn());
vi.mock('../src/rhwp/studio', async original => ({
  ...await original<typeof import('../src/rhwp/studio')>(),
  rhwpMode: true, createDocumentStudio: createStudio,
}));
afterEach(() => { cleanup(); delete window.hancraft; vi.useRealTimers(); });

type Native = NonNullable<Window['hancraft']>;

it.each(['file.open', 'file.new', 'clean'])(
  'checks the document opened by Finder before a queued replacement (%s)', async action => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const blank = createDocument();
    const first = { name: '첫째.hwpx', path: '/docs/첫째.hwpx', revision: 'a'.repeat(64), bytes: Array.from(blank.source) };
    const other = { name: '둘째.hwpx', path: '/docs/둘째.hwpx', revision: 'b'.repeat(64), bytes: Array.from(blank.source) };
    let command!: (id: string) => void;
    const saveFile = vi.fn<Native['saveFile']>().mockResolvedValue(null);
    window.hancraft = {
      platform: 'darwin', exportPdf: async () => null, editAction: async () => {},
      takeOpenFile: vi.fn<NonNullable<Native['takeOpenFile']>>().mockResolvedValueOnce(first).mockResolvedValue(null),
      openFile: async () => other, saveFile,
      onCommand(listener) { command = listener; return () => {}; },
    };
    let release!: () => void;
    const reply = new Promise<void>(resolve => { release = resolve; });
    let epoch = 0, dirty = false, current = blank.source;
    const loadFile = vi.fn(async (bytes: Uint8Array, name: string) => {
      current = bytes.slice();
      epoch++;
      dirty = false;
      if (name === first.name) await reply;
      return { pageCount: 1 };
    });
    createStudio.mockResolvedValue({
      loadFile, exportHwpx: async () => current.slice(),
      commands: { context: async () => ({ isDirty: dirty, composing: false }) },
      getDocumentState: async () => ({ documentEpoch: epoch }),
      getSelectionContext: async () => ({ page: 1, documentEpoch: epoch }),
      destroy() {},
    });
    await act(async () => { render(<App />); });
    expect(loadFile).toHaveBeenCalledOnce();
    expect(loadFile.mock.calls[0][1]).toBe(first.name);
    await act(async () => { command(action === 'clean' ? 'file.open' : action); });
    // The embedded editor has the Finder document, but the host still awaits
    // its load reply. New input is not covered by the earlier clean check.
    if (action !== 'clean') {
      current = saveHwpx(blank, {
        type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '나중에 쓴 글' }] }],
      });
      dirty = true;
    }
    await act(async () => { release(); });
    if (action === 'clean') {
      expect(loadFile).toHaveBeenCalledTimes(2);
      expect(document.title).toBe(other.name);
      return;
    }
    expect(loadFile).toHaveBeenCalledOnce();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '계속 편집' })); });
    await act(async () => { command('file.save'); });
    expect(saveFile.mock.calls[0][2]).toMatchObject({ path: first.path, revision: first.revision });
    expect(JSON.stringify(openHwpx(new Uint8Array(saveFile.mock.calls[0][0])).content)).toContain('나중에 쓴 글');
  },
);

async function finderDuringCommand(dirty = false) {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const bytes = Array.from(createDocument().source);
  const file = (name: string) => ({ name, bytes, path: '/docs/' + name, revision: 'a'.repeat(64) });
  const queue: ReturnType<typeof file>[] = [];
  let command!: (id: string) => void, receive!: () => void, release!: () => void;
  const job = new Promise<void>(resolve => { release = resolve; });
  const execute = vi.fn(async () => { await job; return { ok: true }; });
  const loadFile = vi.fn(async (_data: Uint8Array, name: string) => ({ pageCount: 1 }));
  createStudio.mockResolvedValue({
    loadFile, exportHwpx: async () => new Uint8Array(bytes), destroy() {}, commands: { execute, context: async () => ({ isDirty: dirty, composing: false }) },
    getSelectionContext: async () => ({ page: 1, documentEpoch: 1 }),
  });
  window.hancraft = {
    platform: 'darwin', exportPdf: async () => null, editAction: async () => {}, saveFile: async () => null,
    openFile: async () => file('메뉴.hwpx'), takeOpenFile: async () => queue.shift() ?? null,
    onCommand(listener) { command = listener; return () => {}; },
    onOpenFileAvailable(listener) { receive = listener; return () => {}; },
  };
  await act(async () => { render(<App />); });
  return {
    run: (id: string) => act(async () => { command(id); }),
    arrive: (names = ['첫째.hwpx', '둘째.hwpx']) => act(async () => { queue.push(...names.map(file)); receive(); }),
    finish: () => act(async () => { release(); }),
    opened: () => loadFile.mock.calls.map(call => call[1]), execute, queue,
  };
}

it.each(['edit.paste', 'file.print', 'file.exportPdf'])('resumes Finder in order after %s', async id => {
  const app = await finderDuringCommand();
  await app.run(id);
  expect(app.execute).toHaveBeenCalledOnce();
  await app.arrive();
  expect.soft(app.opened()).toEqual([]);
  await app.finish();
  expect(app.opened()).toEqual(['첫째.hwpx', '둘째.hwpx']);
});

it.each([true, false])('keeps the original save decision when Finder arrives (printing=%s)', async printing => {
  const app = await finderDuringCommand(true);
  await app.run('file.open');
  const dialog = screen.getByRole('dialog', { name: '저장하지 않은 변경사항' });
  if (printing) await app.run('file.print');
  await app.arrive();
  expect(dialog.isConnected).toBe(true);
  if (printing) await app.finish();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '저장하지 않고 계속' })); });
  expect(app.opened()).toEqual(['메뉴.hwpx']);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '계속 편집' })); });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '계속 편집' })); });
  expect(app.queue).toHaveLength(0);
});

it('keeps the original save decision when a new document is requested during print', async () => {
  const app = await finderDuringCommand(true);
  await app.run('file.open');
  await app.run('file.print');
  await app.run('file.new');
  await app.finish();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '저장하지 않고 계속' })); });
  expect(app.opened()).toEqual(['메뉴.hwpx']);
});

it.each(['file.saveAndClose', 'file.saveAndQuit', 'file.saveAndUpdate'])(
  'keeps Finder requests queued during %s and resumes on save cancellation', async id => {
    let cancel!: () => void;
    const app = await finderDuringCommand();
    window.hancraft!.saveFile = () => new Promise(resolve => { cancel = () => resolve(null); });
    await app.run(id);
    expect(cancel).toBeTypeOf('function');
    await app.arrive();
    expect.soft(app.queue).toHaveLength(2);
    expect.soft(app.opened()).toEqual([]);
    await act(async () => { cancel(); });
    expect(app.opened()).toEqual(['첫째.hwpx', '둘째.hwpx']);
  },
);

it.each(['file.open', 'file.new'])('retains a Finder read when %s is cancelled or refused during paste', async id => {
  const app = await finderDuringCommand();
  const bridge = window.hancraft!;
  const take = bridge.takeOpenFile!;
  let finish!: () => void;
  bridge.openFile = async () => null;
  bridge.takeOpenFile = async () => {
    const file = await take();
    if (file && 'name' in file && file.name === '첫째.hwpx') await new Promise<void>(resolve => { finish = resolve; });
    return file;
  };
  await app.arrive();
  expect(app.queue).toHaveLength(1);
  await app.run('edit.paste');
  await act(async () => { finish(); });
  await app.run(id);
  expect(app.opened()).toEqual([]);
  await app.finish();
  expect(app.opened()).toEqual(['첫째.hwpx', '둘째.hwpx']);
});

it('keeps a later file selection even when the earlier Finder read finishes first', async () => {
  const app = await finderDuringCommand();
  const bridge = window.hancraft!;
  let choose!: () => void;
  const open = bridge.openFile;
  bridge.openFile = async () => {
    await new Promise<void>(resolve => { choose = resolve; });
    return open();
  };
  const take = bridge.takeOpenFile!;
  let complete!: () => void;
  bridge.takeOpenFile = async () => {
    const file = await take();
    if (file) await new Promise<void>(resolve => { complete = resolve; });
    return file;
  };
  await app.arrive(['첫째.hwpx']);
  await app.run('file.open');
  await act(async () => { complete(); });
  await act(async () => { choose(); });
  expect(app.opened().at(-1)).toBe('메뉴.hwpx');
});
