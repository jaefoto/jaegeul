// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import { generateKeyPairSync, sign } from 'node:crypto';

const require = createRequire(import.meta.url);
const load = () => require('../electron/update-check.cjs');
const keys = generateKeyPairSync('ed25519');
const { feedURL } = require('../updater/update-config.json');
const at = (path: string) => new URL(path, feedURL).href;
const config = { feedURL, publicKey: Buffer.from(keys.publicKey.export({ format: 'jwk' }).x!, 'base64url').toString('base64') };
const artifactURL = at('0.7.8/payload.zip');
function release(overrides: Record<string, unknown> = {}) {
  return { schema: 1, version: '0.7.8', minimumSystemVersion: '13.0',
    supportedVersions: ['0.7.6', '0.7.7'],
    artifact: { url: artifactURL, size: 12345, sha256: 'a'.repeat(64) },
    history: [{ version: '0.7.8', notes: ['시작할 때 새 업데이트를 알려 줍니다.'] },
      { version: '0.7.7', notes: ['새 문서 시작과 붙여넣기를 고쳤습니다.'] },
      { version: '0.7.6', notes: ['이미 설치한 변경 내용'] }], ...overrides };
}
function envelope(value = release()) {
  const bytes = Buffer.from(JSON.stringify(value));
  return JSON.stringify({ payload: bytes.toString('base64'), signature: sign(null, bytes, keys.privateKey).toString('base64') });
}
function fixture(options: Record<string, unknown> = {}) {
  const events: string[] = [];
  const fetchImpl = vi.fn(async () => new Response(envelope()));
  const showMessageBox = vi.fn(async (_options: any) => ({ response: 1 }));
  const openUpdater = vi.fn(async () => { events.push('open'); return ''; });
  const quit = vi.fn(() => events.push('quit'));
  const check = load().createStartupUpdateCheck({ config, currentVersion: '0.7.6', systemVersion: '14.6.1',
    fetchImpl, showMessageBox, openUpdater, quit, isActive: () => true, ...options });
  return { check, fetchImpl, showMessageBox, openUpdater, quit, events };
}
afterEach(() => vi.useRealTimers());

