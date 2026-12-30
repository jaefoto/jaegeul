import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Editor } from '@tiptap/core';
import { X } from 'lucide-react';
import { applyCharacterStyle, applyPageSettings, applyParagraphStyle, defaultPageSettings, lineSpacingCss, type CharacterStyle, type PageSettings, type ParagraphStyle } from '../editor/format';
import { replaceMatches } from '../editor/replace';
import { findTextMatches } from '../editor/document';
import { setFindQuery } from '../editor/search';
import { MIN_FONT_SIZE, MAX_FONT_SIZE, parseFontSize } from '../editor/font-size';
import { MAX_LINE_SPACING_PT, validLineSpacing, type LineSpacingType } from '../core/line-spacing';

export type EditorDialogKind = 'font' | 'paragraph' | 'page' | 'replace';
export const fontOptions = ['함초롬바탕', '함초롬돋움', 'Apple SD Gothic Neo', 'AppleMyungjo', 'Arial', 'Helvetica', 'Times New Roman', 'Georgia', 'Courier New', 'Menlo', 'sans-serif', 'serif'];
const difference = <T extends object,>(before: T, after: T) => Object.fromEntries(Object.entries(after).filter(([key, value]) => value !== before[key as keyof T])) as Partial<T>;

function DialogFrame({ title, children, onClose, onSubmit, footer, wide = false }: { title: string; children: ReactNode; onClose: () => void; onSubmit?: () => void; footer?: ReactNode; wide?: boolean }) {
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    const first = section.current?.querySelector<HTMLElement>('input:not([type=radio]), select') ?? section.current?.querySelector<HTMLElement>('button');
    first?.focus();
  }, []);
  return <div className="modal-backdrop editor-dialog-backdrop"><section ref={section} className={`editor-dialog ${wide ? 'dialog-wide' : ''}`} role="dialog" aria-modal="true" aria-label={title} onKeyDown={event => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose(); }
    if (event.key === 'Tab') {
      const elements = Array.from(section.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), [tabindex="0"]') ?? []);
      const first = elements[0], last = elements[elements.length - 1];
      if (event.shiftKey && window.document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && window.document.activeElement === last) { event.preventDefault(); first?.focus(); }
    }
  }}><form onSubmit={event => { event.preventDefault(); onSubmit?.(); }}><header className="dialog-title"><h2>{title}</h2><button type="button" aria-label={`${title} 닫기`} onClick={onClose}><X size={14}/></button></header><div className="dialog-body">{children}</div><footer className="dialog-footer">{footer ?? <><button type="button" onClick={onClose}>취소</button><button type="submit" className="primary">설정</button></>}</footer></form></section></div>;
}

function NumberField({ label, value, onChange, unit, min = 0, max = 1000, step = 1 }: { label: string; value: number; onChange: (value: number) => void; unit: string; min?: number; max?: number; step?: number }) {
  return <label className="dialog-field"><span>{label}</span><span className="number-unit"><input aria-label={label} type="number" min={min} max={max} step={step} value={value} required onChange={event => onChange(Number(event.target.value))}/><span>{unit}</span></span></label>;
}

