import product from '../../product.json';
export type KeyInput = { key: string; code?: string; altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; isComposing: boolean };
export const commandDefinitions: { id: string; label: string; shortcut?: string }[] = [
  { id: 'file.new', label: '새 문서', shortcut: 'Alt+N' },
  { id: 'file.open', label: '불러오기', shortcut: 'Alt+O' },
  { id: 'file.save', label: '저장', shortcut: 'Ctrl+S' },
  { id: 'file.saveAs', label: '다른 이름으로 저장', shortcut: 'Alt+V' },
  { id: 'file.print', label: '인쇄', shortcut: 'Ctrl+P' },
  { id: 'file.exportPdf', label: 'PDF로 내보내기' },
  { id: 'edit.undo', label: '되돌리기', shortcut: 'Ctrl+Z' },
  { id: 'edit.redo', label: '다시 실행', shortcut: 'Ctrl+Shift+Z' },
  { id: 'edit.find', label: '찾기', shortcut: 'Ctrl+F' },
  { id: 'edit.replace', label: '찾아 바꾸기', shortcut: '⇧⌘H' },
  { id: 'edit.findNext', label: '다시 찾기', shortcut: '⌘G / Ctrl+L' },
  { id: 'edit.findPrevious', label: '이전 찾기', shortcut: '⇧⌘G' },
  { id: 'edit.selectAll', label: '모두 선택', shortcut: 'Ctrl+A' },
  { id: 'edit.cut', label: '오려 두기', shortcut: 'Ctrl+X' },
  { id: 'edit.copy', label: '복사하기', shortcut: 'Ctrl+C' },
  { id: 'edit.paste', label: '붙이기', shortcut: 'Ctrl+V' },
  { id: 'format.bold', label: '굵게', shortcut: 'Ctrl+B' },
  { id: 'format.italic', label: '기울임', shortcut: 'Ctrl+I' },
  { id: 'format.underline', label: '밑줄', shortcut: 'Ctrl+U' },
  { id: 'format.strike', label: '취소선' },
  { id: 'format.color', label: '글자색' },
  { id: 'format.backgroundColor', label: '음영 색' },
  { id: 'format.highlight', label: '형광펜 색' },
  { id: 'format.lineSpacing', label: '줄 간격' },
  { id: 'format.fontSize', label: '글자 크기' },
  { id: 'format.fontFamily', label: '글꼴' },
  { id: 'format.applyStyle', label: '스타일 적용' },
  { id: 'format.fontSizeIncrease', label: '글씨 크게', shortcut: '⌘⇧E / Ctrl+]' },
  { id: 'format.fontSizeDecrease', label: '글씨 작게', shortcut: '⌘⇧R / Ctrl+[' },
  { id: 'format.focus', label: '글자 모양', shortcut: 'Alt+L' },
  { id: 'format.paragraphFocus', label: '문단 모양', shortcut: 'Alt+T' },
  { id: 'format.font', label: '글자 모양', shortcut: '⌘L' },
  { id: 'format.paragraph', label: '문단 모양', shortcut: '⌘T' },
  { id: 'format.alignLeft', label: '왼쪽 정렬', shortcut: 'Ctrl+Shift+L' },
  { id: 'format.alignCenter', label: '가운데 정렬', shortcut: 'Ctrl+Shift+C' },
  { id: 'format.alignRight', label: '오른쪽 정렬', shortcut: 'Ctrl+Shift+R' },
  { id: 'format.alignJustify', label: '양쪽 정렬', shortcut: 'Ctrl+Shift+M' },
  { id: 'format.body', label: '본문' },
  { id: 'format.heading', label: '제목' },
  { id: 'insert.table', label: '표 만들기', shortcut: 'Ctrl+N, T' },
  { id: 'table.addRow', label: '아래에 행 추가' },
  { id: 'table.addColumn', label: '오른쪽에 열 추가' },
  { id: 'table.deleteRow', label: '행 지우기' },
  { id: 'table.deleteColumn', label: '열 지우기' },
  { id: 'table.delete', label: '표 지우기' },
  { id: 'view.zoomIn', label: '확대' },
  { id: 'view.zoomOut', label: '축소' },
  { id: 'view.zoomReset', label: '100% 보기' },
  { id: 'view.setZoom', label: '확대 비율 설정' },
  { id: 'view.outline', label: '문서 개요' },
  { id: 'view.properties', label: '문서 정보' },
  { id: 'view.paragraphMarks', label: '문단 부호' },
  { id: 'view.fitWidth', label: '폭 맞춤' },
  { id: 'view.fitPage', label: '쪽 맞춤' },
  { id: 'help.about', label: `${product.editor} 정보` },
  { id: 'help.shortcuts', label: '단축키 도움말', shortcut: 'F1' },
  { id: 'page.settings', label: '편집 용지 정보' },
  { id: 'page.number', label: '쪽 번호 매기기' },
  { id: 'page.setup', label: '편집 용지', shortcut: 'F7' },
  { id: 'insert.pageBreak', label: '쪽 나누기', shortcut: 'Ctrl+Enter' },
  { id: 'document.statistics', label: '문서 정보', shortcut: 'Ctrl+Q, I' },
];