describe('signed startup update check', () => {
  it('verifies real Ed25519 bytes and keeps the signed release metadata', () => {
    expect(load().verifyFeed(envelope(), config)).toEqual(release());
  });
  it('uses a separate feed per CPU type whose payload must sit beside that feed', () => {
    const { channelConfig, verifyFeed } = load();
    expect(channelConfig(config, 'arm64').feedURL).toBe(at('arm64/stable.json'));
    expect(channelConfig(config, 'x64').feedURL).toBe(at('x86_64/stable.json'));
    expect(channelConfig(config, 'arm64').publicKey).toBe(config.publicKey);
    const arm = channelConfig(config, 'arm64');
    const armRelease = release({ artifact: { url: at('arm64/0.7.8/payload.zip'), size: 12345, sha256: 'a'.repeat(64) } });
    expect(verifyFeed(envelope(armRelease), arm)).toEqual(armRelease);
    // A payload of the other CPU type or of the shared feed is not accepted from this feed.
    expect(() => verifyFeed(envelope(release()), arm)).toThrow();
    expect(() => verifyFeed(envelope(armRelease), config)).toThrow();
    expect(() => verifyFeed(envelope(armRelease), { ...config, feedURL: config.feedURL.replace('stable.json', 'ppc/stable.json') })).toThrow();
  });
  it('shows cumulative changes newer than the installed version and only once per launch', async () => {
    const f = fixture();
    await Promise.all([f.check(), f.check()]);
    await f.check();
    expect(f.fetchImpl).toHaveBeenCalledTimes(1);
    expect(f.showMessageBox).toHaveBeenCalledTimes(1);
    const message = f.showMessageBox.mock.calls[0][0] as any;
    expect(message.buttons).toEqual(['업데이트', '나중에']);
    expect(message.detail).toContain('0.7.6 → 0.7.8');
    expect(message.detail).toContain('새 문서 시작과 붙여넣기');
    expect(message.detail).toContain('새 업데이트');
    expect(message.detail).not.toContain('이미 설치한 변경 내용');
    expect(f.openUpdater).not.toHaveBeenCalled();
    expect(f.quit).not.toHaveBeenCalled();
  });
  it.each(['0.7.8', '0.7.9', '1.0.0'])('does not prompt when installed version %s is current or newer', async currentVersion => {
    const f = fixture({ currentVersion });
    await f.check();
    expect(f.showMessageBox).not.toHaveBeenCalled();
    expect(f.quit).not.toHaveBeenCalled();
  });
  it('compares numeric version components rather than string order', async () => {
    const f = fixture({ currentVersion: '0.7.9', fetchImpl: async () => new Response(envelope(release({ version: '0.7.10',
      supportedVersions: ['0.7.9'],
      artifact: { url: artifactURL.replace('0.7.8', '0.7.10'), size: 10, sha256: 'a'.repeat(64) },
      history: [{ version: '0.7.10', notes: ['숫자 버전 비교'] }] }))) });
    await f.check();
    expect(f.showMessageBox).toHaveBeenCalledTimes(1);
  });
  it('ignores a payload changed after signing without interrupting the editor', async () => {
    const signed = JSON.parse(envelope());
    signed.payload = Buffer.from(JSON.stringify(release({ version: '9.0.0' }))).toString('base64');
    const f = fixture({ fetchImpl: async () => new Response(JSON.stringify(signed)) });
    await expect(f.check()).resolves.toBeUndefined();
    expect(f.showMessageBox).not.toHaveBeenCalled();
    expect(f.quit).not.toHaveBeenCalled();
  });
  it.each([
    { version: '0.7.8-beta' }, { version: '0.07.8' }, { version: '9007199254740992.0.0' },
    { supportedVersions: [] }, { supportedVersions: ['0.7.6', '0.7.6'] }, { supportedVersions: ['0.7.8'] },
    { supportedVersions: ['0.1234567.0'] },
    { artifact: { url: 'https://example.org/updates/0.7.8/payload.zip', size: 1, sha256: 'a'.repeat(64) } },
    { artifact: { url: artifactURL.replace('https:', 'http:'), size: 1, sha256: 'a'.repeat(64) } },
    { artifact: { url: artifactURL + '?redirect=elsewhere', size: 1, sha256: 'a'.repeat(64) } },
    { artifact: { url: artifactURL, size: -1, sha256: 'a'.repeat(64) } },
    { artifact: { url: artifactURL, size: 1, sha256: 'A'.repeat(64) } },
    { history: [{ version: '0.7.8', notes: [''] }] },
    { history: [{ version: '0.7.8', notes: Array(21).fill('too many notes') }] },
  ])('rejects signed but invalid update metadata %j', value => {
    expect(() => load().verifyFeed(envelope(release(value)), config)).toThrow();
  });
  it('rejects noncanonical base64 and the wrong public key', () => {
    const signed = JSON.parse(envelope());
    signed.signature += '\n';
    expect(() => load().verifyFeed(JSON.stringify(signed), config)).toThrow();
    expect(() => load().verifyFeed(envelope(), { ...config, publicKey: Buffer.alloc(32).toString('base64') })).toThrow();
  });
  it.each(['offline', 'http', 'oversized-header', 'oversized-stream'])('keeps editing available on %s failure', async mode => {
    const f = fixture({ fetchImpl: async () => {
      if (mode === 'offline') throw new Error('network unreachable');
      if (mode === 'http') return new Response('not available', { status: 503 });
      if (mode === 'oversized-header') return new Response('{}', { headers: { 'content-length': '999999999' } });
      return new Response('x'.repeat(128 * 1024 + 1));
    } });
    await expect(f.check()).resolves.toBeUndefined();
    expect(f.showMessageBox).not.toHaveBeenCalled();
    expect(f.openUpdater).not.toHaveBeenCalled();
    expect(f.quit).not.toHaveBeenCalled();
  });
  it('aborts the request after eight seconds without prompting', async () => {
    vi.useFakeTimers();
    const f = fixture({ fetchImpl: (_: string, options: RequestInit) => new Promise((_, reject) => {
      options.signal!.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    }) });
    const pending = f.check();
    await vi.advanceTimersByTimeAsync(8000);
    await pending;
    expect(f.showMessageBox).not.toHaveBeenCalled();
    expect(f.quit).not.toHaveBeenCalled();
  });
  it('also applies the eight second limit while a response body is stalled', async () => {
    vi.useFakeTimers();
    const f = fixture({ fetchImpl: async (_: string, options: RequestInit) => new Response(new ReadableStream({
      start(controller) {
        options.signal!.addEventListener('abort', () => controller.error(new Error('body aborted')), { once: true });
      },
    })) });
    const pending = f.check();
    await vi.advanceTimersByTimeAsync(8000);
    await pending;
    expect(f.showMessageBox).not.toHaveBeenCalled();
    expect(f.quit).not.toHaveBeenCalled();
  });
  it.each(['headers', 'body'])('allows a retry when the stalled %s ignore abort', async stage => {
    vi.useFakeTimers();
    const f = fixture();
    const cancel = vi.fn();
    let respond!: (response: Response) => void;
    const late = new Promise<Response>(resolve => { respond = resolve; });
    const stream = new Response(new ReadableStream({ cancel }));
    f.fetchImpl.mockImplementationOnce(() => stage === 'headers' ? late : Promise.resolve(stream));
    const done = vi.fn();
    void f.check({ manual: true }).then(done);
    await vi.advanceTimersByTimeAsync(7999);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toHaveBeenCalledOnce();
    expect(f.showMessageBox.mock.calls[0][0].type).toBe('warning');
    await f.check({ manual: true });
    expect(f.fetchImpl).toHaveBeenCalledTimes(2);
    expect(f.showMessageBox.mock.calls[1][0].buttons).toEqual(['업데이트', '나중에']);
    if (stage === 'headers') respond(stream);
    await vi.advanceTimersByTimeAsync(0);
    expect(cancel).toHaveBeenCalledOnce();
    expect(f.showMessageBox).toHaveBeenCalledTimes(2);
    expect(f.quit).not.toHaveBeenCalled();
  });
  it('opens the updater before ordinary quit so existing unsaved-document guards remain active', async () => {
    const f = fixture({ showMessageBox: async () => ({ response: 0 }) });
    await f.check();
    expect(f.events).toEqual(['open', 'quit']);
  });
  it.each(['missing updater', 'launch throws'])('does not quit when the updater cannot open: %s', async failure => {
    const showMessageBox = vi.fn().mockResolvedValueOnce({ response: 0 }).mockResolvedValue({ response: 0 });
    const f = fixture({ showMessageBox, openUpdater: async () => {
      if (failure === 'launch throws') throw new Error('cannot launch');
      return 'updater missing';
    } });
    await f.check();
    expect(f.quit).not.toHaveBeenCalled();
    expect(showMessageBox.mock.calls[1][0]).toMatchObject({ type: 'warning', buttons: ['계속 편집'] });
  });
  it('does not interrupt a document window already closing or destroyed', async () => {
    const f = fixture({ isActive: () => false });
    await f.check();
    expect(f.showMessageBox).not.toHaveBeenCalled();
    expect(f.quit).not.toHaveBeenCalled();
  });
  it('does not launch if the window closed while the update question was open', async () => {
    let active = true;
    const f = fixture({ isActive: () => active, showMessageBox: async () => { active = false; return { response: 0 }; } });
    await f.check();
    expect(f.openUpdater).not.toHaveBeenCalled();
    expect(f.quit).not.toHaveBeenCalled();
  });
  it('does not offer an update requiring a newer macOS version', async () => {
    const f = fixture({ systemVersion: '12.7.6' });
    await f.check();
    expect(f.showMessageBox).not.toHaveBeenCalled();
  });
  it('does not offer a patch when the installed version is outside its supported bases', async () => {
    const f = fixture({ currentVersion: '0.5.1' });
    await f.check();
    expect(f.showMessageBox).not.toHaveBeenCalled();
    expect(f.openUpdater).not.toHaveBeenCalled();
  });
});