function FontDialog({ editor, onClose, fonts = fontOptions }: { editor: Editor; onClose: () => void; fonts?: string[] }) {
  const [initial] = useState<CharacterStyle>(() => {
    const style = editor.getAttributes('textStyle');
    const defaults = editor.state.doc.attrs.hwpxDefaultStyle ?? {};
    return { fontFamily: style.fontFamily || defaults.fontFamily || '함초롬바탕', fontSize: Number.parseFloat(style.fontSize) || defaults.fontSize || 10, color: style.color || defaults.color || '#000000', backgroundColor: style.backgroundColor || '', bold: editor.isActive('bold'), italic: editor.isActive('italic'), underline: editor.isActive('underline'), strike: editor.isActive('strike') };
  });
  const [draft, setDraft] = useState(initial);
  const [error, setError] = useState('');
  const set = <K extends keyof CharacterStyle,>(key: K, value: CharacterStyle[K]) => setDraft(previous => ({ ...previous, [key]: value }));
  return <DialogFrame title="글자 모양" onClose={onClose} onSubmit={() => {
    const changes = difference(initial, draft);
    if (changes.fontSize !== undefined && parseFontSize(changes.fontSize) === null) { setError(`글자 크기는 ${MIN_FONT_SIZE}~${MAX_FONT_SIZE}pt에서 0.1pt 단위로 입력해 주세요.`); return; }
    applyCharacterStyle(editor, changes); onClose();
  }}>
    <div className="dialog-tabs" role="tablist" aria-label="글자 모양 설정"><button type="button" role="tab" aria-selected="true">기본</button></div>
    <fieldset><legend>글꼴과 크기</legend><label className="dialog-field"><span>글꼴</span><input aria-label="글꼴" list="dialog-fonts" value={draft.fontFamily} required onChange={event => set('fontFamily', event.target.value)}/><datalist id="dialog-fonts">{fonts.map(font => <option key={font} value={font}/>)}</datalist></label><NumberField label="글자 크기" unit="pt" value={draft.fontSize} min={MIN_FONT_SIZE} max={MAX_FONT_SIZE} step={0.1} onChange={value => set('fontSize', value)}/><div className="character-toggles">{([['bold', '진하게'], ['italic', '기울임'], ['underline', '밑줄'], ['strike', '취소선']] as const).map(([key, label]) => <label key={key}><input type="checkbox" checked={draft[key]} onChange={event => set(key, event.target.checked)}/>{label}</label>)}</div></fieldset>
    <fieldset><legend>색</legend><div className="color-fields"><label>글자색<input aria-label="글자색" type="color" value={draft.color} onChange={event => set('color', event.target.value)}/></label><label>음영 색<input aria-label="음영 색" type="color" value={draft.backgroundColor || '#ffffff'} onChange={event => set('backgroundColor', event.target.value)}/></label><label><input type="checkbox" checked={!draft.backgroundColor} onChange={event => set('backgroundColor', event.target.checked ? '' : '#ffff00')}/>음영 없음</label></div></fieldset>
    <fieldset><legend>미리 보기</legend><div className="character-preview" style={{ fontFamily: draft.fontFamily, fontSize: `${draft.fontSize}pt`, color: draft.color, backgroundColor: draft.backgroundColor || undefined, fontWeight: draft.bold ? 'bold' : 'normal', fontStyle: draft.italic ? 'italic' : 'normal', textDecoration: [draft.underline && 'underline', draft.strike && 'line-through'].filter(Boolean).join(' ') }}>한글과 English 123</div></fieldset>
    {error && <p className="dialog-error" role="alert">{error}</p>}
  </DialogFrame>;
}

