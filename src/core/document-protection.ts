import * as CFB from 'cfb';
import { readCfb } from './cfb-read';
import { strFromU8, unzipSync } from 'fflate';

// The embedded editor's byte export does not carry the source password.
// Inspect only the public container flags, before transferring the input.
export function sourceFlags(bytes: Uint8Array) {
  const flags = (passwordMarked: boolean, tracked = false, distribution = false) => ({ passwordMarked, tracked, distribution });
  try {
    if (bytes.length >= 128 && new TextDecoder().decode(bytes.subarray(0, 17)) === 'HWP Document File') {
      // HWP 3 document information follows the 30-byte signature.
      return flags(new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint16(30 + 96, true) !== 0);
    }
    if (bytes.length >= 512 && bytes[0] === 0xd0 && bytes[1] === 0xcf) {
      const header = CFB.find(readCfb(bytes), '/FileHeader');
      if (!header || header.content.length < 40) return flags(true);
      // The HWP 5 FileHeader flags at byte 36 are little-endian. The tracking
      // bit indicates risk, not the number of revisions in the document.
      const attributes = header.content[36] | (header.content[37] << 8);
      return flags((attributes & 0x02) !== 0, (attributes & 0x4000) !== 0, (attributes & 0x04) !== 0);
    }
    if (bytes.length >= 22 && bytes[0] === 0x50 && bytes[1] === 0x4b) {
      const manifest = 'META-INF/manifest.xml';
      // unzipSync keys its result by name. Inspect each copy independently
      // so an ordinary second manifest cannot hide a protected first one.
      let count = 1;
      for (let index = 0; index < count; index++) {
        let seen = 0;
        const files = unzipSync(bytes, { filter(file) {
          if (file.name !== manifest) return false;
          if (seen >= 2 || file.originalSize > 2 * 1024 * 1024) throw new Error('문서 보호 정보를 확인하지 못했습니다.');
          return seen++ === index;
        } });
        if (files[manifest] && /encryption-data/i.test(strFromU8(files[manifest]))) return flags(true);
        count = seen;
      }
      return flags(false);
    }
    return flags(false);
  } catch {
    // An unrecognized protection state must never enable an automatic overwrite.
    return flags(true);
  }
}