describe('manual update checks', () => {
  it('can check repeatedly after the automatic startup check completes', async () => {
    const f = fixture();
    await f.check();
    await f.check({ manual: true });
    await f.check({ manual: true });
    await f.check();
    expect(f.fetchImpl).toHaveBeenCalledTimes(3);
    expect(f.showMessageBox).toHaveBeenCalledTimes(3);
  });
  it.each([
    ['0.7.8', '최신 버전의 재글을 사용하고 있습니다.'],
    ['0.7.9', '설치된 재글이 서버에서 제공하는 버전보다 최신입니다.'],
  ])('reports installed %s accurately without offering a downgrade', async (currentVersion, message) => {
    const f = fixture({ currentVersion });
    await f.check({ manual: true });
    expect(f.showMessageBox).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      type: 'info', message, buttons: ['확인'],
      detail: expect.stringContaining(`설치된 버전: ${currentVersion}\n서버 최신 버전: 0.7.8`),
    }));
    expect(f.openUpdater).not.toHaveBeenCalled();
    expect(f.quit).not.toHaveBeenCalled();
  });
  it.each(['network', 'verification'])('reports a %s failure only when explicitly requested and permits retry', async mode => {
    const fetchImpl = vi.fn(async () => {
      if (mode === 'network') throw new Error('offline');
      return new Response('{}');
    });
    const f = fixture({ fetchImpl });
    await f.check();
    expect(f.showMessageBox).not.toHaveBeenCalled();
    await f.check({ manual: true });
    expect(f.showMessageBox).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      type: 'warning', message: '업데이트 정보를 확인하지 못했습니다.', buttons: ['확인'],
    }));
    fetchImpl.mockImplementation(async () => new Response(envelope()));
    await f.check({ manual: true });
    expect(f.showMessageBox.mock.calls[1][0]).toMatchObject({ buttons: ['업데이트', '나중에'] });
  });
  it.each(['current', 'error'])('coalesces manual clicks with a pending automatic %s check and shows a result', async mode => {
    let finish!: (response: Response) => void;
    const fetchImpl = vi.fn(() => new Promise<Response>(resolve => { finish = resolve; }));
    const f = fixture({ currentVersion: '0.7.8', fetchImpl });
    const automatic = f.check();
    const manual = f.check({ manual: true });
    const repeated = f.check({ manual: true });
    finish(new Response(mode === 'current' ? envelope() : '{}'));
    await Promise.all([automatic, manual, repeated]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(f.showMessageBox).toHaveBeenCalledTimes(1);
    expect(f.showMessageBox.mock.calls[0][0].type).toBe(mode === 'current' ? 'info' : 'warning');
  });
  it('does not start another request or dialog while the previous dialog is still open', async () => {
    let dismiss!: (result: { response: number }) => void;
    const showMessageBox = vi.fn(() => new Promise<{ response: number }>(resolve => { dismiss = resolve; }));
    const f = fixture({ showMessageBox });
    const first = f.check({ manual: true });
    await vi.waitFor(() => expect(showMessageBox).toHaveBeenCalledTimes(1));
    const second = f.check({ manual: true });
    expect(f.fetchImpl).toHaveBeenCalledTimes(1);
    dismiss({ response: 1 });
    await Promise.all([first, second]);
    expect(showMessageBox).toHaveBeenCalledTimes(1);
  });
  it.each([
    [{ currentVersion: '0.5.1' }, '최신 전체 설치본'],
    [{ systemVersion: '12.7.6' }, 'macOS 13.0 이상'],
  ])('explains why a newer version cannot be applied: %j', async (options, explanation) => {
    const f = fixture(options);
    await f.check({ manual: true });
    expect(f.showMessageBox).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(f.showMessageBox.mock.calls[0][0])).toContain(explanation);
    expect(f.openUpdater).not.toHaveBeenCalled();
    expect(f.quit).not.toHaveBeenCalled();
  });
  it('does not reject a fire-and-forget check if native dialogs also fail', async () => {
    const f = fixture({ fetchImpl: async () => { throw new Error('offline'); },
      showMessageBox: async () => { throw new Error('window destroyed'); } });
    await expect(f.check({ manual: true })).resolves.toBeUndefined();
    await expect(f.check({ manual: true })).resolves.toBeUndefined();
  });
  it('keeps manual results silent after the document window is closed', async () => {
    const f = fixture({ currentVersion: '0.7.8', isActive: () => false });
    await f.check({ manual: true });
    expect(f.showMessageBox).not.toHaveBeenCalled();
  });
});
describe('periodic and postponed update checks', () => {
  function store() {
    const saved: { version?: string } = {};
    return { saved, loadPostponed: vi.fn(async () => saved.version), savePostponed: vi.fn(async (version: string) => { saved.version = version; }) };
  }
  const newer = () => release({ version: '0.7.9', artifact: { url: artifactURL.replace('0.7.8', '0.7.9'), size: 1, sha256: 'b'.repeat(64) },
    history: [{ version: '0.7.9', notes: ['실행 중에도 새 버전을 알려 줍니다.'] }, ...release().history] });
  it('after 나중에 stays quiet for that version, across launches, until a newer one appears', async () => {
    const s = store();
    const f = fixture(s);
    await f.check();
    expect(s.saved.version).toBe('0.7.8');
    await f.check({ periodic: true });
    expect(f.fetchImpl).toHaveBeenCalledTimes(2);
    expect(f.showMessageBox).toHaveBeenCalledTimes(1);
    const relaunched = fixture(s);
    await relaunched.check();
    expect(relaunched.showMessageBox).not.toHaveBeenCalled();
    relaunched.fetchImpl.mockImplementation(async () => new Response(envelope(newer())));
    await relaunched.check({ periodic: true });
    expect(relaunched.showMessageBox).toHaveBeenCalledOnce();
    expect(relaunched.showMessageBox.mock.calls[0][0]).toMatchObject({ message: '재글 0.7.9 업데이트가 있습니다.', buttons: ['업데이트', '나중에'] });
    expect(s.saved.version).toBe('0.7.9');
  });
  it('still answers the menu for a postponed version', async () => {
    const s = store(); s.saved.version = '0.7.8';
    const f = fixture(s);
    await f.check({ manual: true });
    expect(f.showMessageBox).toHaveBeenCalledOnce();
    expect(f.showMessageBox.mock.calls[0][0]).toMatchObject({ buttons: ['업데이트', '나중에'] });
  });
  it('does not postpone when 업데이트 is chosen, and survives a broken store', async () => {
    const s = store();
    const f = fixture({ ...s, showMessageBox: vi.fn(async () => ({ response: 0 })) });
    await f.check();
    expect(s.savePostponed).not.toHaveBeenCalled();
    expect(f.openUpdater).toHaveBeenCalledOnce();
    const broken = fixture({ loadPostponed: vi.fn(async () => { throw new Error('unreadable'); }), savePostponed: vi.fn(async () => { throw new Error('read-only'); }) });
    await expect(broken.check()).resolves.toBeUndefined();
    expect(broken.showMessageBox).toHaveBeenCalledOnce();
  });
  it('stays silent when a periodic check fails', async () => {
    const f = fixture({ fetchImpl: vi.fn(async () => { throw new Error('offline'); }) });
    await f.check({ periodic: true });
    expect(f.showMessageBox).not.toHaveBeenCalled();
  });
});

