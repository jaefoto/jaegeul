import { constants, createReadStream } from 'node:fs';
import { access, copyFile, cp, lstat, mkdir, mkdtemp, readFile, rm, stat, symlink } from 'node:fs/promises';
import childProcess from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { packageArchitecture } from './package-options.mjs';
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Publish only a verified image; never replace an existing installer or edit its source app. */
export async function createInstaller(appPath, outputPath, volumeName) {
  if (process.platform !== 'darwin') throw new Error('DMG creation requires macOS and hdiutil.');
  const app = path.resolve(appPath), output = path.resolve(outputPath);
  if (!app.endsWith('.app') || !(await lstat(app)).isDirectory()) throw new Error('A packaged .app directory is required.');
  await access(path.join(app, 'Contents', 'Info.plist'));
  if (output.startsWith(app + path.sep)) throw new Error('The installer must be outside its source app.');
  try { await access(output); throw new Error(`Installer already exists: ${output}`); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  await mkdir(path.dirname(output), { recursive: true });
  const stage = await mkdtemp(path.join(path.dirname(output), '.dmg-stage-'));
  try {
    const payload = path.join(stage, 'payload'), temporary = path.join(stage, 'installer.dmg');
    await mkdir(payload);
    await cp(app, path.join(payload, path.basename(app)), { recursive: true, dereference: false, verbatimSymlinks: true, preserveTimestamps: true });
    await symlink('/Applications', path.join(payload, 'Applications'));
    const builder = childProcess.spawnSync(path.join(projectRoot, 'tools/dmg-layout-venv/bin/python'),
      [path.join(projectRoot, 'scripts/build-dmg.py'), payload, temporary, volumeName], { stdio: 'inherit' });
    if (builder.error || builder.status !== 0) throw new Error('DMG layout build failed', { cause: builder.error });
    for (const args of [
      // APFS preserves the Unicode path spelling sealed by codesign. HFS+
      // decomposes Korean names and invalidates the outer resource seal.
      ['verify', temporary],
    ]) {
      const result = childProcess.spawnSync('hdiutil', args, { stdio: 'inherit' });
      if (result.error || result.status !== 0) throw new Error(`hdiutil ${args[0]} failed`, { cause: result.error });
    }
    if ((await stat(temporary)).size > 300_000_000) throw new Error('The installer must not exceed 300 MB.');
    await copyFile(temporary, output, constants.COPYFILE_EXCL);
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(output)) hash.update(chunk);
    return { dmg: output, bytes: (await stat(output)).size, sha256: hash.digest('hex') };
  } finally { await rm(stage, { recursive: true, force: true }); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const metadata = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  const product = JSON.parse(await readFile(path.join(root, 'product.json'), 'utf8'));
  const arch = packageArchitecture(process.env.HANCRAFT_PACKAGE_ARCH);
  const name = `${product.name}-darwin-${arch}`;
  const release = path.join(root, 'release', 'versions', metadata.version);
  const app = process.argv[2] || path.join(release, name, `${product.name}.app`);
  // GitHub는 첨부 파일 이름의 한글을 바꾸므로 내려받는 파일은 영문 이름으로 만든다.
  const output = process.argv[3] || path.join(release, `jaegeul-${metadata.version}-${arch}.dmg`);
  const minimum = childProcess.spawnSync('/usr/libexec/PlistBuddy', ['-c', 'Print LSMinimumSystemVersion', path.join(app, 'Contents', 'Info.plist')], { encoding: 'utf8' });
  if (minimum.status !== 0) throw new Error('Cannot read minimum macOS version from the packaged app.');
  const result = await createInstaller(app, output, product.name);
  console.log(JSON.stringify({ ...result, version: metadata.version, architecture: arch, minimumMacOSVersion: minimum.stdout.trim(), signing: '로컬 서명, Apple 공증 없음' }, null, 2));
}
