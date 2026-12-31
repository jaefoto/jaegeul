import { detectFormat, hwpToHwpx, parseFileHeader, parseHwp } from 'hwp-convert';
import * as CFB from 'cfb';
import { readCfb } from './cfb-read';
import { Inflate, unzipSync, zipSync, strFromU8, strToU8 } from 'fflate';
import { openHwpx, type HwpxDocument } from './hwpx';
import { restoreHwpSourceFormats } from './hwp-source-format';

// Validate before the upstream parser can skip streams or inflate without a limit.
function preflightHwp(bytes: Uint8Array): number {
  if (detectFormat(bytes) !== 'hwp') { parseHwp(bytes); throw new Error('HWP 문서가 아닙니다.'); }
  const container = readCfb(bytes);
  const header = CFB.find(container, '/FileHeader');
  if (!header) throw new Error('HWP 문서 머리말이 없습니다.');
  const { flags } = parseFileHeader(new Uint8Array(header.content));
  if (flags.encrypted || flags.distribution || flags.drm || flags.publicKeyEncrypted) {
    throw new Error('암호화·보호·배포용 HWP 문서는 가져올 수 없습니다. 일반 HWP 또는 HWPX로 저장해 주세요.');
  }
  const sections = container.FullPaths.filter(name => /\/BodyText\/Section\d+$/.test(name))
    .map(name => Number(name.match(/Section(\d+)$/)![1])).sort((a, b) => a - b);
  if (!sections.length || sections.some((number, index) => number !== index)) {
    throw new Error('HWP 본문 구역 번호가 손상되었습니다. 원본은 변경하지 않았습니다.');
  }
  let total = 0;
  const limit = new Error('HWP 압축 해제 한도(구역당 64MB·전체 256MB)를 초과했습니다. 원본은 변경하지 않았습니다.');
  for (let index = 0; index < container.FullPaths.length; index++) {
    const name = container.FullPaths[index];
    if (container.FileIndex[index].type !== 2 || !/\/(DocInfo|BodyText\/Section\d+|BinData\/BIN[0-9a-f]{4}\.[^/]+)$/i.test(name)) continue;
    const raw = new Uint8Array(container.FileIndex[index].content);
    let size = 0;
    const account = (length: number) => {
      size += length; total += length;
      if (size > 64 * 1024 * 1024 || total > 256 * 1024 * 1024) throw limit;
    };
    if (flags.compressed || /\/BinData\//i.test(name)) {
      try {
        const stream = new Inflate(chunk => account(chunk.length));
        // Small compressed chunks bound each temporary inflation allocation too.
        for (let offset = 0; offset < raw.length; offset += 1024) {
          stream.push(raw.subarray(offset, offset + 1024), offset + 1024 >= raw.length);
        }
      } catch (error) {
        if (error === limit) throw error;
        if (!/\/BinData\//i.test(name)) throw new Error('HWP 본문 압축 데이터를 읽지 못했습니다. 원본은 변경하지 않았습니다.');
        // The conversion engine also accepts uncompressed binary attachments.
        total -= size; size = 0; account(raw.length);
      }
    } else account(raw.length);
  }
  return sections.length;
}

export async function importHwp(bytes: Uint8Array, name: string): Promise<HwpxDocument> {
  if (bytes.length === 0 || bytes.length > 32 * 1024 * 1024) throw new Error('문서는 0바이트보다 크고 32MB 이하여야 합니다.');
  const sectionCount = preflightHwp(bytes);
  const parsed = parseHwp(bytes);
  if (parsed.header.flags.drm || parsed.header.flags.publicKeyEncrypted) throw new Error('보호된 HWP 문서는 가져올 수 없습니다.');
  // The upstream parser can replace a damaged section with an empty section.
  // Refuse that result instead of presenting missing content as a new document.
  if (parsed.sections.length !== sectionCount || parsed.sections.some(section => !section.paragraphs.length)) {
    throw new Error('HWP 본문을 안전하게 읽지 못했습니다. 원본은 변경하지 않았습니다.');
  }
  let converted = await hwpToHwpx(bytes);
  // The converter mistakes COLORREF 0xFFFFFFFF (no shade) for white, and
  // explicit black/white for no shade. Recover this distinction from the HWP.
  const files = unzipSync(converted);
  const header = strFromU8(files['Contents/header.xml']);
  const corrected = header.replace(/<hh:charPr\b[^>]*>/g, tag => {
    const id = /\bid="(\d+)"/.exec(tag)?.[1];
    const color = id === undefined ? undefined : parsed.docInfo.charShapes[Number(id)]?.shadeColor;
    if (color === undefined) return tag;
    const shade = color === 0xffffffff ? 'none' : '#' + [color & 255, color >>> 8 & 255, color >>> 16 & 255].map(n => n.toString(16).padStart(2, '0')).join('').toUpperCase();
    return tag.replace(/\bshadeColor="[^"]*"/, `shadeColor="${shade}"`);
  });
  if (corrected !== header) { files['Contents/header.xml'] = strToU8(corrected); converted = zipSync(files); }
  if (converted.length > 32 * 1024 * 1024) throw new Error('변환된 문서가 32MB를 초과하여 열지 않았습니다. 원본은 변경하지 않았습니다.');
  const formatWarnings: string[] = [];
  converted = restoreHwpSourceFormats(bytes, converted, formatWarnings);
  const doc = openHwpx(converted, `${name.replace(/\.hwpx?$/i, '')} (HWP 변환).hwpx`);
  doc.warnings.push(...formatWarnings);
  doc.importedFrom = name;
  doc.warnings.unshift('원본 HWP는 변경하지 않습니다. 편집 내용은 HWPX로 별도 저장합니다. 변환 시 머리말·꼬리말·각주·고급 개체와 일부 서식이 달라지거나 빠질 수 있으므로 원본과 비교해 주세요.');
  return doc;
}