function ParagraphDialog({ editor, onClose }: { editor: Editor; onClose: () => void }) {
  const [initial] = useState<ParagraphStyle>(() => {
    const attrs = editor.getAttributes('paragraph');
    return { textAlign: attrs.textAlign || 'left', lineSpacing: attrs.lineSpacing ?? 160, lineSpacingType: attrs.lineSpacingType ?? 'PERCENT', marginLeft: attrs.marginLeft ?? 0, marginRight: attrs.marginRight ?? 0, textIndent: attrs.textIndent ?? 0, spaceBefore: attrs.spaceBefore ?? 0, spaceAfter: attrs.spaceAfter ?? 0 };
  });
  const [draft, setDraft] = useState(initial);
  const [spacingText, setSpacingText] = useState(String(initial.lineSpacing));
  const [error, setError] = useState('');
  const set = <K extends keyof ParagraphStyle,>(key: K, value: ParagraphStyle[K]) => setDraft(previous => ({ ...previous, [key]: value }));
  return <DialogFrame title="문단 모양" onClose={onClose} onSubmit={() => {
    const changes = difference(initial, draft);
    if (changes.lineSpacingType !== undefined) changes.lineSpacing = draft.lineSpacing;
    if (('lineSpacing' in changes || 'lineSpacingType' in changes) && !validLineSpacing(draft.lineSpacingType, draft.lineSpacing)) {
      setError(`줄 간격은 0~500% 정수 또는 0~${MAX_LINE_SPACING_PT}pt의 0.01pt 단위로 입력해 주세요.`); return;
    }
    applyParagraphStyle(editor, changes); onClose();
  }}>
    <div className="dialog-tabs" role="tablist" aria-label="문단 모양 설정"><button type="button" role="tab" aria-selected="true">기본</button></div>
    <fieldset><legend>정렬 방식</legend><div className="alignment-options">{[['justify', '양쪽'], ['left', '왼쪽'], ['center', '가운데'], ['right', '오른쪽']].map(([value, label]) => <label key={value}><input type="radio" name="paragraph-align" value={value} checked={draft.textAlign === value} onChange={() => set('textAlign', value)}/>{label}</label>)}</div></fieldset>
    <fieldset><legend>여백</legend><div className="dialog-grid"><NumberField label="왼쪽 여백" unit="pt" value={draft.marginLeft} onChange={value => set('marginLeft', value)}/><NumberField label="오른쪽 여백" unit="pt" value={draft.marginRight} onChange={value => set('marginRight', value)}/><NumberField label="첫 줄" unit="pt" min={-1000} value={draft.textIndent} onChange={value => set('textIndent', value)}/></div><p className="field-help">첫 줄: 양수는 들여쓰기, 음수는 내어쓰기</p></fieldset>
    <fieldset><legend>간격</legend><div className="dialog-grid"><NumberField label="문단 위" unit="pt" value={draft.spaceBefore} onChange={value => set('spaceBefore', value)}/><NumberField label="문단 아래" unit="pt" value={draft.spaceAfter} onChange={value => set('spaceAfter', value)}/><label className="dialog-field"><span>줄 간격 종류</span><select aria-label="줄 간격 종류" value={draft.lineSpacingType} onChange={event => set('lineSpacingType', event.target.value as LineSpacingType)}><option value="PERCENT">글자에 따라</option><option value="FIXED">고정 값</option><option value="BETWEEN_LINES">여백만 지정</option><option value="AT_LEAST">최소</option></select></label><label className="dialog-field"><span>줄 간격</span><span className="number-unit"><input aria-label="줄 간격" type="number" min={0} max={draft.lineSpacingType === 'PERCENT' ? 500 : MAX_LINE_SPACING_PT} step={draft.lineSpacingType === 'PERCENT' ? 1 : 0.01} value={spacingText} required onChange={event => { const value = event.target.value; setSpacingText(value); set('lineSpacing', value.trim() ? Number(value) : NaN); }}/><span>{draft.lineSpacingType === 'PERCENT' ? '%' : 'pt'}</span></span></label></div></fieldset>
    {error && <p className="dialog-error" role="alert">{error}</p>}
    <div className="paragraph-preview"><div style={{ textAlign: draft.textAlign as 'left', lineHeight: Number.isFinite(draft.lineSpacing) ? lineSpacingCss(draft.lineSpacingType, draft.lineSpacing) : undefined, marginLeft: `${Math.min(30, draft.marginLeft)}px`, marginRight: `${Math.min(30, draft.marginRight)}px`, textIndent: `${draft.textIndent}px` }}>한글 문단 모양을 미리 봅니다.<br/>선택한 문단에 여백과 간격을 적용합니다.</div></div>
  </DialogFrame>;
}

