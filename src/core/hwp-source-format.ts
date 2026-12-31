import * as CFB from 'cfb';
import { readCfb } from './cfb-read';
import { inflateSync, unzipSync, zipSync, strFromU8, strToU8 } from 'fflate';
import { child, elements, localName, parseXml, type XmlElement } from './xml';

interface RecordData { tag: number; level: number; data: DataView }
// Called after import's bounded decompression preflight. Record lengths are still
// checked here so damaged metadata cannot silently attach a different object's format.
function records(bytes: Uint8Array): RecordData[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), result: RecordData[] = [];
  for (let offset = 0; offset < bytes.length;) {
    if (offset + 4 > bytes.length) throw new Error('HWP 서식 레코드 머리말이 손상되었습니다.');
    const header = view.getUint32(offset, true); offset += 4;
    let size = header >>> 20;
    if (size === 4095) { if (offset + 4 > bytes.length) throw new Error('HWP 확장 레코드가 손상되었습니다.'); size = view.getUint32(offset, true); offset += 4; }
    if (offset + size > bytes.length) throw new Error('HWP 서식 레코드 크기가 손상되었습니다.');
    result.push({ tag: header & 1023, level: header >>> 10 & 1023, data: new DataView(bytes.buffer, bytes.byteOffset + offset, size) });
    offset += size;
  }
  return result;
}
function descendants(root: XmlElement, name: string): XmlElement[] {
  return elements(root).flatMap(el => [...(localName(el.name) === name ? [el] : []), ...descendants(el, name)]);
}
function attributes(tag: string, changes: Record<string, number | string>): string {
  for (const [name, value] of Object.entries(changes)) {
    const pattern = new RegExp(`\\b${name}="[^"]*"`);
    tag = pattern.test(tag) ? tag.replace(pattern, `${name}="${value}"`) : tag.replace(/\/?>(?=$)/, match => ` ${name}="${value}"${match}`);
  }
  return tag;
}

/** Restore source metadata discarded by the converter, never change the HWP or BinData. */
export function restoreHwpSourceFormats(source: Uint8Array, converted: Uint8Array, warnings: string[]): Uint8Array {
  const container = readCfb(source);
  const compressed = !!(CFB.find(container, '/FileHeader')!.content[36] & 1);
  const stream = (path: string) => {
    const bytes = new Uint8Array(CFB.find(container, path)!.content);
    return records(compressed ? inflateSync(bytes) : bytes);
  };
  const files = unzipSync(converted);
  let changed = false;
  const setXml = (path: string, xml: string) => {
    if (xml !== strFromU8(files[path])) { files[path] = strToU8(xml); changed = true; }
  };
  for (const path of Object.keys(files).filter(p => /^Contents\/section\d+\.xml$/.test(p))) {
    const section = Number(/section(\d+)/.exec(path)![1]), sourceRecords = stream(`/BodyText/Section${section}`);
    const tables: { rows: number; cols: number; fill: number }[] = [];
    const pictures = new Map<string, { width: number; height: number; inline: number }[]>();
    const controls: { level: number; data: DataView; id: number }[] = [];
    for (const rec of sourceRecords) {
      while (controls.length && controls.at(-1)!.level >= rec.level) controls.pop();
      if (rec.tag === 71 && rec.data.byteLength >= 4) controls.push({ level: rec.level, data: rec.data, id: rec.data.getUint32(0, true) });
      // Converter omits header/footer/notes from the body. Exclude their metadata too.
      if (controls.some(c => [0x68656164, 0x666f6f74, 0x666e2020, 0x656e2020].includes(c.id))) continue;
      if (rec.tag === 77 && rec.data.byteLength >= 20) {
        const rows = rec.data.getUint16(4, true), cols = rec.data.getUint16(6, true), offset = 18 + rows * 2;
        if (offset + 2 <= rec.data.byteLength) tables.push({ rows, cols, fill: rec.data.getUint16(offset, true) });
      }
      if (rec.tag === 85 && rec.data.byteLength >= 73) {
        const control = controls.slice().reverse().find(c => c.id === 0x67736f20);
        if (!control || control.data.byteLength < 24 || rec.level > control.level + 3) continue;
        const id = `image${rec.data.getUint16(71, true)}`, list = pictures.get(id) ?? [];
        list.push({ width: control.data.getUint32(16, true), height: control.data.getUint32(20, true), inline: control.data.getUint32(4, true) & 1 }); pictures.set(id, list);
      }
    }
    const xml = strFromU8(files[path]), root = parseXml(xml), edits: { start: number; end: number; value: string }[] = [];
    const convertedTables = descendants(root, 'tbl');
    if (tables.length === convertedTables.length && tables.every((t, i) => Number(convertedTables[i].attrs.rowCnt) === t.rows && Number(convertedTables[i].attrs.colCnt) === t.cols)) {
      convertedTables.forEach((el, i) => { if (tables[i].fill) edits.push({ start: el.start, end: el.openEnd, value: attributes(xml.slice(el.start, el.openEnd), { borderFillIDRef: tables[i].fill + 2 }) }); });
    } else if (tables.length || convertedTables.length) warnings.push('원본과 변환본의 표 구조가 달라 전체 표 배경을 복원하지 않았습니다. 원본과 비교해 주세요.');
    const convertedPictures = descendants(root, 'pic');
    for (const [id, sizes] of pictures) {
      const matching = convertedPictures.filter(el => descendants(el, 'img')[0]?.attrs.binaryItemIDRef === id);
      if (sizes.length !== matching.length) { warnings.push('그림 원본의 참조 개수가 달라 지정 크기를 복원하지 않았습니다. 원본과 비교해 주세요.'); continue; }
      matching.forEach((el, i) => {
        const size = sizes[i]; if (!size.width || !size.height || size.width >= 750000 || size.height >= 750000) return;
        for (const name of ['sz', 'curSz']) { const target = child(el, name); if (target) edits.push({ start: target.start, end: target.openEnd, value: attributes(xml.slice(target.start, target.openEnd), { width: size.width, height: size.height }) }); }
        const pos = child(el, 'pos'); if (pos) edits.push({ start: pos.start, end: pos.openEnd, value: attributes(xml.slice(pos.start, pos.openEnd), { treatAsChar: size.inline }) });
      });
    }
    let restored = xml;
    for (const edit of edits.sort((a, b) => b.start - a.start)) restored = restored.slice(0, edit.start) + edit.value + restored.slice(edit.end);
    setXml(path, restored);
  }
  return changed ? zipSync(files) : converted;
}
