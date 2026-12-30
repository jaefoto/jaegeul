// @vitest-environment node
import type { JSONContent } from '@tiptap/core';
import { strToU8, zipSync } from 'fflate';
import { expect, it } from 'vitest';
import { openHwpx } from '../src/core/hwpx';
import { importOffice } from '../src/core/office-import';

const text = (node: JSONContent): string => node.type === 'hardBreak' ? '\n' : node.text ?? (node.content ?? []).map(text).join('');
const box = (word: string) => `<w:txbxContent>
  <w:p><w:r><w:t>${word}</w:t></w:r><w:del w:id="2" w:author="작성자"><w:r><w:delText>취소</w:delText></w:r></w:del></w:p>
  <w:p><w:r><w:t>금요일</w:t></w:r></w:p>
</w:txbxContent>`;
const vml = (word: string) => `<w:pict><v:shape id="box"><v:textbox>${box(word)}</v:textbox></v:shape></w:pict>`;
const shapeNS = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';
const drawing = (word: string) => `<w:drawing><wp:inline>
  <wp:extent cx="914400" cy="457200"/><wp:docPr id="1" name="상자"/>
  <a:graphic><a:graphicData uri="${shapeNS}"><wps:wsp>
    <wps:cNvSpPr txBox="1"/><wps:spPr/><wps:txbx>${box(word)}</wps:txbx><wps:bodyPr/>
  </wps:wsp></a:graphicData></a:graphic>
</wp:inline></w:drawing>`;
const alternate = (requires: string, choice: string, fallback: string) => `<mc:AlternateContent>
  <mc:Choice Requires="${requires}">${drawing(choice)}</mc:Choice>
  <mc:Fallback>${vml(fallback)}</mc:Fallback>
</mc:AlternateContent>`;

const grouped = (prefix: 'wpc' | 'wpg') => {
  const ns = 'http://schemas.microsoft.com/office/word/2010/wordprocessing' + (prefix === 'wpc' ? 'Canvas' : 'Group');
  const tag = prefix === 'wpc' ? 'wpc:wpc' : 'wpg:wgp';
  return `<mc:AlternateContent xmlns:${prefix}="${ns}">
    <mc:Choice Requires="${prefix}"><w:drawing><wp:inline><a:graphic><a:graphicData uri="${ns}">
      <${tag}><wps:wsp><wps:txbx>${box('제출')}</wps:txbx></wps:wsp></${tag}>
    </a:graphicData></a:graphic></wp:inline></w:drawing></mc:Choice>
    <mc:Fallback><w:pict><v:shape><v:imagedata/></v:shape></w:pict></mc:Fallback>
  </mc:AlternateContent>`;
};

it.each([
  ['plain', '<w:t>제출</w:t><w:br/><w:t>금요일</w:t>'],
  ['VML', vml('제출')],
  ['canvas only', grouped('wpc')],
  ['group only', grouped('wpg')],
  ['separate runs', '</w:r><w:r>' + drawing('제출') + '</w:r><w:r>'],
  ['explicit breaks', '<w:br/>' + drawing('제출') + '<w:br/>'],
  ['DrawingML', drawing('제출')],
  ['matching branches', alternate('wps', '제출', '제출')],
  ['supported choice', alternate('wps', '제출', '이전 내용')],
  ['unsupported choice', alternate('wps future', '미지원', '제출')],
])('preserves visible DOCX text once in reading order on HWPX reopen (%s)', async (kind, content) => {
  const only = kind.endsWith('only');
  const run = only ? content : `<w:t>앞</w:t>${content}<w:t>뒤</w:t>`;
  const bytes = zipSync({
    '[Content_Types].xml': strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    'word/document.xml': strToU8(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
      xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"
      xmlns:v="urn:schemas-microsoft-com:vml" xmlns:wps="${shapeNS}" xmlns:future="urn:example:future"
      xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
      xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
      <w:body><w:p><w:r>${run}</w:r></w:p></w:body>
    </w:document>`),
  });
  const result = await importOffice(bytes, '제출일.docx');
  expect(text(openHwpx(result.bytes).content)).toBe(only ? '제출\n금요일' :
    kind === 'plain' ? '앞제출\n금요일뒤' : '앞\n제출\n금요일\n뒤');
  expect(result.warnings.filter(msg => /글\s*상자|텍스트\s*상자/.test(msg))).toHaveLength(kind === 'plain' ? 0 : 1);
});