function PageDialog({ editor, onClose }: { editor: Editor; onClose: () => void }) {
  const [initial] = useState<PageSettings>(() => ({ ...defaultPageSettings, ...editor.state.doc.attrs.pageSettings }));
  const [draft, setDraft] = useState(initial);
  const [error, setError] = useState('');
  const landscape = draft.width > draft.height;
  const set = (key: keyof PageSettings, value: number) => setDraft(previous => ({ ...previous, [key]: value }));
  return <DialogFrame title="편집 용지" wide onClose={onClose} onSubmit={() => {
    if (draft.marginLeft + draft.marginRight + draft.gutter >= draft.width || draft.marginTop + draft.marginBottom >= draft.height) { setError('여백의 합은 용지 크기보다 작아야 합니다.'); return; }
    if (Object.keys(difference(initial, draft)).length) applyPageSettings(editor, draft);
    onClose();
  }}><div className="dialog-tabs" role="tablist" aria-label="용지 설정"><button type="button" role="tab" aria-selected="true">용지</button></div><div className="page-settings-layout"><div>
    <fieldset><legend>용지 종류</legend><label className="dialog-field"><span>종류</span><select aria-label="용지 종류" value={[draft.width, draft.height].sort((a,b) => a-b).join(',') === '210,297' ? 'A4' : 'custom'} onChange={event => { if (event.target.value === 'A4') setDraft(previous => ({ ...previous, width: landscape ? 297 : 210, height: landscape ? 210 : 297 })); }}><option value="A4">A4 (국배판)</option><option value="custom">사용자 정의</option></select></label><div className="dialog-grid"><NumberField label="폭" unit="mm" value={draft.width} min={40} max={2000} step={0.01} onChange={value => set('width', value)}/><NumberField label="길이" unit="mm" value={draft.height} min={40} max={2000} step={0.01} onChange={value => set('height', value)}/></div><div className="page-orientation">{[['portrait', '세로'], ['landscape', '가로']].map(([value, label]) => <label key={value}><input type="radio" name="orientation" checked={(value === 'landscape') === landscape} onChange={() => setDraft(previous => ({ ...previous, width: previous.height, height: previous.width }))}/>{label}</label>)}</div></fieldset>
    <fieldset><legend>용지 여백</legend><div className="dialog-grid">{([['marginTop', '위쪽 여백'], ['marginBottom', '아래쪽 여백'], ['marginLeft', '왼쪽 여백'], ['marginRight', '오른쪽 여백'], ['header', '머리말'], ['footer', '꼬리말'], ['gutter', '제본']] as const).map(([key, label]) => <NumberField key={key} label={label} unit="mm" value={draft[key]} step={0.01} onChange={value => set(key, value)}/>)}</div></fieldset>
    <p className="field-help">적용 범위: 첫 구역</p>{error && <p className="dialog-error" role="alert">{error}</p>}</div><div className="page-preview-wrap"><div className="page-preview" style={{ aspectRatio: `${draft.width} / ${draft.height}`, padding: `${draft.marginTop / draft.height * 100}% ${draft.marginRight / draft.width * 100}% ${draft.marginBottom / draft.height * 100}% ${draft.marginLeft / draft.width * 100}%` }}><div>가나다라마바사<br/>문서의 편집 용지<br/>미리 보기</div></div><span>{draft.width} × {draft.height} mm</span></div></div>
  </DialogFrame>;
}

function ReplaceDialog({ editor, onClose }: { editor: Editor; onClose: () => void }) {
  const [query, setQuery] = useState(() => {
    const { from, to } = editor.state.selection;
    // Bound the initial search by Unicode code points without splitting a surrogate pair.
    return editor.state.doc.textBetween(from, to, '\n').match(/^.{0,200}/su)?.[0] ?? '';
  });
  const [replacement, setReplacement] = useState('');
  const [message, setMessage] = useState('');
  useEffect(() => { setFindQuery(editor, query); return () => setFindQuery(editor, ''); }, [editor, query]);
  const replace = (all: boolean) => {
    const count = replaceMatches(editor, query, replacement, all);
    setMessage(count ? `${count}개를 바꾸었습니다.` : '찾는 내용이 없습니다.');
  };
  const findNext = () => {
    const matches = findTextMatches(editor.state.doc, query);
    const next = matches.find(match => match.from >= editor.state.selection.to) ?? matches[0];
    if (next) { editor.commands.setTextSelection(next); setMessage(`${matches.length}개를 찾았습니다.`); }
    else setMessage('찾는 내용이 없습니다.');
  };
  return <DialogFrame title="찾아 바꾸기" onClose={onClose} onSubmit={findNext} footer={<><button type="button" disabled={!query} onClick={findNext}>다음 찾기</button><button type="button" disabled={!query} onClick={() => replace(false)}>바꾸기</button><button type="button" disabled={!query} onClick={() => replace(true)}>모두 바꾸기</button><button type="button" className="primary" onClick={onClose}>닫기</button></>}><label className="dialog-field"><span>찾을 내용</span><input aria-label="찾을 내용" value={query} onChange={event => setQuery(event.target.value)}/></label><label className="dialog-field"><span>바꿀 내용</span><input aria-label="바꿀 내용" value={replacement} onChange={event => setReplacement(event.target.value)}/></label><p className="replace-message" role="status">{message || '문서의 글자를 찾아 바꿉니다.'}</p></DialogFrame>;
}

export function EditorDialogs({ kind, editor, onClose, fonts }: { kind: EditorDialogKind; editor: Editor; onClose: () => void; fonts?: string[] }) {
  return kind === 'font' ? <FontDialog editor={editor} onClose={onClose} fonts={fonts}/> : kind === 'paragraph' ? <ParagraphDialog editor={editor} onClose={onClose}/> : kind === 'page' ? <PageDialog editor={editor} onClose={onClose}/> : <ReplaceDialog editor={editor} onClose={onClose}/>;
}
