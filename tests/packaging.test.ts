// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cp, mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { readdirSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs';
import childProcess from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

const directories: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })));
});

describe('portable Mac packaging', () => {
  it('selects universal only when requested and rejects unsupported Mac architectures before packaging', async () => {
    const modulePath = '../scripts/package-options.mjs';
    const { packageArchitecture } = await import(modulePath);
    expect(packageArchitecture(undefined, 'darwin', 'arm64')).toBe('arm64');
    expect(packageArchitecture('universal', 'darwin', 'arm64')).toBe('universal');
    expect(packageArchitecture('x64', 'darwin', 'arm64')).toBe('x64');
    expect(() => packageArchitecture('all', 'darwin', 'arm64')).toThrow();
    expect(() => packageArchitecture('universal', 'linux', 'x64')).toThrow();
  });

  it('stages the editor and Applications shortcut for drag installation', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'hancraft-dmg-test-'));
    directories.push(directory);
    const app = path.join(directory, '재글.app');
    await mkdir(path.join(app, 'Contents', 'MacOS'), { recursive: true });
    await writeFile(path.join(app, 'Contents', 'MacOS', '재글'), 'source-executable-bytes');
    await writeFile(path.join(app, 'Contents', 'Info.plist'), '<plist><dict/></plist>');
    await mkdir(path.join(app, 'Contents', 'Frameworks', 'Electron Framework.framework', 'Versions', 'A'), { recursive: true });
    await symlink('A', path.join(app, 'Contents', 'Frameworks', 'Electron Framework.framework', 'Versions', 'Current'));
    const output = path.join(directory, '재글.dmg');
    const commands: string[][] = [];
    let stagedEntries: string[] = [], frameworkTarget = '', copiedBytes = '';
    // Only the native image builder is faked; the real payload and published file are inspected.
    vi.spyOn(childProcess, 'spawnSync').mockImplementation((command: any, args: any) => {
      commands.push([String(command), ...args]);
      if (command === 'xcrun' && args[0] === 'swiftc') writeFileSync(args[args.indexOf('-o') + 1], 'compiled-installer');
      if (command === 'lipo' && args[0] === '-create') writeFileSync(args[args.indexOf('-output') + 1], 'universal-installer');
      if (command === 'lipo' && args[0] === '-archs') return { status: 0, stdout: 'x86_64 arm64', stderr: '' } as any;
      if (String(command).endsWith('/bin/python')) {
        const payload = args[1];
        stagedEntries = readdirSync(payload).sort();
        frameworkTarget = readlinkSync(path.join(payload, '재글.app', 'Contents', 'Frameworks', 'Electron Framework.framework', 'Versions', 'Current'));
        copiedBytes = readFileSync(path.join(payload, '재글.app', 'Contents', 'MacOS', '재글'), 'utf8');
        writeFileSync(args[2], 'verified-dmg-bytes');
      }
      return { status: 0, stdout: '', stderr: '', output: [], pid: 0, signal: null } as any;
    });
    const modulePath = '../scripts/create-installer.mjs';
    const { createInstaller } = await import(modulePath);
    await createInstaller(app, output, '재글');
    expect(stagedEntries).toEqual(['Applications', '재글.app']);
    expect(frameworkTarget).toBe('A');
    expect(copiedBytes).toBe('source-executable-bytes');
    expect(await readFile(output, 'utf8')).toBe('verified-dmg-bytes');
    const imageCommands = commands.filter(command => command[0] === 'hdiutil');
    expect(imageCommands).toHaveLength(1);
    expect(imageCommands[0].slice(0, 2)).toEqual(['hdiutil', 'verify']);
    expect(await readdir(directory)).toEqual(expect.arrayContaining(['재글.dmg', '재글.app']));
    expect((await readdir(directory)).some(name => name.startsWith('.dmg-stage-'))).toBe(false);
    expect(await readFile(path.join(app, 'Contents', 'MacOS', '재글'), 'utf8')).toBe('source-executable-bytes');
    await expect(createInstaller(app, output, '재글')).rejects.toThrow();
  });

  it('does not publish an image when native verification fails and removes the temporary app copy', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'hancraft-dmg-failure-'));
    directories.push(directory);
    const app = path.join(directory, '재글.app'), output = path.join(directory, '재글.dmg');
    await mkdir(path.join(app, 'Contents'), { recursive: true });
    await writeFile(path.join(app, 'Contents', 'Info.plist'), 'source-plist');
    vi.spyOn(childProcess, 'spawnSync').mockImplementation((command: any, args: any) => {
      if (command === 'xcrun' && args[0] === 'swiftc') writeFileSync(args[args.indexOf('-o') + 1], 'compiled-installer');
      if (command === 'lipo' && args[0] === '-create') writeFileSync(args[args.indexOf('-output') + 1], 'universal-installer');
      if (command === 'lipo' && args[0] === '-archs') return { status: 0, stdout: 'x86_64 arm64', stderr: '' } as any;
      if (String(command).endsWith('/bin/python')) writeFileSync(args[2], 'not-yet-verified');
      return { status: args[0] === 'verify' ? 1 : 0, stdout: '', stderr: '', output: [], pid: 0, signal: null } as any;
    });
    const modulePath = '../scripts/create-installer.mjs';
    const { createInstaller } = await import(modulePath);
    await expect(createInstaller(app, output, '재글')).rejects.toThrow(/verify/);
    expect(await readdir(directory)).toEqual(['재글.app']);
    expect(await readFile(path.join(app, 'Contents', 'Info.plist'), 'utf8')).toBe('source-plist');
  });

  it('refuses existing app or ZIP destinations before touching the packaging stage or preserved bytes', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'hancraft-package-preserve-'));
    directories.push(directory);
    const scripts = path.join(directory, 'scripts');
    await mkdir(scripts);
    await cp(path.resolve('scripts/package.mjs'), path.join(scripts, 'package.mjs'));
    await cp(path.resolve('scripts/package-options.mjs'), path.join(scripts, 'package-options.mjs'));
    await symlink(path.resolve('node_modules'), path.join(directory, 'node_modules'));
    await writeFile(path.join(directory, 'package.json'), JSON.stringify({ version: '9.9.9' }));
    await writeFile(path.join(directory, 'package-lock.json'), JSON.stringify({ packages: {} }));
    await writeFile(path.join(directory, 'product.json'), JSON.stringify({ name: 'Fixture', icons: { mac: 'icon.icns', png: 'icon.png' } }));
    const destination = path.join(directory, 'release', 'versions', '9.9.9', 'Fixture-darwin-arm64');
    const stage = path.join(directory, '.package-stage-arm64');
    await mkdir(stage); await writeFile(path.join(stage, 'sentinel'), 'existing-stage');
    await mkdir(destination, { recursive: true });
    for (const target of [destination, `${destination}.zip`]) {
      if (target.endsWith('.zip')) { await rm(destination, { recursive: true }); await writeFile(target, 'preserved-zip'); }
      const result = childProcess.spawnSync(process.execPath, [path.join(scripts, 'package.mjs')], {
        encoding: 'utf8', env: { ...process.env, HANCRAFT_PACKAGE_ARCH: 'arm64', ELECTRON_OVERRIDE_DIST_PATH: path.join(directory, 'missing-runtime') },
      });
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('already exists');
      expect(await readFile(path.join(stage, 'sentinel'), 'utf8')).toBe('existing-stage');
      if (target.endsWith('.zip')) expect(await readFile(target, 'utf8')).toBe('preserved-zip');
    }
  });
});
