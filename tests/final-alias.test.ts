// @vitest-environment node
import { link, mkdir, mkdtemp, readFile, readlink, realpath, rename, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { desktopHarness } from './fixtures/desktopHarness';

async function fixture() {
  const dir = await mkdtemp(path.join(tmpdir(), 'jaegeul-alias-'));
  const parent = path.join(dir, '자료Work'.normalize('NFD'));
  const file = path.join(parent, '원본.hwpx');
  const alias = path.join(dir, '바로가기.hwpx');
  const before = await readFile('samples/01-korean.hwpx');
  const edited = await readFile('samples/03-table.hwpx');
  await mkdir(parent);
  await writeFile(file, before);
  await symlink(file, alias);
  const { electron, handlers, event } = desktopHarness();
  const open = () => {
    electron.dialog.showOpenDialog.mockResolvedValueOnce({ filePaths: [alias] });
    return handlers.get('hancraft:open')!(event);
  };
  const save = (revision: string) => handlers.get('hancraft:save')!(event, [...edited], path.basename(alias),
    { mode: 'save', path: alias, revision });
  return { dir, parent, file, alias, before, edited, open, save };
}

it('explains a dangling link when opening or saving and leaves it untouched', async () => {
  const { dir, file, alias, open, save } = await fixture();
  try {
    const { revision } = await open();
    await unlink(file);
    await expect.soft(save(revision)).rejects.toThrow(/다른 이름으로 저장/);
    await expect.soft(open()).rejects.toThrow(/링크|연결/);
    expect(await readlink(alias)).toBe(file);
    await expect(stat(file)).rejects.toMatchObject({ code: 'ENOENT' });
  } finally { await rm(dir, { recursive: true, force: true }); }
});

it.skipIf(process.platform !== 'darwin')('accepts a case and normalization change of the same parent on APFS', async t => {
  const { dir, parent, file, alias, edited, open, save } = await fixture();
  try {
    const renamed = path.join(dir, '자료work'.normalize('NFC'));
    if (!await stat(renamed).catch(() => undefined)) t.skip('The volume distinguishes these spellings.');
    const { revision } = await open();
    const original = await realpath(alias);
    await rename(parent, renamed);
    const current = path.join(renamed, path.basename(file));
    expect((await stat(file)).ino).toBe((await stat(current)).ino);
    expect(await realpath(alias)).not.toBe(original);
    await expect(save(revision)).resolves.toMatchObject({ path: alias });
    expect(await readlink(alias)).toBe(file);
    expect((await readFile(current)).equals(edited)).toBe(true);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

it('rejects redirection to a different hard link even when both point to the same inode', async () => {
  const { dir, file, alias, before, open, save } = await fixture();
  try {
    const other = path.join(dir, '다른 이름.hwpx');
    await link(file, other);
    const { revision } = await open();
    await unlink(alias);
    await symlink(other, alias);
    await expect(save(revision)).rejects.toThrow(/다른 이름으로 저장/);
    expect((await readFile(file)).equals(before)).toBe(true);
    expect((await readFile(other)).equals(before)).toBe(true);
    expect(await readlink(alias)).toBe(other);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
