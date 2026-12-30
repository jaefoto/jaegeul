#!/usr/bin/env python3
"""Create or validate HANCRAFT's original, deterministic HWPX fixtures."""
from pathlib import Path
import hashlib
import sys
import unittest
import xml.etree.ElementTree as ET
import zipfile
from xml.sax.saxutils import escape

ROOT = Path(__file__).resolve().parents[1]
SAMPLES = ROOT / 'samples'
HP = 'http://www.hancom.co.kr/hwpml/2011/paragraph'
HH = 'http://www.hancom.co.kr/hwpml/2011/head'
FIXTURES = ['01-korean.hwpx', '02-mixed-format.hwpx', '03-table.hwpx',
            '04-multiple-paragraphs.hwpx', '05-opaque-preservation.hwpx',
            '06-inline-controls.hwpx', '07-merged-table.hwpx', '08-two-sections.hwpx',
            '09-mixed-page-sizes.hwpx']
ORIGINAL_FIXTURE_SHA256 = [
    '309f5a1fae09f79116cfc495d7b504df8de2381b36cc576d39b9239c89f1a4bc',
    '42184368b18090bef8246288c3fa35b500bd2ace8ff310b017912104b23bf84e',
    '77f956cb4f337845ce902dd97ba82ea791fa116b5b0e8eacaedd8fe717fae7e6',
    '35bd4ecf41f45fadc8542b90ba695f8aabb60829246d47d476cf1808b272c892',
    'f529b96e371a2a24337d46b16e4af2166f252e844089df4b0be1b21eee2ccb60',
    '5cbc80720dd914221d7a831da3f8f0ce36397c37d433d3da903eec469387e8e7',
    '1963fbfedc84437f6f9be065d362fdc034b9e315788410a518f89bff2a8637c4',
    'e7d821973ca65a52321891563aa1396ed9fffe442abb987704a2cf7aef0ae1b2',
]

NS = ('xmlns:hp="' + HP + '" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" '
      'xmlns:hh="' + HH + '" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"')
LANGS = ['hangul', 'latin', 'hanja', 'japanese', 'other', 'symbol', 'user']


def xml(body):
    return ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' + body).encode('utf-8')


def language_attrs(value):
    return ' '.join(f'{lang}="{value}"' for lang in LANGS)