it('answers manual checks arriving while a postponed version is being read', async () => {
  let resume!: (version: string) => void;
  const loadPostponed = vi.fn(() => new Promise<string>(resolve => { resume = resolve; }));
  const f = fixture({ loadPostponed });
  const automatic = f.check({ periodic: true });
  await vi.waitFor(() => expect(loadPostponed).toHaveBeenCalledOnce());
  const clicks = [f.check({ manual: true }), f.check({ manual: true })];
  resume('0.7.8');
  await Promise.all([automatic, ...clicks]);
  expect(f.fetchImpl).toHaveBeenCalledOnce();
  expect(f.showMessageBox).toHaveBeenCalledOnce();
  expect(f.showMessageBox.mock.calls[0][0].message).toContain('0.7.8');
});

it('does not prompt a closed window after a delayed postponed-version read', async () => {
  let active = true;
  const f = fixture({ isActive: () => active, loadPostponed: async () => { active = false; } });
  await f.check();
  expect(f.showMessageBox).not.toHaveBeenCalled();
  expect(f.quit).not.toHaveBeenCalled();
});

it('answers one manual request after a slow postponement write', async () => {
  let finish!: () => void;
  const savePostponed = vi.fn(async () => {}).mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
  const f = fixture({ savePostponed });
  const first = f.check();
  await vi.waitFor(() => expect(savePostponed).toHaveBeenCalledOnce());
  const clicks = [f.check({ manual: true }), f.check({ manual: true })];
  finish();
  await Promise.all([first, ...clicks]);
  expect(f.showMessageBox).toHaveBeenCalledTimes(2);
  expect(f.fetchImpl).toHaveBeenCalledTimes(2);
});

