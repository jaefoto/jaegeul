import * as CFB from 'cfb';

const ENDOFCHAIN = -2;
const FREESECT = -1;

// Same arithmetic as the reader's own little-endian helper, including how it
// treats bytes past the end of a short final sector.
function int32(bytes: Uint8Array | undefined, at: number): number {
  if (!bytes) return NaN;
  return ((bytes[at + 3] as number) << 24) + ((bytes[at + 2] as number) << 16) + ((bytes[at + 1] as number) << 8) + (bytes[at] as number);
}

/**
 * Follow the sector chains the way the compound-file reader does and count
 * every step. The reader follows a chain that starts inside another chain
 * without loop detection, and it may walk one chain again for every sector
 * that leads into it. It then copies a stream for every directory entry. A
 * damaged file can therefore make it run forever or copy the same sectors
 * without bound. Ordinary files take about two steps per sector.
 */
export function cfbChainSteps(bytes: Uint8Array, limit: number): number {
  const fail = () => { throw new Error('복합 문서의 섹터 연결이 손상되었습니다.'); };
  if (bytes.length < 512) return 0;
  const major = bytes[26] | bytes[27] << 8;
  const ssz = major === 3 ? 512 : major === 4 ? 4096 : 0;
  if (!ssz) return 0; // The reader rejects or handles this format itself.
  const count = Math.ceil(bytes.length / ssz) - 1;
  if (count < 1) fail();
  const sector = (index: number) => Number.isInteger(index) && index >= 0 && index < count
    ? bytes.subarray((index + 1) * ssz, Math.min(bytes.length, (index + 2) * ssz)) : undefined;
  const header = bytes.subarray(0, 512);
  const dirStart = int32(header, 48);
  const fat: number[] = [];
  for (let j = 0; j < 109; j++) {
    const q = int32(header, 76 + j * 4);
    if (q < 0) break;
    fat[j] = q;
  }
  // DIFAT chain: one more sector per counted entry, like the reader's recursion.
  let difat = int32(header, 68), remaining = int32(header, 72), hops = 0;
  for (;;) {
    if (difat === ENDOFCHAIN) { if (remaining !== 0) fail(); break; }
    if (difat === FREESECT) break;
    const data = sector(difat);
    if (!data) break;
    for (let i = 0; i < (ssz >>> 2) - 1; i++) {
      const q = int32(data, i * 4);
      if (q === ENDOFCHAIN) break;
      fat.push(q);
    }
    if (remaining < 1) break;
    if (++hops > count) fail();
    difat = int32(data, ssz - 4);
    remaining--;
  }
  let steps = 0;
  const next = (j: number) => {
    if (++steps > limit) fail();
    const data = sector(fat[Math.floor(j * 4 / ssz)]);
    return data ? int32(data, (j * 4) & (ssz - 1)) : NaN;
  };
  // Chains collected before reading the directory.
  const heads = new Map<number, number[]>();
  const checked = new Set<number>();
  for (let i = 0; i < count; i++) {
    let k = i + dirStart;
    if (k >= count) k -= count;
    if (checked.has(k)) continue;
    const seen = new Set<number>(), nodes: number[] = [];
    for (let j = k; j >= 0;) {
      seen.add(j); checked.add(j); nodes.push(j);
      j = next(j);
      if (seen.has(j)) break;
    }
    heads.set(k, nodes);
  }
  // Directory entries of 4096 bytes or more start a chain of their own.
  const directory = heads.get(dirStart);
  if (!directory) return steps;
  const parts = directory.map(sector).filter((part): part is Uint8Array => !!part);
  const data = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  parts.reduce((offset, part) => { data.set(part, offset); return offset + part.length; }, 0);
  for (let at = 0; at + 128 <= data.length; at += 128) {
    const type = data[at + 66];
    const start = int32(data, at + 116), size = int32(data, at + 120);
    if ((size < 0 && start < 0) || type === 5 || !(size >= 4096)) continue;
    let nodes = heads.get(start);
    if (!nodes) {
      nodes = [];
      for (let j = start; j >= 0;) { nodes.push(j); j = next(j); }
      heads.set(start, nodes);
    }
    // The reader copies the stream once per entry, even when entries share a chain.
    steps += Math.min(nodes.length, Math.ceil(size / ssz));
    if (steps > limit) fail();
  }
  return steps;
}

/** Read a compound file after checking that its chains stay within a linear budget. */
export function readCfb(bytes: Uint8Array): CFB.CFB$Container {
  const sectorBytes = bytes[26] === 4 ? 4096 : 512;
  cfbChainSteps(bytes, 4 * Math.ceil(bytes.length / sectorBytes) + 4096);
  return CFB.read(bytes, { type: 'buffer' });
}