def make_header(section_count=1):
    fontfaces = ''.join(f'<hh:fontface lang="{lang.upper()}" fontCnt="1">'
                       '<hh:font id="0" face="Arial" type="TTF" isEmbedded="0"/>'
                       '</hh:fontface>' for lang in LANGS)
    border = ('<hh:slash type="NONE" Crooked="0" isCounter="0"/>'
              '<hh:backSlash type="NONE" Crooked="0" isCounter="0"/>' +
              ''.join(f'<hh:{edge} type="SOLID" width="0.12 mm" color="#B8C5D1"/>'
                      for edge in ['leftBorder', 'rightBorder', 'topBorder', 'bottomBorder', 'diagonal']))
    chars = []
    for i, mark in enumerate(['', '<hh:bold/>', '<hh:italic/>',
                              '<hh:underline type="BOTTOM" shape="SOLID" color="#20344A"/>']):
        chars.append(f'<hh:charPr id="{i}" height="1100" textColor="#20344A" shadeColor="none" '
                     'useFontSpace="0" useKerning="0" symMark="NONE" borderFillIDRef="1">'
                     f'<hh:fontRef {language_attrs(0)}/><hh:ratio {language_attrs(100)}/>'
                     f'<hh:spacing {language_attrs(0)}/><hh:relSz {language_attrs(100)}/>'
                     f'<hh:offset {language_attrs(0)}/>{mark}<hh:strikeout shape="NONE" color="#000000"/>'
                     '<hh:outline type="NONE"/><hh:shadow type="NONE" color="#000000" offsetX="0" offsetY="0"/>'
                     '</hh:charPr>')
    paras = []
    for i, align in enumerate(['LEFT', 'CENTER', 'RIGHT', 'JUSTIFY']):
        paras.append(f'<hh:paraPr id="{i}" tabPrIDRef="0" condense="0" fontLineHeight="0" '
                     'snapToGrid="1" suppressLineNumbers="0" checked="0">'
                     f'<hh:align horizontal="{align}" vertical="BASELINE"/>'
                     '<hh:heading type="NONE" idRef="0" level="0"/>'
                     '<hh:breakSetting breakLatinWord="KEEP_WORD" breakNonLatinWord="BREAK_WORD" '
                     'widowOrphan="0" keepWithNext="0" keepLines="0" pageBreakBefore="0" lineWrap="BREAK"/>'
                     '<hh:autoSpacing eAsianEng="0" eAsianNum="0"/><hh:margin>' +
                     ''.join(f'<hc:{edge} value="0" unit="HWPUNIT"/>' for edge in ['intent', 'left', 'right', 'prev', 'next']) +
                     '</hh:margin><hh:lineSpacing type="PERCENT" value="160" unit="HWPUNIT"/>'
                     '<hh:border borderFillIDRef="1" offsetLeft="0" offsetRight="0" offsetTop="0" '
                     'offsetBottom="0" connect="0" ignoreMargin="0"/></hh:paraPr>')
    return xml(f'<hh:head {NS} version="1.5" secCnt="{section_count}">'
               '<hh:beginNum page="1" footnote="1" endnote="1" pic="1" tbl="1" equation="1"/>'
               f'<hh:refList><hh:fontfaces itemCnt="7">{fontfaces}</hh:fontfaces>'
               f'<hh:borderFills itemCnt="1"><hh:borderFill id="1" threeD="0" shadow="0" '
               f'centerLine="NONE" breakCellSeparateLine="0">{border}</hh:borderFill></hh:borderFills>'
               f'<hh:charProperties itemCnt="4">{"".join(chars)}</hh:charProperties>'
               '<hh:tabProperties itemCnt="1"><hh:tabPr id="0" autoTabLeft="0" autoTabRight="0"/></hh:tabProperties>'
               f'<hh:paraProperties itemCnt="4">{"".join(paras)}</hh:paraProperties>'
               '<hh:styles itemCnt="1"><hh:style id="0" type="PARA" name="기본" engName="Normal" '
               'paraPrIDRef="0" charPrIDRef="0" nextStyleIDRef="0" langID="1042" lockForm="0"/></hh:styles>'
               '</hh:refList><hh:compatibleDocument targetProgram="HWP201X"><hh:layoutCompatibility/>'
               '</hh:compatibleDocument><hh:docOption><hh:linkinfo path="" pageInherit="0" footnoteInherit="0"/>'
               '</hh:docOption></hh:head>')


SECTION_PROPERTIES = ('<hp:secPr id="0" textDirection="HORIZONTAL" spaceColumns="0" tabStop="8000" '
    'tabStopVal="4000" tabStopUnit="HWPUNIT" outlineShapeIDRef="0" memoShapeIDRef="0" '
    'textVerticalWidthHead="0" masterPageCnt="0"><hp:grid lineGrid="0" charGrid="0" wonggojiFormat="0"/>'
    '<hp:startNum pageStartsOn="BOTH" page="0" pic="0" tbl="0" equation="0"/>'
    '<hp:visibility hideFirstHeader="0" hideFirstFooter="0" hideFirstMasterPage="0" '
    'border="SHOW_ALL" fill="SHOW_ALL" hideFirstPageNum="0" hideFirstEmptyLine="0" showLineNumber="0"/>'
    '<hp:pagePr landscape="WIDELY" width="59528" height="84189" gutterType="LEFT_ONLY">'
    '<hp:margin header="2835" footer="2835" gutter="0" left="5669" right="5669" top="5669" bottom="5669"/>'
    '</hp:pagePr></hp:secPr><hp:ctrl><hp:colPr id="0" type="NEWSPAPER" layout="LEFT" '
    'colCount="1" sameSz="1" sameGap="0"/></hp:ctrl>')


def paragraph(text='', ident=1, char=0, align=0, first=False, runs=None, extra='', section_properties=SECTION_PROPERTIES):
    if runs is None:
        runs = [(text, char)]
    content = ''.join(f'<hp:run charPrIDRef="{style}">'
                      f'{section_properties if first and index == 0 else ""}'
                      f'<hp:t>{escape(value)}</hp:t>{extra if index == 0 else ""}</hp:run>'
                      for index, (value, style) in enumerate(runs))
    # Cached positions are deliberately omitted; document readers calculate layout.
    return (f'<hp:p id="{ident}" paraPrIDRef="{align}" styleIDRef="0" pageBreak="0" '
            f'columnBreak="0" merged="0">{content}</hp:p>')