it('refuses a numeric release date that the native updater cannot decode', async () => {
  const body = envelope(release({ history: [{ version: '0.7.8', date: 20270101, notes: ['새해'] }] }));
  const f = fixture({ fetchImpl: async () => new Response(body), showMessageBox: async () => ({ response: 0 }) });
  await f.check();
  expect(f.openUpdater).not.toHaveBeenCalled();
  expect(f.quit).not.toHaveBeenCalled();
});

it('passes newest-first notes with topics, and drops only a malformed topic list', async () => {
  const history = [{ version: '0.7.7', notes: ['가', '나'], topics: ['표', '표'] }, { version: '0.7.8', date: '2026-11-02', notes: ['다', '라'], topics: ['저장'] },
    { version: '0.7.6', notes: ['이미 설치한 변경 내용'] }];
  const f = fixture({ fetchImpl: async () => new Response(envelope(release({ history }))) });
  await f.check();
  expect((f.showMessageBox.mock.calls[0][0] as any).update).toEqual({ version: '0.7.8', currentVersion: '0.7.6', entries: [
    { version: '0.7.8', date: '2026-11-02', notes: ['다', '라'], topics: undefined },
    { version: '0.7.7', date: undefined, notes: ['가', '나'], topics: ['표', '표'] }] });
});
