import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { expect, it } from 'vitest';
import { createDocument, openHwpx, saveHwpx } from '../src/core/hwpx';

it('같은 문단을 편집해도 본문의 CR 문자 참조와 참조 모양의 일반 글자가 유지된다', () => {
  const section = 'Contents/section0.xml';
  const files = unzipSync(createDocument().source);
  files[section] = strToU8(strFromU8(files[section]).replace(
    '<hp:t/>', '<hp:t>첫째&#13;둘째&#xD;셋째 &amp;#13;</hp:t>',
  ));
  const bytes = zipSync(files, { level: 0 });
  const doc = openHwpx(bytes);
  const before = '첫째\r둘째\r셋째 &#13;';
  expect(doc.content.content![0].content![0].text).toBe(before);
  expect(saveHwpx(doc, doc.content)).toEqual(bytes);

  const edited = structuredClone(doc.content);
  const after = before + ' 수정';
  edited.content![0].content![0].text = after;
  const saved = saveHwpx(doc, edited);
  expect(openHwpx(saved).content.content![0].content![0].text).toBe(after);

  // A literal CR would be normalized to LF by standard XML readers.
  const xml = new DOMParser().parseFromString(strFromU8(unzipSync(saved)[section]), 'application/xml');
  expect(xml.getElementsByTagNameNS('*', 't')[0].textContent).toBe(after);
});
