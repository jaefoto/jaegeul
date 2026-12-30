// @vitest-environment node
import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';

const { parseRelease, createStartupUpdateCheck } = createRequire(import.meta.url)('../electron/update-check.cjs');
const body = '## 바뀐 점\r\n- 첫째\r\n- 둘째\r\n설명 문장';
const json = (values = {}) => JSON.stringify({ tag_name: 'v1.2.0', published_at: '2027-01-02T03:04:05Z', body, ...values });

function fixture(options: Record<string, unknown> = {}) {
  const fetchImpl = vi.fn(async (_url: string, _options: unknown) => new Response(json()));
  const showMessageBox = vi.fn(async (_options: any) => ({ response: 0 }));
  // main.cjs opens the download page and reports the update as canceled, so the document stays open.
  const openUpdater = vi.fn(async () => { throw Object.assign(new Error('opened'), { code: 'UPDATE_CANCELED' }); });
  const quit = vi.fn();
  const check = createStartupUpdateCheck({ repository: 'owner/app', currentVersion: '1.1.0', systemVersion: '14.6.1',
    fetchImpl, showMessageBox, openUpdater, quit, isActive: () => true, ...options });
  return { check, fetchImpl, showMessageBox, openUpdater, quit };
}

describe('GitHub release check', () => {
  it('reads the version, date and bullet lines of the latest release', () => {
    expect(parseRelease(json(), '1.1.0')).toMatchObject({ version: '1.2.0', history: [{ version: '1.2.0', date: '2027-01-02', notes: ['첫째', '둘째'] }] });
    expect(parseRelease(json({ body: null }), '1.1.0').history[0].notes).toHaveLength(1);
    expect(parseRelease(json({ body: '- 항목\n'.repeat(40) }), '1.1.0').history[0].notes).toHaveLength(20);
    for (const tag_name of [undefined, 'latest', 'v1.2', 'v1.2.0-beta']) expect(() => parseRelease(json({ tag_name }), '1.1.0')).toThrow();
  });
  it('opens the download page without closing the document', async () => {
    const f = fixture();
    await f.check();
    expect(f.fetchImpl.mock.calls[0][0]).toBe('https://api.github.com/repos/owner/app/releases/latest');
    expect(f.showMessageBox).toHaveBeenCalledOnce();
    expect(f.showMessageBox.mock.calls[0][0].update).toMatchObject({ version: '1.2.0', currentVersion: '1.1.0' });
    expect(f.openUpdater).toHaveBeenCalledOnce();
    expect(f.quit).not.toHaveBeenCalled();
  });
  it('stays silent at startup but answers the menu when nothing is newer or GitHub cannot be reached', async () => {
    const same = fixture({ currentVersion: '1.2.0' });
    await same.check();
    expect(same.showMessageBox).not.toHaveBeenCalled();
    await same.check({ manual: true });
    expect(same.showMessageBox.mock.calls[0][0].message).toContain('최신 버전');
    const missing = fixture({ fetchImpl: vi.fn(async () => new Response('{}', { status: 404 })) });
    await missing.check();
    expect(missing.showMessageBox).not.toHaveBeenCalled();
    await missing.check({ manual: true });
    expect(missing.showMessageBox.mock.calls[0][0].message).toContain('확인하지 못했습니다');
  });
});
