import { access, mkdir, mkdtemp, realpath, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const headerNames = ['node_api.h', 'node_api_types.h', 'js_native_api.h', 'js_native_api_types.h'];

async function headers() {
  const executable = await realpath(process.execPath);
  const version = process.versions.node;
  for (const directory of [path.resolve(path.dirname(executable), '../include/node'), path.join(homedir(), 'Library/Caches/node-gyp', version, 'include/node'), path.join(homedir(), '.cache/node-gyp', version, 'include/node'), path.join(root, 'native/.headers', version)]) {
    try { await Promise.all(headerNames.map(name => access(path.join(directory, name)))); return directory; } catch { /* try the next public-header cache */ }
  }
  const directory = path.join(root, 'native/.headers', version);
  await mkdir(directory, { recursive: true });
  for (const name of headerNames) {
    const response = await fetch(`https://raw.githubusercontent.com/nodejs/node/v${version}/src/${name}`, { signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error(`Cannot download public Node N-API header: ${name}`);
    await writeFile(path.join(directory, name), await response.text());
  }
  return directory;
}
function run(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`Native window-controls ${command} failed: ${result.stderr || result.error || result.status}`);
  return result.stdout.trim();
}
export async function buildWindowControls() {
  if (process.platform !== 'darwin') return;
  const directory = path.join(root, 'native');
  const temporary = await mkdtemp(path.join(directory, '.build-'));
  try {
    const includes = await headers();
    const outputs = [];
    for (const architecture of ['arm64', 'x86_64']) {
      const output = path.join(temporary, `${architecture}.node`); outputs.push(output);
      run('xcrun', ['clang++', '-std=c++17', '-fobjc-arc', '-fPIC', '-shared', '-undefined', 'dynamic_lookup', '-DNAPI_VERSION=8', '-mmacosx-version-min=13.0', '-arch', architecture, '-framework', 'AppKit', '-framework', 'QuartzCore', '-I', includes, path.join(directory, 'window-controls.mm'),
        // 없으면 빌드한 폴더의 전체 경로(사용자 이름 포함)가 파일에 남는다.
        '-install_name', '@rpath/window-controls.node', '-o', output]);
    }
    const binary = path.join(temporary, 'window-controls.node');
    run('lipo', ['-create', ...outputs, '-output', binary]);
    const actual = run('lipo', ['-archs', binary]).split(/\s+/).sort();
    if (actual.join(',') !== 'arm64,x86_64') throw new Error('Window-controls addon is not universal.');
    await rename(binary, path.join(directory, 'window-controls.node'));
    console.log('Built universal public AppKit window controls (macOS13+).');
  } finally { await rm(temporary, { recursive: true, force: true }); }
}
if (import.meta.url === pathToFileURL(process.argv[1] || '').href) await buildWindowControls();