def make_table(merged=False, cell_width=24095, ident=1000, cell_ident=100):
    cells = [['항목', '수량'], ['사과', '3'], ['배', '2']]
    rows = []
    for row, values in enumerate(cells):
        row_cells = []
        for col, text in enumerate(values):
            if merged and row == 0 and col == 1:
                continue
            span = 2 if merged and row == 0 else 1
            if span == 2:
                text = '병합한 제목 셀'
            row_cells.append('<hp:tc name="" header="0" hasMargin="1" protect="0" editable="0" dirty="0" '
                'borderFillIDRef="1"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" '
                'vertAlign="CENTER" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" '
                'hasTextRef="0" hasNumRef="0">' + paragraph(text, ident=cell_ident + row * 2 + col) +
                f'</hp:subList><hp:cellAddr colAddr="{col}" rowAddr="{row}"/>'
                f'<hp:cellSpan colSpan="{span}" rowSpan="1"/><hp:cellSz width="{cell_width * span}" height="2400"/>'
                '<hp:cellMargin left="400" right="400" top="300" bottom="300"/></hp:tc>')
        rows.append('<hp:tr>' + ''.join(row_cells) + '</hp:tr>')
    return (f'<hp:tbl id="{ident}" zOrder="0" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" '
            'textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="CELL" repeatHeader="1" '
            'rowCnt="3" colCnt="2" cellSpacing="0" borderFillIDRef="1" noAdjust="0">'
            f'<hp:sz width="{cell_width * 2}" widthRelTo="ABSOLUTE" height="7200" heightRelTo="ABSOLUTE" protect="0"/>'
            '<hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" '
            'vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>'
            '<hp:outMargin left="0" right="0" top="0" bottom="0"/>'
            '<hp:inMargin left="400" right="400" top="300" bottom="300"/>' + ''.join(rows) + '</hp:tbl>')


