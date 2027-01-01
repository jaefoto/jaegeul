import { packager } from '@electron/packager';
import { cp, lstat, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { zstdCompressSync, zstdDecompressSync, constants as zlibConstants } from 'node:zlib';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { packageArchitecture, updaterVersion } from './package-options.mjs';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const architecture = packageArchitecture(process.env.HANCRAFT_PACKAGE_ARCH);
const stage = path.join(root, `.package-stage-${architecture}`);
const metadata = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
const electronVersion = require('electron/package.json').version;

// Keep the actual licenses of bundled production dependencies in the artifact.
const lock = JSON.parse(await readFile(path.join(root, 'package-lock.json'), 'utf8'));
const product = JSON.parse(await readFile(path.join(root, 'product.json'), 'utf8'));
const productName = product.name;
const signingIdentity = process.env.HANCRAFT_MAC_SIGNING_IDENTITY || product.macSigningIdentity;
const packageName = process.platform === 'darwin' ? product.editor : productName;
const releaseDirectory = path.join(root, 'release', 'versions', metadata.version);
const updaterApp = path.join(root, 'release/updater', updaterVersion, '재글 업데이트/재글 업데이트.app');
const destination = path.join(releaseDirectory, `${productName}-${process.platform}-${architecture}`);
const generatedDestination = path.join(releaseDirectory, `${packageName}-${process.platform}-${architecture}`);
async function requireUnused(target) {
  try { await lstat(target); throw new Error(`Package destination already exists: ${target}`); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}
for (const target of new Set([destination, `${destination}.zip`, generatedDestination])) await requireUnused(target);

let minimumMacOSVersion;
if (process.platform === 'darwin') {
  const runtimePlist = path.resolve(require('electron'), '..', '..', 'Info.plist');
  const minimum = spawnSync('/usr/libexec/PlistBuddy', ['-c', 'Print LSMinimumSystemVersion', runtimePlist], { encoding: 'utf8' });
  if (minimum.status !== 0 || !/^\d+(\.\d+){1,2}$/.test(minimum.stdout.trim()))
    throw new Error('Cannot determine the Electron runtime minimum macOS version.');
  minimumMacOSVersion = minimum.stdout.trim();
  console.log(`Minimum macOS: ${minimumMacOSVersion}`);
}

// signingIdentity '-'는 이름과 메일이 들어가지 않는 로컬 서명이다.
if (!product.icons?.mac || !product.icons?.png) throw new Error('새 브랜드 PNG/ICNS 경로를 product.json에 확정한 뒤 포장해 주세요.');
const notices = ['# Third-party notices\n\nElectron and Chromium notices: LICENSE.electron.txt and LICENSES.chromium.html in the same Contents/Resources folder as app.asar.\n\n본 제품은 한컴의 HWP 문서 파일(.hwp) 공개 문서를 참고하여 개발하였습니다.\n'];
for (const [dependencyPath, info] of Object.entries(lock.packages)) {
  if (!dependencyPath.startsWith('node_modules/') || info.dev) continue;
  const directory = path.join(root, dependencyPath);
  let dependency;
  try { dependency = JSON.parse(await readFile(path.join(directory, 'package.json'), 'utf8')); }
  catch (error) { if (info.optional && error.code === 'ENOENT') continue; throw error; }
  notices.push(`\n## ${dependency.name} ${dependency.version}\nLicense: ${dependency.license || info.license || 'See package license'}\n`);
  const licenses = (await readdir(directory)).filter((name) => /^(license|licence|copying|notice)(\.|$)/i.test(name));
  for (const name of licenses) notices.push(await readFile(path.join(directory, name), 'utf8'));
  if (dependency.name === 'pdfjs-dist') {
    for (const assetLicense of ['cmaps/LICENSE', 'standard_fonts/LICENSE_FOXIT', 'standard_fonts/LICENSE_LIBERATION']) {
      notices.push(`\n### PDF.js asset notice: ${assetLicense}\n`);
      notices.push(await readFile(path.join(directory, assetLicense), 'utf8'));
    }
  }
}
if (process.platform === 'darwin') {
  const { buildWindowControls } = await import('./build-window-controls.mjs');
  await buildWindowControls();
  if (!(await stat(updaterApp).catch(() => null))) {
    const built = spawnSync(process.execPath, [path.join(root, 'scripts/build-updater.mjs')], { cwd: root, stdio: 'inherit' });
    if (built.status !== 0) throw new Error('Updater build failed');
  }
  // 같은 버전 번호의 다른 판이나 이전 피드 설정을 담은 빌드를 재사용하지 않습니다.
  const contents = path.join(updaterApp, 'Contents');
  const info = key => spawnSync('/usr/libexec/PlistBuddy', ['-c', `Print ${key}`, path.join(contents, 'Info.plist')], { encoding: 'utf8' }).stdout?.trim();
  const embedded = JSON.parse(await readFile(path.join(contents, 'Resources/update-config.json'), 'utf8'));
  const config = JSON.parse(await readFile(path.join(root, 'updater/update-config.json'), 'utf8'));
  if (info('CFBundleIdentifier') !== product.updaterBundleId || info('CFBundleShortVersionString') !== updaterVersion ||
      embedded.feedURL !== config.feedURL || embedded.publicKey !== config.publicKey)
    throw new Error('Updater identity, version or feed configuration mismatch. Rebuild the updater.');
}
await rm(stage, { recursive: true, force: true });
await mkdir(stage);
try {
  await cp(path.join(root, 'dist'), path.join(stage, 'dist'), { recursive: true });
  // Store the official 함초롬 TTFs zstd-compressed (112 MB -> ~39 MB). electron/hancom-fonts.cjs readAppFile
  // restores the original bytes; check them against the official manifest before dropping the TTF.
  const fontDirectory = path.join(stage, 'dist/fonts/hamchorom');
  const fontManifest = JSON.parse(await readFile(path.join(fontDirectory, 'manifest.json'), 'utf8'));
  const { bundledFontEntry } = require('../electron/hancom-fonts.cjs');
  const bundledFaces = {};
  for (const font of fontManifest.files) {
    const source = path.join(fontDirectory, font.file);
    const packed = zstdCompressSync(await readFile(source), { params: { [zlibConstants.ZSTD_c_compressionLevel]: 19 } });
    bundledFaces[font.file] = await bundledFontEntry(font, zstdDecompressSync(packed));
    await writeFile(`${source}.zst`, packed);
    await rm(source);
  }
  await writeFile(path.join(fontDirectory, 'catalog-v1.json'), JSON.stringify(bundledFaces));
  if (process.platform === 'darwin') {
    await mkdir(path.join(stage, 'native'));
    await cp(path.join(root, 'native/window-controls.node'), path.join(stage, 'native/window-controls.node'));
  }
  await mkdir(path.join(stage, 'electron'));
  await mkdir(path.join(stage, 'updater'));
  await cp(path.join(root, 'updater/update-config.json'), path.join(stage, 'updater/update-config.json'));
  for (const name of (await readdir(path.join(root, 'electron'))).filter(name => name.endsWith('.cjs') || name === 'webfonts.json')) {
    await cp(path.join(root, 'electron', name), path.join(stage, 'electron', name));
  }
  await cp(path.join(root, 'LICENSE'), path.join(stage, 'LICENSE'));
  await cp(path.join(root, 'product.json'), path.join(stage, 'product.json'));
  await cp(path.join(root, 'docs/ASSET_NOTICES.md'), path.join(stage, 'ASSET_NOTICES.md'));
  await writeFile(path.join(stage, 'THIRD_PARTY_NOTICES.md'), notices.join('\n'));
  await writeFile(path.join(stage, 'package.json'), JSON.stringify({
    name: 'hancraft', productName, version: metadata.version,
    description: 'Open source Korean document editor',
    main: 'electron/main.cjs', license: 'MIT',
  }, null, 2));
  const destinations = await packager({
    dir: stage, name: packageName, appBundleId: product.bundleId,
    appCategoryType: 'public.app-category.productivity',
    platform: process.platform, arch: architecture, electronVersion,
    out: releaseDirectory, overwrite: false, asar: { unpack: '**/*.node' },
    prune: false, executableName: productName,
    icon: path.join(root, process.platform === 'darwin' ? product.icons.mac : product.icons.png),
    darwinDarkModeSupport: true,
    ...(minimumMacOSVersion ? { extendInfo: {
      LSMinimumSystemVersion: minimumMacOSVersion,
      JaegeulBuildTimestamp: new Date().toISOString(),
      JaegeulBuildDate: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()),
      CFBundleDocumentTypes: [{
        CFBundleTypeName: 'HWPX 문서', CFBundleTypeRole: 'Editor', LSHandlerRank: 'Alternate',
        LSItemContentTypes: ['com.haansoft.hancomofficeviewer.mac.hwpx', 'org.hancraft.hwpx'], CFBundleTypeExtensions: ['hwpx'],
      }, {
        CFBundleTypeName: 'HWP 문서 (HWPX로 가져오기)', CFBundleTypeRole: 'Viewer', LSHandlerRank: 'Alternate',
        LSItemContentTypes: ['com.haansoft.hancomofficeviewer.mac.hwp', 'org.hancraft.hwp'], CFBundleTypeExtensions: ['hwp'],
      }, {
        CFBundleTypeName: 'Word 문서 (HWPX로 가져오기)', CFBundleTypeRole: 'Viewer', LSHandlerRank: 'Alternate',
        LSItemContentTypes: ['org.openxmlformats.wordprocessingml.document'], CFBundleTypeExtensions: ['docx'],
      }, {
        CFBundleTypeName: 'PDF 문서 (텍스트 가져오기)', CFBundleTypeRole: 'Viewer', LSHandlerRank: 'Alternate',
        LSItemContentTypes: ['com.adobe.pdf'], CFBundleTypeExtensions: ['pdf'],
      }],
      UTImportedTypeDeclarations: [{
        UTTypeIdentifier: 'org.hancraft.hwpx', UTTypeDescription: 'HWPX 문서',
        UTTypeConformsTo: ['public.data', 'public.composite-content'],
        UTTypeTagSpecification: { 'public.filename-extension': ['hwpx'], 'public.mime-type': ['application/hwp+zip'] },
      }, {
        UTTypeIdentifier: 'org.hancraft.hwp', UTTypeDescription: 'HWP 문서',
        UTTypeConformsTo: ['public.data', 'public.composite-content'],
        UTTypeTagSpecification: { 'public.filename-extension': ['hwp'], 'public.mime-type': ['application/x-hwp'] },
      }],
    } } : {}),
    ...(architecture === 'universal' ? { osxUniversal: { mergeASARs: true } } : {}),
  });
  for (const packagedDestination of destinations) {
    let finalDestination = packagedDestination;
    if (process.platform === 'darwin' && packageName !== productName) {
      // Electron locates helpers by CFBundleName. Let Packager create a matching
      // short internal name/helper tree, then rename only the outer containers.
      await requireUnused(destination);
      await rename(path.join(packagedDestination, `${packageName}.app`), path.join(packagedDestination, `${productName}.app`));
      await rename(packagedDestination, destination);
      finalDestination = destination;
    }
    console.log(`Portable application: ${finalDestination}`);
    if (process.platform === 'darwin') {
      const bundledApp = path.join(finalDestination, `${productName}.app`);
      // 앱만 옮겨도 고지가 함께 가도록 앱 안에도 넣는다.
      await cp(path.join(finalDestination, 'LICENSE'), path.join(bundledApp, 'Contents/Resources/LICENSE.electron.txt'));
      await cp(path.join(finalDestination, 'LICENSES.chromium.html'), path.join(bundledApp, 'Contents/Resources/LICENSES.chromium.html'));
      // Keep the online updater available even if the user deletes the downloaded installer.
      await cp(updaterApp, path.join(bundledApp, 'Contents/Resources/JaegeulUpdater.app'), { recursive: true, dereference: false });
      // 빌드한 사람의 폴더 경로가 배포본에 섞여 나가지 않게 한다. ASAR는 압축하지 않으므로 그대로 찾을 수 있다.
      for (const name of await readdir(path.join(bundledApp, 'Contents/Resources'), { recursive: true })) {
        if (/\.(asar|node)$/.test(name) && (await stat(path.join(bundledApp, 'Contents/Resources', name))).isFile()
          && (await readFile(path.join(bundledApp, 'Contents/Resources', name))).includes(homedir()))
          throw new Error(`홈 폴더 경로가 들어 있습니다: ${name}`);
      }
      for (const args of [['--force', '--deep', '--sign', signingIdentity, bundledApp], ['--verify', '--deep', '--strict', bundledApp]]) {
        const signed = spawnSync('codesign', args, { encoding: 'utf8' });
        if (signed.status !== 0) throw new Error('Application code signing failed: ' + signed.stderr);
      }
      const archive = `${finalDestination}.zip`;
      const result = spawnSync('ditto', ['-c', '-k', '--keepParent', path.join(finalDestination, `${productName}.app`), archive], { stdio: 'inherit' });
      if (result.status !== 0) throw new Error('ZIP packaging failed');
      console.log(`ZIP: ${archive}`);
    }
  }
} finally {
  await rm(stage, { recursive: true, force: true });
}
