import { cp, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { updaterVersion } from './package-options.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const output = path.resolve(process.argv[2] || path.join(root, 'release/updater', updaterVersion));
const run = (command, args) => {
  const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
  if (result.status !== 0 || result.error) throw new Error(`${command}: ${result.stderr || result.error}`);
  return result.stdout.trim();
};
if (await stat(output).catch(() => null)) throw new Error(`Output exists: ${output}`);
const product = JSON.parse(await readFile(path.join(root, 'product.json'), 'utf8'));
const config = JSON.parse(await readFile(path.join(root, 'updater/update-config.json'), 'utf8'));
if (!config.feedURL.startsWith('https://') || Buffer.from(config.publicKey, 'base64').length !== 32) throw new Error('Invalid public update config');
await mkdir(path.dirname(output), { recursive: true });
const stage = output + `.building-${process.pid}`;
await mkdir(stage);
try {
  const packageFolder = path.join(stage, '재글 업데이트');
  const app = path.join(packageFolder, '재글 업데이트.app');
  const contents = path.join(app, 'Contents'), resources = path.join(contents, 'Resources');
  const executable = path.join(contents, 'MacOS/JaegeulUpdater');
  await mkdir(path.dirname(executable), { recursive: true });
  await mkdir(resources, { recursive: true });
  const slices = [];
  for (const architecture of ['arm64', 'x86_64']) {
    const binary = path.join(stage, `updater-${architecture}`);
    run('xcrun', ['swiftc', '-swift-version', '5', '-parse-as-library', '-O', '-target', `${architecture}-apple-macos13.0`,
      'updater/UpdaterCore.swift', 'updater/UpdatePresentation.swift', 'updater/UpdateService.swift', 'updater/Updater.swift', '-o', binary]);
    slices.push(binary);
  }
  run('lipo', ['-create', ...slices, '-output', executable]);
  const architectures = run('lipo', ['-archs', executable]).split(/\s+/).sort();
  if (architectures.join(',') !== 'arm64,x86_64') throw new Error('Universal binary required');
  await cp(path.join(root, product.icons.mac), path.join(resources, 'updater.icns'));
  await cp(path.join(root, 'updater/update-config.json'), path.join(resources, 'update-config.json'));
  await writeFile(path.join(contents, 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>${product.updaterBundleId}</string>
<key>CFBundleName</key><string>재글 업데이트</string>
<key>CFBundleDisplayName</key><string>재글 업데이트</string>
<key>CFBundleExecutable</key><string>JaegeulUpdater</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>${updaterVersion}</string>
<key>CFBundleVersion</key><string>${updaterVersion}</string>
<key>CFBundleIconFile</key><string>updater.icns</string>
<key>LSMinimumSystemVersion</key><string>13.0</string>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>\n`);
  run('codesign', ['--force', '--sign', product.macSigningIdentity, '--options', 'runtime', app]);
  run('codesign', ['--verify', '--deep', '--strict', app]);
  const zip = path.join(stage, '재글 업데이트.zip');
  run('/usr/bin/ditto', ['-c', '-k', '--keepParent', '--sequesterRsrc', packageFolder, zip]);
  const report = {
    updaterVersion, feedURL: config.feedURL, architectures,
    app: path.relative(stage, app), archive: path.basename(zip), bytes: (await stat(zip)).size,
    sha256: run('/usr/bin/shasum', ['-a', '256', zip]).split(' ')[0],
    signing: product.macSigningIdentity === '-' ? 'ad-hoc' : 'Apple Development', notarized: false, previousAppAfterSuccess: 'deleted',
  };
  await writeFile(path.join(stage, 'build-report.json'), JSON.stringify(report, null, 2) + '\n');
  for (const slice of slices) await rm(slice);
  await rename(stage, output);
  console.log(JSON.stringify({ output, ...report }, null, 2));
} catch (error) {
  await rm(stage, { recursive: true, force: true });
  throw error;
}