def generate():
    SAMPLES.mkdir(exist_ok=True)
    sections = [
        paragraph('안녕하세요. HANCRAFT 한글 문서 시험입니다.', first=True),
        paragraph(first=True, runs=[('기본 글씨 · ', 0), ('굵게', 1), (' · ', 0), ('기울임', 2),
                                   (' · ', 0), ('밑줄', 3), (' · English 123 & <XML>', 0)]),
        paragraph('과일 수량표', first=True) + paragraph(ident=2, extra=make_table()),
        paragraph('HANCRAFT 문단 시험', first=True, align=1) + paragraph('왼쪽 문단입니다.', ident=2) +
        paragraph('가운데 문단입니다.', ident=3, align=1) + paragraph('오른쪽 문단입니다.', ident=4, align=2) +
        paragraph('빈 줄 다음에도 한글과 English 123이 유지됩니다.', ident=5),
        paragraph('이 문서는 미지원 데이터의 바이트 보존을 시험합니다.', first=True),
        paragraph('책갈피 앞', first=True,
                  extra='<hp:ctrl><hp:bookmark name="HANCRAFT_BOOKMARK_SENTINEL"/></hp:ctrl>') +
        paragraph('탭 앞\u0001탭 뒤\u0002다음 줄', ident=2).replace('\u0001',
            '<hp:tab width="4000" leader="0" type="1"/>').replace('\u0002', '<hp:lineBreak/>') +
        paragraph('', ident=3),
        paragraph('병합 셀 시험', first=True) + paragraph(ident=2, extra=make_table(merged=True)),
        paragraph('첫 번째 구역입니다.', first=True),
    ]
    for index, name in enumerate(FIXTURES[:8]):
        section = xml(f'<hs:sec {NS}>{sections[index]}</hs:sec>')
        text = '\n'.join(t.text or '' for t in ET.fromstring(section).iter(f'{{{HP}}}t'))
        entries = {
            'mimetype': b'application/hwp+zip',
            'version.xml': xml('<hv:HCFVersion xmlns:hv="http://www.hancom.co.kr/hwpml/2011/version" '
                'tagetApplication="WORDPROCESSOR" major="5" minor="1" micro="1" buildNumber="0" '
                'os="10" xmlVersion="1.5" application="HANCRAFT" appVersion="0.1.0"/>'),
            'Contents/header.xml': make_header(2 if index == 7 else 1),
            'Contents/section0.xml': section,
            'Preview/PrvText.txt': text.encode('utf-8'),
            'META-INF/container.xml': xml('<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container">'
                '<rootfiles><rootfile full-path="Contents/content.hpf" media-type="application/hwpml-package+xml"/>'
                '<rootfile full-path="Preview/PrvText.txt" media-type="text/plain"/></rootfiles></container>'),
            'META-INF/manifest.xml': xml('<manifest xmlns="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"/>'),
        }
        if index == 4:
            entries['Custom/opaque.xml'] = xml('<synthetic xmlns="urn:hancraft:test:opaque" '
                'sentinel="HANCRAFT_SYNTHETIC_SENTINEL"><payload>보존할 사용자 정의 데이터</payload></synthetic>')
            entries['BinData/opaque.bin'] = bytes(range(256))
        if index == 7:
            entries['Contents/section1.xml'] = xml(f'<hs:sec {NS}>' +
                paragraph('두 번째 구역입니다. 구역별 내용이 유지됩니다.', first=True) + '</hs:sec>')
            entries['settings.xml'] = xml('<ha:HWPApplicationSetting '
                'xmlns:ha="http://www.hancom.co.kr/hwpml/2011/app">'
                '<ha:CaretPosition listIDRef="0" paraIDRef="0" pos="0"/></ha:HWPApplicationSetting>')
            entries['Preview/PrvText.txt'] += '\n두 번째 구역입니다. 구역별 내용이 유지됩니다.'.encode('utf-8')
        manifest = ''.join(f'<opf:item id="{ident}" href="{path}" media-type="{media}"/>'
            for ident, path, media in [('header', 'Contents/header.xml', 'application/xml'),
                                       ('section0', 'Contents/section0.xml', 'application/xml')] +
            ([('opaqueXML', 'Custom/opaque.xml', 'application/xml'),
              ('opaqueBinary', 'BinData/opaque.bin', 'application/octet-stream')] if index == 4 else []) +
            ([('section1', 'Contents/section1.xml', 'application/xml'),
              ('settings', 'settings.xml', 'application/xml')] if index == 7 else []))
        entries['Contents/content.hpf'] = xml('<opf:package xmlns:opf="http://www.idpf.org/2007/opf/" '
            'version="" unique-identifier="" id=""><opf:metadata>'
            f'<opf:title>HANCRAFT synthetic fixture {index + 1}</opf:title><opf:language>ko</opf:language>'
            '<opf:meta name="creator" content="text">HANCRAFT fixture generator</opf:meta>'
            f'</opf:metadata><opf:manifest>{manifest}</opf:manifest><opf:spine>'
            '<opf:itemref idref="header" linear="yes"/><opf:itemref idref="section0" linear="yes"/>' +
            ('<opf:itemref idref="section1" linear="yes"/>' if index == 7 else '') +
            '</opf:spine></opf:package>')
        with zipfile.ZipFile(SAMPLES / name, 'w') as archive:
            for path, data in entries.items():
                info = zipfile.ZipInfo(path, date_time=(2026, 1, 1, 0, 0, 0))
                info.compress_type = zipfile.ZIP_STORED if path == 'mimetype' else zipfile.ZIP_DEFLATED
                archive.writestr(info, data)
        print(f'Created {name}')
    generate_mixed_page_sample()