export function commandForKey(event: KeyInput): string | null {
  if (event.isComposing) return null;
  const k = event.altKey && event.code?.startsWith('Key') ? event.code.slice(3).toLowerCase() : event.key.toLowerCase();
  if (event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey && ['NumpadAdd', 'NumpadSubtract'].includes(event.code ?? '')) return event.code === 'NumpadAdd' ? 'view.zoomIn' : 'view.zoomOut';
  if (!event.ctrlKey && !event.metaKey && !event.altKey) return ({ f1: 'help.shortcuts', f2: 'edit.find', f7: 'page.setup' } as Record<string, string>)[k] ?? null;
  if (event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey) return ({ b: 'format.bold', i: 'format.italic', u: 'format.underline', e: 'format.fontSizeIncrease', r: 'format.fontSizeDecrease' } as Record<string, string>)[k] ?? null;
  if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
    return ({ o: 'file.open', n: 'file.new', s: 'file.save', v: 'file.saveAs', p: 'file.print', l: 'format.focus', t: 'format.paragraphFocus' } as Record<string, string>)[k] ?? null;
  }
  if (event.altKey || !(event.ctrlKey || event.metaKey)) return null;
  if (k === 'enter' && !event.shiftKey) return 'insert.pageBreak';
  if (k === '+') return 'view.zoomIn';
  if (event.metaKey && event.shiftKey && k === 'g') return 'edit.findPrevious';
  if (event.metaKey && event.shiftKey && k === 'h') return 'edit.replace';
  if (event.metaKey && event.shiftKey && (k === 'e' || k === 'r')) return k === 'e' ? 'format.fontSizeIncrease' : 'format.fontSizeDecrease';
  if (event.metaKey && !event.shiftKey && k === 'l') return 'format.font';
  if (event.metaKey && !event.shiftKey && k === 't') return 'format.paragraph';
  if (event.shiftKey) return ({ z: 'edit.redo', s: 'file.saveAs', l: 'format.alignLeft', c: 'format.alignCenter', r: 'format.alignRight', m: 'format.alignJustify' } as Record<string, string>)[k] ?? null;
  if (event.metaKey && k === 'o') return 'file.open';
  if (event.metaKey && k === 'n') return 'file.new';
  if (event.metaKey && k === 'g') return 'edit.findNext';
  return ({ s: 'file.save', z: 'edit.undo', b: 'format.bold', i: 'format.italic', u: 'format.underline', a: 'edit.selectAll', x: 'edit.cut', c: 'edit.copy', v: 'edit.paste', f: 'edit.find', l: 'edit.findNext', p: 'file.print', ']': 'format.fontSizeIncrease', '[': 'format.fontSizeDecrease', '=': 'view.zoomIn', '-': 'view.zoomOut', '0': 'view.zoomReset' } as Record<string, string>)[k] ?? null;
}
