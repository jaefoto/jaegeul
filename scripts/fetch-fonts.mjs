// 한컴 공식 내려받기 페이지에서 받은 함초롬체 압축 파일에서 글꼴 4개를 꺼내 public/fonts/hamchorom에 넣는다.
// 사용: npm run fonts -- ~/Downloads/HancomFont.zip
// manifest.json에 적힌 SHA-256과 다른 파일은 쓰지 않는다.
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { unzipSync } from 'fflate';

if (!process.argv[2]) throw new Error('내려받은 압축 파일의 위치를 적어 주세요. 예: npm run fonts -- ~/Downloads/HancomFont.zip');
const folder = new URL('../public/fonts/hamchorom/', import.meta.url);
const { files } = JSON.parse(await readFile(new URL('manifest.json', folder), 'utf8'));
const wanted = new Map(files.map(font => [font.sha256, font.file]));
const entries = unzipSync(await readFile(process.argv[2]), { filter: entry => /\.ttf$/i.test(entry.name) });
for (const bytes of Object.values(entries)) {
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (!wanted.has(sha256)) continue;
  await writeFile(new URL(wanted.get(sha256), folder), bytes);
  console.log(`확인: ${wanted.get(sha256)}`);
  wanted.delete(sha256);
}
if (wanted.size) throw new Error(`압축 파일에서 찾지 못한 글꼴: ${[...wanted.values()].join(', ')}`);