def generate_mixed_page_sample():
    """Three independent secPr geometries, with portrait raw axes retained.

    The second page uses the established HWPX NARROWLY display-axis convention;
    none of the original eight fixtures is changed by this addition.
    """
    hwp = lambda mm: round(mm * 7200 / 25.4)
    pages = [
        ('WIDELY', 210, 297, 30, 30, 20, 20, 10, 10, 140),
        ('NARROWLY', 210, 297, 40, 15, 15, 20, 5, 10, 200),
        ('WIDELY', 148, 210, 20, 20, 15, 15, 5, 5, 90),
    ]
    section_entries = {}
    preview = []
    for index, (direction, width, height, left, right, top, bottom, header, footer, table_width) in enumerate(pages):
        page = (f'<hp:pagePr landscape="{direction}" width="{hwp(width)}" height="{hwp(height)}" gutterType="LEFT_ONLY">'
                f'<hp:margin header="{hwp(header)}" footer="{hwp(footer)}" gutter="0" left="{hwp(left)}" '
                f'right="{hwp(right)}" top="{hwp(top)}" bottom="{hwp(bottom)}"/></hp:pagePr>')
        start = SECTION_PROPERTIES.index('<hp:pagePr ')
        end = SECTION_PROPERTIES.index('</hp:pagePr>') + len('</hp:pagePr>')
        properties = (SECTION_PROPERTIES[:start] + page + SECTION_PROPERTIES[end:]).replace('id="0"', f'id="{index}"', 1)
        base = (index + 1) * 1000
        long_text = (f'{index + 1}구역의 서로 다른 용지와 여백을 확인합니다. '
                     '한국어 문장은 실제 본문 폭에서 자연스럽게 줄바꿈되어야 합니다. '
                     '구역을 오가도 내용과 표의 위치가 유지되는지 살펴봅니다. ') * 18
        body = (paragraph(f'{index + 1}구역 용지·여백 시험', ident=base, first=True, char=1, section_properties=properties) +
                paragraph(long_text, ident=base + 1) +
                paragraph(f'{index + 1}구역 명시적 첫 줄\u0002명시적 둘째 줄: 한글과 English 123이 유지됩니다.', ident=base + 2)
                    .replace('\u0002', '<hp:lineBreak/>') +
                paragraph(f'{index + 1}구역 표', ident=base + 3,
                          extra=make_table(cell_width=hwp(table_width) // 2, ident=base + 100, cell_ident=base + 200)) +
                paragraph(f'{index + 1}구역 끝. 다음 구역의 용지 설정과 독립적입니다.', ident=base + 4))
        data = xml(f'<hs:sec {NS}>{body}</hs:sec>')
        section_entries[f'Contents/section{index}.xml'] = data
        for t in ET.fromstring(data).iter(f'{{{HP}}}t'):
            preview.append((t.text or '') + ''.join(('\n' if child.tag == f'{{{HP}}}lineBreak' else '')
                           + (child.tail or '') for child in t))
    entries = {
        'mimetype': b'application/hwp+zip',
        'version.xml': xml('<hv:HCFVersion xmlns:hv="http://www.hancom.co.kr/hwpml/2011/version" '
            'tagetApplication="WORDPROCESSOR" major="5" minor="1" micro="1" buildNumber="0" '
            'os="10" xmlVersion="1.5" application="HANCRAFT" appVersion="0.5.0"/>'),
        'Contents/header.xml': make_header(3),
        **section_entries,
        'Preview/PrvText.txt': '\n'.join(preview).encode('utf-8'),
        'META-INF/container.xml': xml('<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container">'
            '<rootfiles><rootfile full-path="Contents/content.hpf" media-type="application/hwpml-package+xml"/>'
            '<rootfile full-path="Preview/PrvText.txt" media-type="text/plain"/></rootfiles></container>'),
        'META-INF/manifest.xml': xml('<manifest xmlns="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"/>'),
    }
    items = [('header', 'Contents/header.xml')] + [(f'section{i}', f'Contents/section{i}.xml') for i in range(3)]
    manifest = ''.join(f'<opf:item id="{ident}" href="{path}" media-type="application/xml"/>' for ident, path in items)
    spine = ''.join(f'<opf:itemref idref="{ident}" linear="yes"/>' for ident, _ in items)
    entries['Contents/content.hpf'] = xml('<opf:package xmlns:opf="http://www.idpf.org/2007/opf/" '
        'version="" unique-identifier="" id=""><opf:metadata>'
        '<opf:title>HANCRAFT synthetic fixture 9: mixed page sizes</opf:title><opf:language>ko</opf:language>'
        '<opf:meta name="creator" content="text">HANCRAFT fixture generator</opf:meta>'
        f'</opf:metadata><opf:manifest>{manifest}</opf:manifest><opf:spine>{spine}</opf:spine></opf:package>')
    with zipfile.ZipFile(SAMPLES / FIXTURES[8], 'w') as archive:
        for path, data in entries.items():
            info = zipfile.ZipInfo(path, date_time=(2026, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_STORED if path == 'mimetype' else zipfile.ZIP_DEFLATED
            archive.writestr(info, data)
    print(f'Created {FIXTURES[8]}')


class SampleStructureTests(unittest.TestCase):
    def test_all_fixture_files_exist(self):
        self.assertEqual(sorted(p.name for p in SAMPLES.glob('*.hwpx')), FIXTURES)

    def test_original_eight_fixture_bytes_are_unchanged(self):
        for name, expected in zip(FIXTURES[:8], ORIGINAL_FIXTURE_SHA256):
            with self.subTest(name=name):
                self.assertEqual(hashlib.sha256((SAMPLES / name).read_bytes()).hexdigest(), expected)

    def test_mixed_page_sections_have_distinct_geometry_and_real_content(self):
        expected = [
            ('WIDELY', 210, 297, 30, 30, 20, 20, 10, 10),
            ('NARROWLY', 210, 297, 40, 15, 15, 20, 5, 10),
            ('WIDELY', 148, 210, 20, 20, 15, 15, 5, 5),
        ]
        with zipfile.ZipFile(SAMPLES / FIXTURES[8]) as archive:
            self.assertEqual(ET.fromstring(archive.read('Contents/header.xml')).attrib['secCnt'], '3')
            self.assertEqual(archive.read('Preview/PrvText.txt').decode('utf-8').count('명시적 둘째 줄'), 3)
            package = ET.fromstring(archive.read('Contents/content.hpf'))
            refs = [x.attrib['idref'] for x in package.findall('.//{http://www.idpf.org/2007/opf/}itemref')]
            self.assertEqual(refs, ['header', 'section0', 'section1', 'section2'])
            for index, (direction, width, height, *margins) in enumerate(expected):
                section = ET.fromstring(archive.read(f'Contents/section{index}.xml'))
                page = section.find(f'.//{{{HP}}}pagePr')
                self.assertEqual(page.attrib['landscape'], direction)
                mm = lambda value: round(float(value) * 25.4 / 7200, 2)
                self.assertEqual([mm(page.attrib[key]) for key in ['width', 'height']], [width, height])
                margin = page.find(f'{{{HP}}}margin')
                self.assertEqual([mm(margin.attrib[key]) for key in ['left', 'right', 'top', 'bottom', 'header', 'footer']], margins)
                self.assertEqual(margin.attrib['gutter'], '0')
                self.assertIn(f'{index + 1}구역', ''.join(section.itertext()))
                self.assertGreater(len(''.join(section.itertext())), 800)
                self.assertIsNotNone(section.find(f'.//{{{HP}}}lineBreak'))
                table = section.find(f'.//{{{HP}}}tbl')
                self.assertEqual(len(table.findall(f'{{{HP}}}tr')), 3)
                self.assertEqual(len(table.findall(f'.//{{{HP}}}tc')), 6)
                displayed_width = height if direction == 'NARROWLY' else width
                self.assertLess(mm(table.find(f'{{{HP}}}sz').attrib['width']), displayed_width - margins[0] - margins[1])

    def test_packages_and_cross_references(self):
        for name in FIXTURES:
            with self.subTest(name=name), zipfile.ZipFile(SAMPLES / name) as archive:
                self.assertEqual(archive.testzip(), None)
                self.assertEqual(archive.namelist()[0], 'mimetype')
                self.assertEqual(archive.getinfo('mimetype').compress_type, zipfile.ZIP_STORED)
                self.assertEqual(archive.read('mimetype'), b'application/hwp+zip')
                for entry in ['version.xml', 'META-INF/container.xml', 'META-INF/manifest.xml',
                              'Contents/content.hpf', 'Contents/header.xml', 'Contents/section0.xml']:
                    ET.fromstring(archive.read(entry))
                for entry in archive.namelist():
                    if entry.endswith(('.xml', '.hpf')):
                        ET.fromstring(archive.read(entry))
                package = ET.fromstring(archive.read('Contents/content.hpf'))
                for item in package.findall('.//{http://www.idpf.org/2007/opf/}item'):
                    self.assertIn(item.attrib['href'], archive.namelist())
                header = ET.fromstring(archive.read('Contents/header.xml'))
                char_ids = {p.attrib['id'] for p in header.findall(f'.//{{{HH}}}charPr')}
                para_ids = {p.attrib['id'] for p in header.findall(f'.//{{{HH}}}paraPr')}
                for path in archive.namelist():
                    if not (path.startswith('Contents/section') and path.endswith('.xml')):
                        continue
                    section = ET.fromstring(archive.read(path))
                    for p in section.findall(f'.//{{{HP}}}p'):
                        self.assertIn(p.attrib['paraPrIDRef'], para_ids)
                    for run in section.findall(f'.//{{{HP}}}run'):
                        self.assertIn(run.attrib['charPrIDRef'], char_ids)

    def test_korean_and_mixed_formats(self):
        with zipfile.ZipFile(SAMPLES / FIXTURES[0]) as archive:
            self.assertIn('안녕하세요', archive.read('Contents/section0.xml').decode())
        with zipfile.ZipFile(SAMPLES / FIXTURES[1]) as archive:
            header = ET.fromstring(archive.read('Contents/header.xml'))
            for tag in ['bold', 'italic', 'underline']:
                self.assertIsNotNone(header.find(f'.//{{{HH}}}{tag}'))

    def test_table_and_paragraphs(self):
        with zipfile.ZipFile(SAMPLES / FIXTURES[2]) as archive:
            section = ET.fromstring(archive.read('Contents/section0.xml'))
            self.assertEqual(len(section.findall(f'.//{{{HP}}}tr')), 3)
            self.assertEqual(len(section.findall(f'.//{{{HP}}}tc')), 6)
        with zipfile.ZipFile(SAMPLES / FIXTURES[3]) as archive:
            section = ET.fromstring(archive.read('Contents/section0.xml'))
            self.assertEqual(len(section.findall(f'{{{HP}}}p')), 5)

    def test_opaque_xml_and_binary_are_original_synthetic_data(self):
        with zipfile.ZipFile(SAMPLES / FIXTURES[4]) as archive:
            self.assertEqual(archive.read('BinData/opaque.bin'), bytes(range(256)))
            self.assertIn(b'HANCRAFT_SYNTHETIC_SENTINEL', archive.read('Custom/opaque.xml'))

    def test_inline_control_tab_break_and_empty_paragraph(self):
        self.assertTrue((SAMPLES / FIXTURES[5]).exists(), 'inline fixture missing')
        with zipfile.ZipFile(SAMPLES / FIXTURES[5]) as archive:
            section = ET.fromstring(archive.read('Contents/section0.xml'))
            self.assertIsNotNone(section.find(f'.//{{{HP}}}bookmark'))
            self.assertIsNotNone(section.find(f'.//{{{HP}}}t/{{{HP}}}tab'))
            self.assertIsNotNone(section.find(f'.//{{{HP}}}t/{{{HP}}}lineBreak'))
            self.assertTrue(any(not ''.join(p.itertext()) for p in section.findall(f'{{{HP}}}p')))

    def test_merged_table_has_consistent_cell_addresses(self):
        self.assertTrue((SAMPLES / FIXTURES[6]).exists(), 'merged fixture missing')
        with zipfile.ZipFile(SAMPLES / FIXTURES[6]) as archive:
            section = ET.fromstring(archive.read('Contents/section0.xml'))
            table = section.find(f'.//{{{HP}}}tbl')
            self.assertEqual(table.attrib['colCnt'], '2')
            rows = table.findall(f'{{{HP}}}tr')
            self.assertEqual(len(rows[0]), 1)
            self.assertEqual(rows[0][0].find(f'{{{HP}}}cellSpan').attrib['colSpan'], '2')
            self.assertEqual(rows[0][0].find(f'{{{HP}}}cellSz').attrib['width'], '48190')

    def test_multiple_sections_and_settings_manifest(self):
        self.assertTrue((SAMPLES / FIXTURES[7]).exists(), 'two-section fixture missing')
        with zipfile.ZipFile(SAMPLES / FIXTURES[7]) as archive:
            header = ET.fromstring(archive.read('Contents/header.xml'))
            self.assertEqual(header.attrib['secCnt'], '2')
            section = ET.fromstring(archive.read('Contents/section1.xml'))
            self.assertIn('두 번째 구역', ''.join(section.itertext()))
            settings = ET.fromstring(archive.read('settings.xml'))
            self.assertIsNotNone(settings.find('.//{http://www.hancom.co.kr/hwpml/2011/app}CaretPosition'))
            package = ET.fromstring(archive.read('Contents/content.hpf'))
            refs = [x.attrib['idref'] for x in package.findall('.//{http://www.idpf.org/2007/opf/}itemref')]
            self.assertEqual(refs, ['header', 'section0', 'section1'])


if __name__ == '__main__':
    if '--check' not in sys.argv:
        generate()
    unittest.main(argv=[sys.argv[0]])
