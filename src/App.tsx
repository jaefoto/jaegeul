import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import { EditorState } from '@tiptap/pm/state';
import { closeHistory } from '@tiptap/pm/history';
import { BarChart3, Shapes, Image as ImageIcon, TextCursorInput, MousePointer2, LockKeyhole, Paintbrush, Printer, AlignCenter, AlignJustify, AlignLeft, AlignRight, ArrowUpRight, Check, ChevronDown, ChevronsDown, ChevronRight, Clipboard, Columns3, Copy, FilePlus2, FileText, FolderOpen, Info, LayoutTemplate, Minus, PanelLeftClose, PanelRightClose, Plus, Redo2, Rows3, Save, Scissors, Search, Settings2, ShieldCheck, Table2, Trash2, Type, Undo2, X } from 'lucide-react';
import { completeHwpExport, prepareStudioExport, studioSource, type StudioSource, createDocument, openHwpx, saveHwpx, type HwpxDocument } from './core/hwpx';
import { sourceFlags } from './core/document-protection';
import { commandDefinitions, commandForKey } from './core/commands';
import { createEditorExtensions } from './editor/extensions';
import { clampZoom, documentStatistics, findTextMatches, MIN_ZOOM, MAX_ZOOM } from './editor/document';
import { setFindQuery } from './editor/search';
import { EditorDialogs, fontOptions, type EditorDialogKind } from './components/EditorDialogs';
import { NativeIcon } from './components/NativeIcons';
import { applyCharacterStyle, applyParagraphStyle, defaultPageSettings, type PageSettings } from './editor/format';
import product from '../product.json';
import { NumberCombo } from './components/NumberCombo';
import { measuredPages, pageLayoutError, PAGE_GAP } from './editor/pages';
import { caretStatus } from './editor/status';
import { applySourceStyle } from './editor/source-style';
import { StyleCombo } from './components/StyleCombo';
import { HorizontalRuler, VerticalRuler } from './components/DocumentRulers';
import { MIN_FONT_SIZE, MAX_FONT_SIZE, parseFontSize, stepFontSize } from './editor/font-size';
import { sectionPageSettings } from './editor/layout';
import { MAX_LINE_SPACING_PT, validLineSpacing } from './core/line-spacing';
import { LicensedWorkspace } from './components/LicensedWorkspace';
import { AboutDialog } from './components/AboutDialog';
import { RecoveryDialog } from './components/RecoveryDialog';
import { Recovery, recoveryBridge } from './rhwp/recovery';
import type { RecoveryItem } from './native';
import { FeedbackDialog } from './components/FeedbackDialog';
import { importHwpInWorker } from './editor/import-hwp';
import { importOfficeInWorker } from './editor/import-office';
import { displayFont } from './editor/font-fallback';
import { createDocumentStudio, notifySavedIfUnchanged, rhwpMode, STUDIO_COMMANDS, studioPageStatus, studioTextStatistics, type Studio } from './rhwp/studio';

const menus = ['파일', '편집', '보기', '입력', '서식', '쪽', '도구', '도움말'];
const samples = [
  ['01-korean.hwpx', '한글 문서', '문단과 한국어 입력'],
  ['02-mixed-format.hwpx', '글자 서식', '굵게 · 기울임 · 밑줄'],
  ['03-table.hwpx', '표가 있는 문서', '행과 열, 셀 편집'],
  ['06-inline-controls.hwpx', '원본 객체 보존', '책갈피 · 탭 · 줄바꿈'],
  ['07-merged-table.hwpx', '병합 셀 표', '원본 표 구조 살펴보기'],
  ['08-two-sections.hwpx', '여러 구역', '구역과 설정 보존'],
];


// 문서 위에 뜬 창. 앱 메뉴 명령은 키보드 처리기를 거치지 않으므로 창이 떠 있는 동안 뒤 문서에 닿지 않게 따로 막습니다.
const MENU_BLOCKING_MODAL = '.modal-backdrop,.recovery-dialog[open]';
const FIELD_EDIT_COMMANDS = ['edit.cut', 'edit.copy', 'edit.paste', 'edit.selectAll', 'edit.undo', 'edit.redo'];

function ToolButton({ label, children, onClick, active, disabled, className = '' }: { label: string; children: ReactNode; onClick: () => void; active?: boolean; disabled?: boolean; className?: string }) {
  return <button type="button" className={`tool-button ${active ? 'is-active' : ''} ${className}`} aria-label={label} aria-pressed={active} title={label} disabled={disabled} onMouseDown={event => event.preventDefault()} onClick={onClick}>{children}</button>;
}

// HML supports selection queries and HWPX export even when document state is unavailable.
async function studioEpoch(target: Studio) {
  try {
    const epoch = (await target.getSelectionContext?.())?.documentEpoch;
    if (typeof epoch === 'number' && Number.isSafeInteger(epoch)) return epoch;
  } catch { /* Fall back to the document agent. */ }
  try {
    const epoch = (await target.getDocumentState()).documentEpoch;
    if (Number.isSafeInteger(epoch)) return epoch;
  } catch { /* Never assume two unknown documents are the same. */ }
  return undefined;
}

export default function App() {
  return <LicensedWorkspace>{licensed => <EditorApp licensed={licensed}/>}</LicensedWorkspace>;
}

function EditorApp({ licensed }: { licensed: boolean }) {
  const [document, setDocument] = useState<HwpxDocument>(createDocument);
  const [, setRevision] = useState(0);
  const [zoom, setZoom] = useState(105);
  const [canvasScrollTop, setCanvasScrollTop] = useState(0);
  const [activeMenu, setActiveMenu] = useState('서식');
  const [fileMenu, setFileMenu] = useState(false);
  const [pageMenu, setPageMenu] = useState(false);
  const [saveMenu, setSaveMenu] = useState(false);
  const saveControls = useRef<HTMLDivElement>(null);
  const saveTrigger = useRef<HTMLButtonElement>(null);
  const saveMenuFocusLast = useRef(false);
  const [installedFonts, setInstalledFonts] = useState<string[]>([]);
  const [fontsLoading, setFontsLoading] = useState(Boolean(window.hancraft?.listFonts));
  const [showOutline, setShowOutline] = useState(false);
  const [showProperties, setShowProperties] = useState(false);
  const [showSamples, setShowSamples] = useState(false);
  const [showFind, setShowFind] = useState(false);
  const [query, setQuery] = useState('');
  const [matchIndex, setMatchIndex] = useState(0);
  const [help, setHelp] = useState(false);
  const [about, setAbout] = useState(false);
  const [feedback, setFeedback] = useState(false);
  const [feedbackDraft, setFeedbackDraft] = useState({ requestId: '', message: '' });
  const [editorDialog, setEditorDialog] = useState<EditorDialogKind | null>(null);
  const [palette, setPalette] = useState<'color' | 'highlight' | null>(null);
  const [lastTextColor, setLastTextColor] = useState('#000000');
  const [paragraphMarks, setParagraphMarks] = useState(true);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<{ message: string; error?: boolean } | null>(null);
  const [pending, setPending] = useState<(() => void) | null>(null);
  const studioHost = useRef<HTMLElement>(null);
  const studio = useRef<Studio | null>(null);
  const studioReady = useRef<Promise<Studio> | null>(null);
  const protectedSource = useRef(false);
  const [showProtection, setShowProtection] = useState(false);
  const setProtection = useCallback((enabled: boolean) => {
    protectedSource.current = enabled;
    setShowProtection(enabled);
  }, []);
  const [studioDirty, setStudioDirty] = useState(false);
  const [studioError, setStudioError] = useState<string | null>(null);
  const [studioStatus, setStudioStatus] = useState({ page: 1, pages: 1, characters: 0, charactersNoSpaces: 0 });
  const [studioContext, setStudioContext] = useState({ canUndo: false, canRedo: false, canCopy: false, canCut: false, inTable: false });
  const [studioFormat, setStudioFormat] = useState<{ fontFamily?: string; fontSize?: number; bold?: boolean; italic?: boolean; underline?: boolean; strikethrough?: boolean; alignment?: string; lineSpacing?: number; lineSpacingType?: string; textColor?: string; shadeColor?: string }>({});
  const studioCountRequest = useRef(0);
  // Bumped whenever the dirty state is set authoritatively (save, load, direct check); older poll replies are dropped.
  const studioDirtyGeneration = useRef(0);
  // 재글 owns every document load in embed mode; bumped when a load starts and when it ends.
  const studioLoadSeq = useRef(0);
  const studioLoadsInFlight = useRef(0);
  const pendingPastes = useRef(0);
  const pendingOutputs = useRef(0);
  const studioLoadQueue = useRef(Promise.resolve());
  const cancelPending = useRef<(() => void) | null>(null);
  // Only the serialized Finder reader waits here. Recheck after every wakeup
  // because several outputs, a paste and a save decision can overlap.
  const wakeFinder = useRef<(() => void) | null>(null);
  const finderOpening = useRef(false);
  const closingSave = useRef(false);
  const pendingRevision = useRef(0);
  const externalOpenQueue = useRef(Promise.resolve());
  const baseline = useRef('');
  const savedBytes = useRef<Uint8Array | null>(null);
  const nativeTarget = useRef<{ path?: string; revision?: string; targetKey?: string; epoch?: number }>({});
  // A timeout does not cancel the Studio request. Until the iframe is reset,
  // verify its identity across exports even if a newer open already succeeded.
  // The SDK drops replies after timeout, including password cancellations.
  // Track the risk of an unidentified late swap, not a count of open prompts.
  const loadMayFinishLate = useRef<'plain' | 'protected' | null>(null);
  const detached = useRef(false);
  const activeName = useRef(document.name);
  activeName.current = document.name;
  const fileInput = useRef<HTMLInputElement>(null);
  const fontSelect = useRef<HTMLSelectElement>(null);
  const commandRef = useRef<(id: string, value?: string) => void>(() => {});
  const shortcutPrefix = useRef<{ key: string; at: number } | null>(null);
  const dirtyRef = useRef(false);
  const licensedRef = useRef(licensed);
  licensedRef.current = licensed;
  const documentSession = useRef(0);
  const customSource = useRef<StudioSource | undefined>(undefined);
  const saving = useRef(false);
  const saveSequence = useRef(0);
  const savingEdits = useRef(false);
  const finishingSave = useRef<Promise<void> | null>(null);
  // Only retain save destinations while a file read or its replacement prompt is pending.
  const pendingReads = useRef(new Set<Set<string>>());
  const recordWrite = (path: string, targetKey?: string) => {
    for (const writes of pendingReads.current) {
      writes.add(path.normalize('NFC'));
      if (targetKey) writes.add(targetKey);
    }
  };
  const openingRevision = useRef(0);
  const pendingImport = useRef<AbortController | null>(null);
  const supersedeOpening = useCallback(() => {
    const revision = ++openingRevision.current;
    pendingImport.current?.abort();
    pendingImport.current = null;
    return revision;
  }, []);
  useEffect(() => () => { if (pendingImport.current) supersedeOpening(); }, [supersedeOpening]);
  // File selection and reading can finish out of order, before openBytes owns a revision.
  // Order requests at dispatch, but only a confirmed choice supersedes older reads.
  const requestOrder = useRef(0);
  const readRevision = useRef(0);
  const [importing, setImporting] = useState(false);
  const documentImages = useRef(document.images ?? {});
  const extensions = useMemo(() => createEditorExtensions({ imageSource: key => documentImages.current[key] }), []);
  const editor = useEditor({
    extensions, content: document.content,
    editorProps: {
      attributes: { class: 'document-content', role: 'textbox', 'aria-label': '문서 편집 영역', 'aria-multiline': 'true', spellcheck: 'false' },
      // 조합 키는 입력기가 처리합니다. 기본 동작은 허용하고 ProseMirror 단축키만 건너뜁니다.
      handleDOMEvents: { keydown: (_, event) => event.isComposing || event.keyCode === 229 },
    },
    onUpdate: () => setRevision(value => value + 1),
    onSelectionUpdate: () => setRevision(value => value + 1),
    // create는 다음 타이머에서 호출되므로 그 전에 입력한 글이 저장 기준에 섞일 수 있습니다.
    onMount: ({ editor: instance }) => { baseline.current ||= JSON.stringify(instance.getJSON()); },
    onCreate: () => setRevision(value => value + 1),
  });
  const content = editor?.getJSON() ?? document.content;
  // rhwp mode: the studio owns the document, so its dirty state drives the save indicator and guards.
  const dirty = rhwpMode ? studioDirty : baseline.current !== '' && JSON.stringify(content) !== baseline.current;
  dirtyRef.current = dirty;
  const statistics = rhwpMode ? { characters: studioStatus.characters, charactersNoSpaces: studioStatus.charactersNoSpaces, paragraphs: 0, tables: 0 } : documentStatistics(content);
  const matches = editor ? findTextMatches(editor.state.doc, query) : [];
  const defaultStyle = editor?.state.doc.attrs.hwpxDefaultStyle ?? document.content.attrs?.hwpxDefaultStyle ?? {};
  const fontSize = rhwpMode && studioFormat.fontSize ? String(studioFormat.fontSize / 100) : String(editor?.getAttributes('textStyle').fontSize ?? defaultStyle.fontSize ?? 10).replace(/pt$/, '');
  const fontFamily = rhwpMode && studioFormat.fontFamily ? studioFormat.fontFamily : String(editor?.getAttributes('textStyle').fontFamily ?? defaultStyle.fontFamily ?? '함초롬바탕');
  const availableFonts = [...new Set([...(rhwpMode && studioFormat.fontFamily ? [studioFormat.fontFamily] : []), ...(document.fonts ?? []), ...fontOptions, ...installedFonts])]
    .filter(font => !font.startsWith('.') && !/^(serif|sans-serif|monospace|cursive|fantasy|system-ui|ui-.*|emoji|math|fangsong)$/i.test(font));
  const selectedStyle = String(editor?.getAttributes('paragraph').hwpxStyleId ?? '');
  const supportedStyles = new Set<string>((editor?.state.doc.attrs.hwpxStyles ?? []).map((style: { id: string }) => style.id));
  const pageSettings: PageSettings = { ...defaultPageSettings, ...editor?.state.doc.attrs.pageSettings };
  const sectionSettings = sectionPageSettings(editor?.state.doc.attrs ?? {});
  const paperWidth = pageSettings.width * 96 / 25.4;
  const stageWidth = Math.max(...sectionSettings.map(page => page.width)) * 96 / 25.4;
  const paperHeight = pageSettings.height * 96 / 25.4;
  const studioSpacingType = ({ Percent: 'PERCENT', Fixed: 'FIXED', SpaceOnly: 'BETWEEN_LINES', Minimum: 'AT_LEAST' } as Record<string, string>)[studioFormat.lineSpacingType ?? ''] ?? 'PERCENT';
  const paragraphSpacingType = rhwpMode ? studioSpacingType : editor?.getAttributes('paragraph').lineSpacingType ?? 'PERCENT';
  // Studio paragraph context reports fixed spacing in CSS px; its edit API takes HWP units.
  const paragraphSpacing = rhwpMode ? (studioFormat.lineSpacing ?? 160) * (paragraphSpacingType === 'PERCENT' ? 1 : 72 / 96) : editor?.getAttributes('paragraph').lineSpacing ?? 160;
  const sectionCount = new Set(content.content?.map(node => String(node.attrs?.hwpxId ?? '').match(/:s(\d+)\./)?.[1]).filter(Boolean)).size || 1;
  const layout = editor ? measuredPages(editor) : undefined;
  const paginationError = editor ? pageLayoutError(editor) : undefined;
  const status = editor ? caretStatus(editor, layout) : { page: 1, pages: 1, line: 1, column: 1, section: 1, sections: sectionCount };
  const rulerPages = layout?.pages.map(page => sectionSettings[Number(page.section.slice(1))] ?? pageSettings) ?? [pageSettings];
  const totalPaperHeight = rulerPages.reduce((sum, page) => sum + page.height * 96 / 25.4, 0) + Math.max(0, rulerPages.length - 1) * PAGE_GAP;
  const rulerSettings = sectionSettings[status.section - 1] ?? pageSettings;
  useEffect(() => {
    const update = () => setRevision(value => value + 1);
    editor?.view.dom.addEventListener('hancraft-layout', update);
    return () => editor?.view.dom.removeEventListener('hancraft-layout', update);
  }, [editor]);
  useEffect(() => { if (editor) setFindQuery(editor, showFind ? query : ''); }, [editor, showFind, query]);
  useEffect(() => { window.document.title = document.name; }, [document.name]);
  useEffect(() => { editor?.setEditable(licensed); }, [editor, licensed]);
  useEffect(() => {
    const save = () => commandRef.current('file.save');
    window.addEventListener('jaegeul:save-current', save);
    return () => window.removeEventListener('jaegeul:save-current', save);
  }, []);
  const outline: { label: string; position: number }[] = [];
  editor?.state.doc.forEach((node, position) => {
    if (node.isTextblock && node.textContent.trim()) outline.push({ label: node.textContent, position: position + 1 });
  });

  const notify = useCallback((message: string, error = false) => {
    setToast({ message, error });
  }, []);
  const bridge = rhwpMode ? recoveryBridge(window.hancraft) : undefined;
  const [recovery] = useState(() => bridge && new Recovery(bridge, message => notify(message, true)));
  const detachDocument = useCallback(async (epoch?: number, fromLoad = false) => {
    // A late password prompt can still replace a newer ordinary document.
    if (!fromLoad && loadMayFinishLate.current === 'protected') setProtection(true);
    ++documentSession.current;
    customSource.current = undefined;
    ++studioDirtyGeneration.current;
    detached.current = true;
    dirtyRef.current = true;
    setStudioDirty(true);
    nativeTarget.current = { epoch };
    setDocument(previous => ({ ...previous, name: '제목 없음.hwpx', warnings: [], importedFrom: undefined }));
    await recovery?.replace(null, true);
  }, [recovery, setProtection]);

  const epochMatches = useCallback(async (target: Studio, expected: number | undefined, session: number) => {
    const actual = await studioEpoch(target);
    if (session !== documentSession.current || studioLoadsInFlight.current) return false;
    if (actual !== undefined && actual === expected) return true;
    if (actual !== undefined) await detachDocument(actual);
    notify('열린 문서가 바뀌었거나 확인되지 않습니다. 화면의 내용을 확인하고 다른 이름으로 저장해 주세요.', true);
    return false;
  }, [detachDocument, notify]);
  const [drafts, setDrafts] = useState<RecoveryItem[] | null>(bridge ? null : []);
  useEffect(() => {
    if (!bridge || !licensed || drafts !== null) return;
    let active = true;
    const unavailable = () => {
      if (active) { setDrafts([]); notify('복구본 목록을 읽지 못했습니다. 보관된 파일은 그대로 유지됩니다.', true); }
    };
    bridge.recoveryList().then(items => {
      // An unselectable list must not keep Finder opens and commands waiting.
      if (items.length && items.every(item => item.unavailable)) return unavailable();
      if (active) setDrafts(items);
    }).catch(unavailable);
    return () => { active = false; };
  }, [bridge, licensed, drafts, notify]);
  useEffect(() => {
    if (!window.hancraft?.listFonts) return;
    let active = true;
    window.hancraft.listFonts().then(fonts => { if (active) setInstalledFonts(fonts); })
      .catch(() => { if (active) notify('설치된 글꼴 목록을 읽지 못했습니다. 기본 글꼴과 문서 글꼴은 계속 사용할 수 있습니다.', true); })
      .finally(() => { if (active) setFontsLoading(false); });
    return () => { active = false; };
  }, [notify]);
  useEffect(() => {
    if (!saveMenu) return;
    const items = saveControls.current?.querySelectorAll<HTMLButtonElement>('[role=menuitem]');
    items?.[saveMenuFocusLast.current ? items.length - 1 : 0]?.focus();
    const outside = (event: PointerEvent) => { if (!saveControls.current?.contains(event.target as Node)) setSaveMenu(false); };
    const dismiss = () => {
      if (saveControls.current?.querySelector('[role=menu]')?.contains(window.document.activeElement)) saveTrigger.current?.focus();
      setSaveMenu(false);
    };
    window.document.addEventListener('pointerdown', outside);
    window.addEventListener('resize', dismiss);
    window.document.querySelector('.format-toolbar')?.addEventListener('scroll', dismiss);
    return () => {
      window.document.removeEventListener('pointerdown', outside);
      window.removeEventListener('resize', dismiss);
      window.document.querySelector('.format-toolbar')?.removeEventListener('scroll', dismiss);
    };
  }, [saveMenu]);
  useEffect(() => { if (!toast) return; const timer = window.setTimeout(() => setToast(null), toast.error ? 12000 : 4500); return () => clearTimeout(timer); }, [toast]);
  const hasPendingEdits = useCallback(() => {
    if (rhwpMode || !editor || editor.isDestroyed) return dirtyRef.current;
    return editor.view.composing || (baseline.current !== '' && JSON.stringify(editor.getJSON()) !== baseline.current);
  }, [editor]);
  const waitForDocument = useCallback(async () => {
    // Keep a pending menu choice ahead of Finder until a decision is made.
    // Normal saves already in progress can accept a later request, while
    // a closing save must hand the queue back to the main process.
    while (closingSave.current || pendingPastes.current || pendingOutputs.current ||
           (cancelPending.current && !saving.current && hasPendingEdits())) {
      await new Promise<void>(resolve => { wakeFinder.current = resolve; });
      wakeFinder.current = null;
    }
  }, [hasPendingEdits]);
  useEffect(() => {
    const protect = (event: BeforeUnloadEvent) => { if (hasPendingEdits() || saving.current || pendingPastes.current) { event.preventDefault(); event.returnValue = ''; } };
    window.addEventListener('beforeunload', protect);
    return () => window.removeEventListener('beforeunload', protect);
  }, [hasPendingEdits]);

  useEffect(() => {
    if (!rhwpMode || !studioHost.current) return;
    let live = true, timer = 0;
    const pending = createDocumentStudio(studioHost.current);
    studioReady.current = pending;
    pending.then(instance => {
      if (!live) { instance.destroy(); return; }
      studio.current = instance;
      // ponytail: polls dirty state (300ms window before close). The SDK's documentChanged event only covers
      // agent edits, and getDocumentState() hashes the whole document, so the poll uses cheap calls only.
      let tick = 0, counting = false, lastCheck = 0, failedChecks = 0, warned = false;
      let counted: { sequence: number; revision: number | undefined } | undefined;
      timer = window.setInterval(() => {
        const poll = ++tick;
        const generation = studioDirtyGeneration.current;
        const sequence = studioLoadSeq.current;
        const current = () => live && sequence === studioLoadSeq.current && !studioLoadsInFlight.current;
        const unavailable = () => {
          if (!current() || generation !== studioDirtyGeneration.current || poll <= lastCheck) return;
          lastCheck = poll;
          dirtyRef.current = true;
          setStudioDirty(true);
          if (++failedChecks >= 3 && !warned && recovery && licensedRef.current) {
            warned = true;
            notify('문서의 변경 상태를 확인하지 못해 자동 복구가 지연됩니다. 직접 저장해 주세요.', true);
          }
        };
        void instance.commands.context().then(context => {
          if (!current() || poll <= lastCheck) return;
          if (!context) return unavailable();
          // Partial replies can still contain valid selection and formatting data.
          // Preserve controls for fields the Studio did not report.
          setStudioContext(previous => {
            const selectionKnown = typeof context.hasSelection === 'boolean' || typeof context.inPictureObjectSelection === 'boolean';
            const canCopy = selectionKnown ? Boolean(context.hasSelection || context.inPictureObjectSelection) : previous.canCopy;
            const next = {
              canUndo: typeof context.canUndo === 'boolean' ? context.canUndo : previous.canUndo,
              canRedo: typeof context.canRedo === 'boolean' ? context.canRedo : previous.canRedo,
              canCopy, canCut: selectionKnown ? canCopy && !context.isFormMode : previous.canCut,
              inTable: typeof context.inTable === 'boolean' ? context.inTable : previous.inTable,
            };
            return Object.entries(next).every(([key, value]) => previous[key as keyof typeof next] === value) ? previous : next;
          });
          // The zoom slider and value show the studio's zoom (context.zoom: 1 = 100%).
          if (typeof context.zoom === 'number' && Number.isFinite(context.zoom) && context.zoom > 0) setZoom(previous => Math.round(context.zoom as number * 100) === previous ? previous : Math.round(context.zoom as number * 100));
          if (context.caretFormat !== undefined) {
            const format = (context.caretFormat ?? {}) as typeof studioFormat;
            setStudioFormat(previous => JSON.stringify(previous) === JSON.stringify(format) ? previous : format);
          }
          if (generation !== studioDirtyGeneration.current) return;
          if (typeof context.isDirty !== 'boolean') return unavailable();
          // A dirty reply without a usable revision cannot drive autosave.
          if (recovery && !protectedSource.current && context.isDirty && context.composing !== true &&
              (context.composing !== false || typeof context.recoveryRevision !== 'number' ||
               !Number.isSafeInteger(context.recoveryRevision) || context.recoveryRevision < 0)) return unavailable();
          lastCheck = poll;
          failedChecks = 0;
          warned = false;
          const value = context.isDirty || context.composing !== false || detached.current || Boolean(recovery?.restored);
          const session = documentSession.current;
          const epoch = nativeTarget.current.epoch;
          // The host's recovery export has no password. Never persist it for a protected source.
          if (!protectedSource.current) void recovery?.poll(context, instance, activeName.current,
            () => current() && licensedRef.current && session === documentSession.current,
            undefined, loadMayFinishLate.current ? () => epochMatches(instance, epoch, session) : undefined, customSource.current);
          setStudioDirty(value); dirtyRef.current = value;

          // Unsaved documents may sit idle for hours. Only a new revision (including an undo
          // to the saved state) or a different document needs a new full text read.
          if (poll % 10 || counting || context.composing) return;
          const revision = typeof context.recoveryRevision === 'number' ? context.recoveryRevision : undefined;
          if (counted?.sequence === sequence && counted.revision === revision && (revision !== undefined || !value)) return;
          const request = ++studioCountRequest.current;
          counting = true;
          return instance.hwpctrl.call('GetTextFile', ['UNICODE', '']).then(text => {
            if (!current() || request !== studioCountRequest.current) return;
            const counts = studioTextStatistics(text);
            counted = { sequence, revision };
            setStudioStatus(previous => previous.characters === counts.characters && previous.charactersNoSpaces === counts.charactersNoSpaces
              ? previous : { ...previous, ...counts });
          }).finally(() => { counting = false; });
        }, unavailable).catch(() => {});
        if (poll % 5 === 0 && current()) {
          void studioPageStatus(instance).then(({ page, pages }) => {
            if (!current()) return;
            if (recovery) recovery.pages = pages || 1;
            setStudioStatus(previous => {
              const nextPage = page || previous.page, nextPages = pages || previous.pages;
              return previous.page === nextPage && previous.pages === nextPages ? previous : { ...previous, page: nextPage, pages: nextPages };
            });
          }).catch(() => {});
        }
      }, 300);
    }).catch(error => setStudioError(error instanceof Error ? error.message : String(error)));
    return () => { live = false; clearInterval(timer); studio.current?.destroy(); studio.current = null; };
  }, []);

  const loadDocument = useCallback((next: HwpxDocument, path?: string, revision?: string, targetKey?: string) => {
    if (!editor) return;
    const nextDoc = editor.schema.nodeFromJSON(next.content);
    documentImages.current = next.images ?? {};
    editor.view.updateState(EditorState.create({ schema: editor.schema, doc: nextDoc, plugins: editor.state.plugins }));
    baseline.current = JSON.stringify(editor.getJSON());
    documentSession.current++;
    supersedeOpening();
    savedBytes.current = next.source;
    nativeTarget.current = revision ? { path, revision, targetKey } : {};
    setImporting(false);
    setDocument(next); setQuery(''); setPalette(null); setShowSamples(false); setFileMenu(false); setRevision(value => value + 1);
  }, [editor, supersedeOpening]);

  const confirmReplace = useCallback((action: () => void): Promise<void> => new Promise(resolve => {
    if (pendingOutputs.current) {
      notify('인쇄나 PDF 내보내기가 끝난 뒤 다시 시도해 주세요.', true);
      resolve();
      return;
    }
    pendingRevision.current++;
    cancelPending.current?.();
    const finish = () => {
      cancelPending.current = null;
      resolve();
      wakeFinder.current?.();
    };
    const replace = () => {
      if (pendingOutputs.current) notify('인쇄나 PDF 내보내기가 끝난 뒤 다시 시도해 주세요.', true);
      else action();
      finish();
    };
    if (hasPendingEdits() || (saving.current && savingEdits.current)) {
      cancelPending.current = finish;
      setPending(() => replace);
    } else { setPending(null); replace(); }
  }), [hasPendingEdits, notify]);

  // The 300ms poll can lag a keystroke; ask the studio directly before replacing the document.
  const refreshStudioDirty = useCallback(async (target: Studio, { savedSnapshot = false, replacing = false } = {}) => {
    if (pendingPastes.current) return false;
    const generation = ++studioDirtyGeneration.current;
    // Resolve identity before asking about the last keystroke. Waiting for a
    // selection reply after the save prompt would let new input go unnoticed.
    // A late load may look clean, so preserve the previous draft before
    // closing or replacing it even when the dirty-only recovery poll did not run.
    if (loadMayFinishLate.current && !studioLoadsInFlight.current &&
        !await epochMatches(target, nativeTarget.current.epoch, documentSession.current)) return false;
    if (generation !== studioDirtyGeneration.current) return false;
    const previous = replacing ? await studioEpoch(target) : undefined;
    if (generation !== studioDirtyGeneration.current || pendingPastes.current) return false;
    if (loadMayFinishLate.current && previous !== undefined && previous !== nativeTarget.current.epoch) {
      await detachDocument(previous);
      return false;
    }
    // Never discard edits on an incomplete reply, or let a failed older read
    // turn a newer document dirty. Keep the close guard in sync across renders.
    let value = true;
    try {
      const context = await target.commands.context();
      value = (!savedSnapshot && (detached.current || Boolean(recovery?.restored))) || context.composing !== false || context.isDirty !== false;
    } catch { /* unavailable state still requires confirmation */ }
    if (generation !== studioDirtyGeneration.current) return false;
    setStudioDirty(value);
    dirtyRef.current = value;
    return { previous };
  }, [recovery, epochMatches, detachDocument]);

  // Electron main awaits this before closing so a keystroke just before ⌘Q/close is not missed by the poll.
  useEffect(() => {
    window.__jaegeulRefreshDirtyBeforeClose = async () => {
      if (saving.current || pendingOutputs.current) return false;
      if (rhwpMode) {
        // Leave time for the native close guard (10 s) to receive a rejection.
        let expired = false;
        let timer: number | undefined;
        const check = async () => {
          // Until the studio is ready there is no document to edit, so a slow start must not block quitting.
          // It shares this thread: once it can take input, its ready reply arrives well within the wait.
          const target = studio.current ?? await Promise.race([
            studioReady.current?.catch(() => null), new Promise<null>(resolve => window.setTimeout(resolve, 2000, null))]);
          if (!expired && target && !await refreshStudioDirty(target)) throw new Error('문서 상태를 다시 확인해 주세요.');
        };
        const deadline = new Promise<never>((_, reject) => {
          timer = window.setTimeout(() => {
            expired = true;
            ++studioDirtyGeneration.current;
            reject(new Error('문서 저장 상태 확인 시간이 초과되었습니다.'));
          }, 8000);
        });
        try { await Promise.race([check(), deadline]); }
        finally { window.clearTimeout(timer); }
      }
      return !saving.current && !pendingOutputs.current;
    };
    return () => { delete window.__jaegeulRefreshDirtyBeforeClose; };
  }, [refreshStudioDirty]);

  // A timed-out SDK request can still swap the document in the iframe. Even a
  // rejected initialization can have swapped it already. Do not inherit the
  // previous document's destination or discard its recovery snapshot.
  const loadStudioFile = useCallback(async (target: Studio, previous: number | undefined, ...args: Parameters<Studio['loadFile']>) => {
    const { passwordMarked: protectedInput, tracked, distribution } = sourceFlags(args[0]);
    let loaded;
    try {
      loaded = await target.loadFile(...args);
    } catch (error) {
      const timedOut = error instanceof Error && error.message === 'Request timeout: loadFile';
      const after = await studioEpoch(target);
      const swapped = previous !== undefined && after !== undefined && previous !== after;
      if (timedOut) {
        if (protectedInput && !swapped) loadMayFinishLate.current = 'protected';
        else loadMayFinishLate.current ??= 'plain';
      }
      if (previous === undefined || previous !== after) {
        // Only one swap can identify this request. A second swap may be
        // an earlier protected document finishing after its SDK timeout.
        const singleSwap = swapped && after === (nativeTarget.current.epoch ?? previous) + 1;
        setProtection(protectedInput || (!singleSwap && (protectedSource.current || loadMayFinishLate.current === 'protected')));
        await detachDocument(after, true);
        throw new Error('문서 열기 결과를 확인하지 못했습니다. 화면의 내용을 확인하고 다른 이름으로 저장해 주세요.');
      }
      if (timedOut) {
        // Same document for now. Keep its draft guarded and require an explicit destination.
        nativeTarget.current = { epoch: after };
        throw new Error('문서 열기 결과를 확인하지 못했습니다. 화면의 내용을 확인하고 다른 이름으로 저장해 주세요.');
      }
      throw error;
    }
    const epoch = loadMayFinishLate.current ? await studioEpoch(target) : undefined;
    // Studio increments the epoch once per installed document. If a timed-out
    // request also finished, the current bytes may belong to either request.
    // The pre-load query can itself fail or observe the late swap. Prefer the
    // last confirmed epoch of the document we were about to replace.
    const before = nativeTarget.current.epoch ?? previous;
    if (epoch !== undefined && (before === undefined || epoch > before + 1)) {
      setProtection(protectedInput || loadMayFinishLate.current === 'protected');
      await detachDocument(epoch);
      throw new Error('두 문서가 연이어 열렸습니다. 화면의 내용을 확인하고 다른 이름으로 저장해 주세요.');
    }
    setProtection(protectedInput);
    return { ...loaded, tracked, distribution, epoch };
  }, [detachDocument, setProtection]);

  const openBytes = useCallback(async (bytes: Uint8Array, name: string, path?: string, draftId?: string, writes?: Set<string>, fileRevision?: string, targetKey?: string) => {
    let loaded: boolean | null = null;
    const revision = supersedeOpening();
    const sourceName = name;
    // Opening reads the file before the user answers the save prompt. Do not reload
    // stale bytes over the edits just saved to that destination (including Finder NFD).
    const justSavedHere = () => path && (writes?.has(path.normalize('NFC')) || (targetKey && writes?.has(targetKey)));
    // The superseded conversion can no longer clear its own progress notice.
    // A new open may be cancelled before the studio starts loading anything.
    setImporting(false);
    if (justSavedHere()) return;
    let office: Awaited<ReturnType<typeof importOfficeInWorker>> | undefined;
    if (/\.(docx|pdf)$/i.test(name)) {
      setImporting(true);
      try {
        const controller = new AbortController();
        pendingImport.current = controller;
        office = await importOfficeInWorker(bytes, name, controller.signal);
        if (revision !== openingRevision.current) return;
        bytes = office.bytes; name = office.name; path = undefined;
      } catch (error) {
        if (revision === openingRevision.current) notify(error instanceof Error ? error.message : '문서를 가져오지 못했습니다. 원본은 변경하지 않았습니다.', true);
        return;
      } finally {
        if (revision === openingRevision.current) { pendingImport.current = null; setImporting(false); }
      }
    }
    // Studio also imports HML. The fallback HWP converter only accepts
    // legacy HWP input, so let the HWPX parser diagnose a damaged package.
    const archive = bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
    const hwp = /\.hwp$/i.test(name) || (rhwpMode && !archive) || (bytes[0] === 0xd0 && bytes[1] === 0xcf) ||
      new TextDecoder().decode(bytes.subarray(0, 17)) === 'HWP Document File';
    if (rhwpMode) {
      // A Finder document can arrive before the studio iframe is ready: wait instead of dropping it.
      const target = studio.current ?? await studioReady.current?.catch(() => null);
      if (revision !== openingRevision.current) return;
      if (!target) { notify('문서 화면을 불러오지 못해 문서를 열 수 없습니다. 원본은 변경하지 않았습니다.', true); return; }
      // A queued load can install an editable document before its reply arrives.
      // Ask about edits only after that load has settled.
      if (studioLoadsInFlight.current) await studioLoadQueue.current;
      if (finishingSave.current) await finishingSave.current;
      if (revision !== openingRevision.current || justSavedHere()) return;
      // Conversion leaves the current document editable; check its latest edits before replacing it.
      const checked = await refreshStudioDirty(target, { replacing: true });
      if (revision !== openingRevision.current) return;
      if (!checked) { notify('저장 상태를 다시 확인하고 문서를 열어 주세요.', true); return; }
      let loading = Promise.resolve();
      await confirmReplace(() => {
        if (revision !== openingRevision.current || justSavedHere()) return;
        if (pendingPastes.current) { notify('붙여넣기가 끝난 뒤 다시 열어 주세요.', true); return; }
        setImporting(true);
        studioLoadSeq.current++; studioLoadsInFlight.current++;
        loading = studioLoadQueue.current.then(async () => {
          try {
            if (revision !== openingRevision.current) return;
            if (draftId && !licensedRef.current) return;
            loaded = false;
            const initialCheck = studioDirtyGeneration.current;
            // Older HWP conversions can be displayed but fail on the next export.
            // Keep the original path for pending-read checks only.
            const input = bytes;
            const unprotected = archive && !sourceFlags(bytes).passwordMarked;
            if (unprotected && !hwp && !office && /\.hwpx$/i.test(name))
              bytes = completeHwpExport(bytes);
            const repaired = !draftId && bytes !== input;
            if (repaired) name = name.replace(/\.hwpx$/i, ' (보정 사본).hwpx');
            const source = unprotected ? studioSource(bytes) : undefined;
            const result = await loadStudioFile(target, checked.previous, source?.input ?? bytes, name, { skipUnsavedGuard: true, ...(draftId && { suppressDialogs: true }) });
            documentSession.current++;
            customSource.current = source;
            loaded = true;
            await recovery?.replace(draftId);
            if (recovery) recovery.pages = result.pageCount;
            // Loads are serialized: this is now the displayed document, even if a newer request fails.
            detached.current = false;
            nativeTarget.current = protectedSource.current || repaired || hwp || !path || !fileRevision || (loadMayFinishLate.current && result.epoch === undefined)
              ? { epoch: result.epoch } : { path, revision: fileRevision, targetKey, epoch: result.epoch };
            // Imported originals are kept; edits go to a separately named HWPX.
            const converting = hwp && !archive;
            const warnings = office?.warnings ?? (converting
              ? ['원본은 그대로 두고 HWPX 사본으로 저장합니다. 기호와 공백, 개체 위치나 쪽 수가 달라질 수 있습니다.']
              : []);
            if (repaired) warnings.push('이전 HWP 변환본에서 빠진 글자 모양을 채웠습니다. 원본은 그대로 두고 사본으로 저장합니다.');
            if (converting && result.tracked) {
              warnings.push('변경 이력이 빠지거나 삭제한 글이 다시 보일 수 있습니다. 공유하기 전에 사본을 확인해 주세요.');
            }
            if (converting && result.distribution) {
              warnings.push('배포용 문서입니다. HWPX 사본에는 배포 설정이 유지되지 않을 수 있으니 공유하기 전에 확인해 주세요.');
            }
            setDocument(previous => ({ ...previous, name: hwp ? `${name.replace(/\.hwpx?$/i, '')} (HWP 변환).hwpx` : name,
              warnings, importedFrom: office || converting || repaired ? sourceName : undefined }));
            // A native close check can observe input in the new document while
            // its load reply is pending. Keep that observation through beforeunload.
            const changed = Boolean(draftId) || (studioDirtyGeneration.current !== initialCheck && dirtyRef.current);
            studioDirtyGeneration.current++;
            setStudioDirty(changed); dirtyRef.current = changed;
          } catch (error) { if (revision === openingRevision.current) notify(error instanceof Error ? error.message : '문서를 열지 못했습니다.', true); }
          finally { studioLoadSeq.current++; studioLoadsInFlight.current--; if (revision === openingRevision.current) setImporting(false); }
        });
        studioLoadQueue.current = loading;
      });
      // Keep the external-open queue waiting until this document has really loaded or failed.
      await loading;
      return loaded;
    }
    if (hwp) setImporting(true);
    try {
      const next = hwp ? await importHwpInWorker(bytes, name) : openHwpx(bytes, name);
      if (office) { next.importedFrom = sourceName; next.warnings = [...office.warnings, ...next.warnings]; }
      if (revision !== openingRevision.current) return;
      await confirmReplace(() => { if (revision === openingRevision.current && !justSavedHere()) loadDocument(next, hwp ? undefined : path, hwp || !path ? undefined : fileRevision, targetKey); });
    }
    catch (error) { if (revision === openingRevision.current) notify(error instanceof Error ? error.message : '문서를 열지 못했습니다.', true); }
    finally { if (revision === openingRevision.current) setImporting(false); }
  }, [confirmReplace, loadDocument, loadStudioFile, notify, refreshStudioDirty, supersedeOpening]);

  const readNative = useCallback(async (bridge: NonNullable<Window['hancraft']>, finder: boolean) => {
    const read = ++requestOrder.current;
    const writes = new Set<string>();
    pendingReads.current.add(writes);
    try {
      const file = await (finder ? bridge.takeOpenFile!() : bridge.openFile());
      if (!file) return false;
      // A command can also start while takeOpenFile is reading the bytes.
      if (finder) await waitForDocument();
      if (read < readRevision.current) return true;
      if ('error' in file) notify(file.error, true);
      else {
        // A dismissed chooser must not invalidate a file already taken from Finder.
        readRevision.current = read;
        if (finder) finderOpening.current = true;
        await openBytes(new Uint8Array(file.bytes), file.name, file.path, undefined, writes, file.revision, file.targetKey);
      }
      return true;
    } catch (error) {
      if (finder || read >= readRevision.current)
        notify(error instanceof Error ? error.message : finder ? '문서를 열지 못했습니다.' : '파일을 열지 못했습니다.', true);
      return false;
    } finally {
      if (finder) finderOpening.current = false;
      pendingReads.current.delete(writes);
    }
  }, [openBytes, notify, waitForDocument]);

  useEffect(() => {
    if (!editor || !licensed || !drafts || drafts.length || !window.hancraft?.takeOpenFile) return;
    const bridge = window.hancraft;
    let active = true;
    const receive = () => {
      externalOpenQueue.current = externalOpenQueue.current.then(async () => {
        while (active && licensedRef.current) {
          await waitForDocument();
          if (closingSave.current) continue;
          if (!active || !licensedRef.current || !await readNative(bridge, true)) break;
        }
      });
    };
    const unsubscribe = bridge.onOpenFileAvailable?.(receive);
    void receive();
    return () => { active = false; unsubscribe?.(); };
  }, [editor, licensed, readNative, drafts, waitForDocument]);

  const skippedSaveAs = useRef(false);
  const saveFeedback = useCallback((message: string, error = false) => {
    if (skippedSaveAs.current) {
      skippedSaveAs.current = false;
      message += ' 저장 중 요청하신 ‘다른 이름으로 저장’은 실행되지 않았습니다. 다시 시도해 주세요.';
      error = true;
    }
    notify(message, error);
    window.dispatchEvent(new CustomEvent('jaegeul:save-feedback', { detail: { message, error } }));
  }, [notify]);

  const save = useCallback(async (mode: 'save' | 'saveAs' = 'save'): Promise<boolean> => {
    if (saving.current) {
      if (mode === 'saveAs') {
        skippedSaveAs.current = true;
        // 먼저 시작한 저장이 끝나기 전에는 잠금 화면에 완료 신호를 보내지 않습니다.
        notify('저장 중입니다. 끝난 뒤에 ‘다른 이름으로 저장’을 다시 시도해 주세요.', true);
      }
      return false;
    }
    if (pendingPastes.current) { saveFeedback('붙여넣기가 끝난 뒤 다시 저장해 주세요.', true); return false; }
    ++saveSequence.current;
    if (!editor) { saveFeedback('편집기를 준비하고 있습니다. 잠시 후 다시 저장해 주세요.', true); return false; }
    saving.current = true;
    savingEdits.current = hasPendingEdits();
    setBusy(true);
    let finished: (() => void) | undefined;
    window.dispatchEvent(new Event('jaegeul:save-start'));
    const recordSavedName = (name: string) => {
      setDocument(previous => previous.importedFrom
        ? { ...previous, name, importedFrom: undefined, warnings: [] }
        : { ...previous, name });
    };
    const writeFile = async (bytes: Uint8Array, name: string, path?: string, revision?: string) => {
      const destination = nativeTarget.current;
      if (protectedSource.current) {
        return window.hancraft!.saveFile(Array.from(bytes), name.replace(/\.hwpx$/i, ' (암호 없는 사본).hwpx'),
          { mode: 'saveAs', unprotectedCopy: true });
      }
      const overwrite = mode === 'save' && path && revision;
      try {
        return await window.hancraft!.saveFile(Array.from(bytes), name, overwrite ? { mode, path, revision, targetKey: destination.targetKey } : { mode });
      } catch (error) {
        // Electron serializes IPC errors as messages. Retry with the native chooser
        // only for a stale destination, never clear a newer document's path.
        if (overwrite && destination === nativeTarget.current && error instanceof Error &&
            /다른 이름으로 저장|ENOENT|ENOTDIR|ENODEV|ESTALE|선택한 경로에만/.test(error.message)) {
          nativeTarget.current = { epoch: destination.epoch };
          throw new Error('원본이 변경되었거나 경로를 확인할 수 없습니다. 다시 저장하면 다른 이름으로 저장할 수 있습니다.');
        }
        throw error;
      }
    };
    try {
      if (rhwpMode) {
        const target = studio.current ?? await studioReady.current;
        if (!target) { saveFeedback('문서 화면을 불러오지 못해 저장하지 않았습니다.', true); return false; }
        // Name, path and document identity are captured together; if any load starts or ends before the
        // write, these bytes may belong to another document, so nothing is written.
        // A load already under way has replaced (or is replacing) the studio document; refuse rather than guess.
        if (studioLoadsInFlight.current > 0) { saveFeedback('문서를 여는 중이라 저장하지 않았습니다. 열기가 끝난 뒤 다시 저장해 주세요.', true); return false; }
        const session = documentSession.current;
        const exportSequence = studioLoadSeq.current;
        const name = /\.hwpx$/i.test(document.name) ? document.name : `${document.name}.hwpx`;
        const destination = nativeTarget.current;
        const context = await target.commands.context();
        if (context?.composing !== false) {
          saveFeedback('한글 입력이 끝난 뒤 다시 저장해 주세요.', true);
          return false;
        }
        savingEdits.current = context.isDirty !== false || Boolean(recovery?.restored);
        const documentEpoch = await studioEpoch(target);
        if (documentEpoch === undefined) throw new Error('저장할 문서를 확인하지 못했습니다. 다시 저장해 주세요.');
        if (loadMayFinishLate.current && destination.epoch !== documentEpoch) {
          if (session === documentSession.current && !studioLoadsInFlight.current) await detachDocument(documentEpoch);
          saveFeedback('열린 문서가 바뀌었습니다. 화면의 내용을 확인하고 다시 저장해 주세요.', true);
          return false;
        }
        const { path, revision } = destination;
        const bytes = await target.exportHwpx();
        if (loadMayFinishLate.current && !await epochMatches(target, documentEpoch, session)) {
          saveFeedback('저장할 문서가 바뀌었습니다. 화면의 내용을 확인하고 다시 저장해 주세요.', true);
          return false;
        }
        if (studioLoadSeq.current !== exportSequence) { saveFeedback('문서를 바꾸는 중이라 저장하지 않았습니다. 다시 저장해 주세요.', true); return false; }
        // Keep the raw export for Studio's subsequent byte-for-byte edit check.
        const result = await writeFile(prepareStudioExport(bytes, customSource.current), name, path, revision);
        if (!result) { saveFeedback('저장을 취소했습니다.'); return false; }
        recordWrite(result.path, result.targetKey);
        // Commit the name while the same document owns the screen. A subsequent
        // successful load will replace it. A canceled password prompt will not.
        const loadSeq = studioLoadSeq.current;
        if (loadMayFinishLate.current && !studioLoadsInFlight.current && !await epochMatches(target, documentEpoch, session)) {
          saveFeedback('저장했지만 화면의 문서가 바뀌어 저장한 파일과 연결하지 않았습니다.', true);
          return false;
        }
        const sameDocument = documentSession.current === session;
        let clean = false;
        if (sameDocument) {
          setProtection(false);
          nativeTarget.current = result.revision ? { path: result.path, revision: result.revision, targetKey: result.targetKey, epoch: documentEpoch } : { epoch: documentEpoch };
          recordSavedName(result.name);
          if (studioLoadsInFlight.current) {
            saveFeedback('HWPX 문서를 저장했습니다. 다른 문서를 여는 중입니다.');
            return false;
          }
          studioDirtyGeneration.current++;
          // The studio re-exports and marks clean only if the document still equals the bytes on disk, so an
          // edit made at any point after the export (text, object or table move) stays unsaved.
          const changedDocument = () => {
            saveFeedback('저장했습니다. 그사이 열린 다른 문서에는 저장 결과를 적용하지 않았습니다.');
            return false;
          };
          try { clean = await notifySavedIfUnchanged(target, result.name, bytes, documentEpoch); }
          catch {
            if (studioLoadSeq.current === loadSeq) {
              await refreshStudioDirty(target);
              saveFeedback('파일은 저장했지만 편집 화면의 저장 상태를 갱신하지 못했습니다.', true);
              return false;
            }
            return changedDocument();
          }
          if (studioLoadSeq.current !== loadSeq) return changedDocument();
          // Queue replacement checks behind this final read and draft cleanup.
          // Earlier reads are invalidated by refreshStudioDirty's generation.
          finishingSave.current = new Promise<void>(resolve => { finished = resolve; });
          if (!await refreshStudioDirty(target, { savedSnapshot: clean }) || studioLoadSeq.current !== loadSeq) return changedDocument();
          if (loadMayFinishLate.current && !await epochMatches(target, documentEpoch, session)) return changedDocument();
          if (clean && !dirtyRef.current) detached.current = false;
          if (clean && !dirtyRef.current && studioLoadSeq.current === loadSeq && recovery) {
            const cleaned = await recovery.replace();
            if (studioLoadSeq.current !== loadSeq) return changedDocument();
            if (cleaned !== undefined && !await refreshStudioDirty(target)) return changedDocument();
            if (cleaned === false) {
              saveFeedback('저장했지만 복구본을 정리하지 못했습니다. 다음에 다시 표시될 수 있습니다.' +
                (dirtyRef.current ? ' 그사이 바뀐 내용은 아직 저장되지 않았습니다.' : ''), true);
              return false;
            }
          }
        }
        const stillCurrent = sameDocument && studioLoadSeq.current === loadSeq;
        const currentIsSaved = stillCurrent && clean && !dirtyRef.current;
        saveFeedback(currentIsSaved ? 'HWPX 문서를 저장했습니다.' : stillCurrent ? '저장했습니다. 저장 중 바뀐 내용은 아직 저장되지 않았습니다.' : '저장했습니다. 저장 중 다른 문서를 열어 지금 문서는 아직 저장되지 않았습니다.');
        return currentIsSaved;
      }
      if (editor.view.composing) { saveFeedback('한글 입력이 끝난 뒤 다시 저장해 주세요.', true); return false; }
      const snapshot = editor.getJSON();
      const snapshotSignature = JSON.stringify(snapshot);
      const session = documentSession.current;
      const isChanged = snapshotSignature !== baseline.current;
      const bytes = !isChanged && savedBytes.current ? savedBytes.current : saveHwpx(document, isChanged ? snapshot : document.content);
      let name = /\.hwpx$/i.test(document.name) ? document.name : `${document.name}.hwpx`;
      let { path, revision, targetKey } = nativeTarget.current;
      if (window.hancraft) {
        const result = await writeFile(bytes, name, path, revision);
        if (!result) { saveFeedback('저장을 취소했습니다.'); return false; }
        name = result.name;
        path = result.path;
        revision = result.revision;
        targetKey = result.targetKey;
        recordWrite(path, targetKey);
      } else {
        const url = URL.createObjectURL(new Blob([new Uint8Array(bytes).buffer], { type: 'application/hwp+zip' }));
        const anchor = window.document.createElement('a'); anchor.href = url; anchor.download = name; anchor.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 30000);
        // Browsers do not report cancellation or a failed disk write to this page.
        saveFeedback('다운로드를 요청했습니다. 저장된 파일을 확인해 주세요.');
        return false;
      }
      if (session === documentSession.current) {
        savedBytes.current = bytes;
        nativeTarget.current = revision ? { path, revision, targetKey } : {};
        baseline.current = snapshotSignature;
        // Keep source as the opened snapshot: paragraph/object identities refer to that file.
        recordSavedName(name); setRevision(value => value + 1);
      }
      const currentIsSaved = session === documentSession.current && !hasPendingEdits();
      saveFeedback(currentIsSaved ? 'HWPX 문서를 저장했습니다.' : '저장했습니다. 저장 중 추가한 내용은 아직 저장되지 않았습니다.');
      return currentIsSaved;
    } catch (error) {
      if (error instanceof Error && error.message === 'Request timeout: exportHwpx') {
        saveFeedback('편집기의 응답이 늦어 문서를 저장하지 못했습니다. 잠시 후 다시 저장해 주세요.', true);
      } else {
        saveFeedback(error instanceof Error ? error.message : '문서를 저장하지 못했습니다. 원본은 그대로 유지됩니다.', true);
      }
      return false;
    }
    finally {
      saving.current = false;
      setBusy(false);
      finishingSave.current = null;
      finished?.();
    }
  }, [editor, document, notify, saveFeedback, recovery, refreshStudioDirty, hasPendingEdits, detachDocument, epochMatches, setProtection]);

  const runCommand = useCallback(async (id: string, value?: string) => {
    const savingCommand = ['file.save', 'file.saveAs', 'file.saveAndClose', 'file.saveAndQuit', 'file.saveAndUpdate'].includes(id);
    if (!savingCommand && bridge && (drafts === null || drafts.length > 0)) return;
    if (!licensed && !savingCommand) return;
    setFileMenu(false);
    setPageMenu(false);
    setSaveMenu(false);
    if (id === 'file.save' || id === 'file.saveAs') {
      if (await save(id === 'file.saveAs' ? 'saveAs' : 'save')) wakeFinder.current?.();
      return;
    }
    if (id === 'file.saveAndClose' || id === 'file.saveAndQuit' || id === 'file.saveAndUpdate') {
      if (closingSave.current) return;
      closingSave.current = true;
      try {
        if (!await save() || hasPendingEdits()) return;
        const saved = saveSequence.current;
        try {
          if (id === 'file.saveAndUpdate') await window.hancraft?.quitForUpdate?.();
          else if (id === 'file.saveAndQuit') await window.hancraft?.quitAfterSave?.();
          else await window.hancraft?.closeAfterSave?.();
        }
        catch (error) {
          const reason = error instanceof Error ? error.message : '창을 닫지 못했습니다.';
          // A late close failure must not finish a newer save on the lock screen.
          if (saved === saveSequence.current) saveFeedback('문서는 저장했습니다. ' + reason, true);
          else notify(reason, true);
        }
      } finally {
        closingSave.current = false;
        wakeFinder.current?.();
      }
      return;
    }
    if (!editor) return;
    if (id === 'help.feedback') { setAbout(false); setHelp(false); setEditorDialog(null); setFeedback(true); return; }
    const replaceDocument = id === 'file.new' || id === 'file.open';
    if (pendingOutputs.current && replaceDocument) {
      notify('인쇄나 PDF 내보내기가 끝난 뒤 다시 시도해 주세요.', true);
      return;
    }
    const input = window.document.activeElement;
    if (input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement) {
      if (id === 'edit.selectAll') { input.select(); return; }
      if (['edit.cut', 'edit.copy', 'edit.paste'].includes(id)) {
        const action = id.slice(5) as 'cut' | 'copy' | 'paste';
        if (window.hancraft) await window.hancraft.editAction(action); else window.document.execCommand(action);
        return;
      }
      if (id === 'edit.undo' || id === 'edit.redo') { window.document.execCommand(id.slice(5)); return; }
    }
    // 앱 메뉴는 조합 중에도 keydown을 거치지 않고 들어옵니다.
    const changesSelectionOrText = (FIELD_EDIT_COMMANDS.includes(id) && id !== 'edit.copy') ||
      id === 'edit.findNext' || id === 'edit.findPrevious' ||
      id.startsWith('insert.') || id.startsWith('table.') || id.startsWith('format.');
    if (!rhwpMode && changesSelectionOrText && editor.view.composing) return;
    // Conversion runs before the Studio load starts. Keep commands off the
    // old document in both editors, but allow another open/new to supersede it.
    const target = rhwpMode ? studio.current ?? await studioReady.current?.catch(() => null) : null;
    if ((importing || studioLoadsInFlight.current || finderOpening.current) && !replaceDocument && !id.startsWith('help.')) {
      notify('문서를 여는 중입니다. 열기가 끝난 뒤 다시 시도해 주세요.', true);
      return;
    }
    if (rhwpMode) {
      if (!target) { notify('문서 화면을 불러오지 못해 명령을 실행하지 않았습니다.', true); return; }
      const nativeEdit = ['edit.cut', 'edit.copy', 'edit.paste', 'edit.selectAll', 'edit.undo', 'edit.redo'].includes(id);
      // Electron이 프레임 안에서 바로 확인하는 명령 외에는 SDK로 조합 상태를 확인합니다.
      if (changesSelectionOrText && !(nativeEdit && window.hancraft?.studioEditAction)) {
        const sequence = studioLoadSeq.current;
        const context = await target.commands.context().catch(() => null);
        if (!context) { notify('문서 화면의 상태를 확인하지 못해 명령을 실행하지 않았습니다.', true); return; }
        if (context.composing || sequence !== studioLoadSeq.current) return;
      }
      if (id === 'file.new') {
        let revision = openingRevision.current;
        if (studioLoadsInFlight.current) await studioLoadQueue.current;
        if (finishingSave.current) await finishingSave.current;
        if (revision !== openingRevision.current) return;
        const checked = await refreshStudioDirty(target, { replacing: true });
        if (revision !== openingRevision.current) return;
        if (!checked) { notify('저장 상태를 다시 확인하고 새 문서를 만들어 주세요.', true); return; }
        let creating = Promise.resolve();
        // Embed mode has no studio "new document" command: load 재글's blank HWPX instead.
        await confirmReplace(() => {
          if (revision !== openingRevision.current) return;
          if (pendingPastes.current) { notify('붙여넣기가 끝난 뒤 새 문서를 만들어 주세요.', true); return; }
          readRevision.current = ++requestOrder.current;
          revision = supersedeOpening();
          const blank = createDocument();
          setImporting(true);
          studioLoadSeq.current++; studioLoadsInFlight.current++;
          creating = studioLoadQueue.current.then(async () => {
            try {
              if (revision !== openingRevision.current) return;
              const initialCheck = studioDirtyGeneration.current;
              const result = await loadStudioFile(target, checked.previous, saveHwpx(blank, blank.content), blank.name, { skipUnsavedGuard: true });
              documentSession.current++;
              customSource.current = undefined;
              // Commit the completed load before allowing the next queued replacement to run.
              await recovery?.replace();
              detached.current = false;
              nativeTarget.current = { epoch: result.epoch }; setDocument(blank);
              const changed = studioDirtyGeneration.current !== initialCheck && dirtyRef.current;
              studioDirtyGeneration.current++;
              setStudioDirty(changed); dirtyRef.current = changed;
            } catch (error) { if (revision === openingRevision.current) notify(error instanceof Error ? error.message : '문서를 열지 못했습니다.', true); }
            finally { studioLoadSeq.current++; studioLoadsInFlight.current--; if (revision === openingRevision.current) setImporting(false); }
          });
          studioLoadQueue.current = creating;
        });
        return creating;
      }
      if (id === 'view.setZoom' && value) {
        // The studio zooms in fixed steps; pick the closest one.
        const steps = [50, 75, 100, 125, 150, 200, 300, 500];
        const wanted = Number(value);
        const step = steps.reduce((best, candidate) => Math.abs(candidate - wanted) < Math.abs(best - wanted) ? candidate : best, 100);
        await target.commands.execute(`view:zoom-${step}`);
        return;
      }
      if (id === 'format.fontSize' || id === 'format.fontFamily' || id === 'format.color' || id === 'format.highlight' || id === 'format.backgroundColor') {
        if (value === undefined && (id === 'format.color' || id === 'format.highlight')) {
          const selected = id === 'format.color' ? 'color' : 'highlight';
          setPalette(previous => previous === selected ? null : selected);
          return;
        }
        if (value === undefined) return;
        const size = id === 'format.fontSize' ? parseFontSize(value) : null;
        if (id === 'format.fontSize' && size === null) return;
        const params = id === 'format.fontSize' ? { fontSize: Math.round(size! * 100) }
          : id === 'format.fontFamily' ? { fontName: value }
          : id === 'format.color' ? { textColor: value }
          : { shadeColor: value || '#ffffff' };
        const result = await target.commands.execute('format:set-char', params);
        if (!result.ok) notify(result.message ?? '글자 서식을 적용하지 못했습니다.', true);
        else { if (id === 'format.color') setLastTextColor(value); setPalette(null); }
        return;
      }
      if (id === 'format.lineSpacing' && value !== undefined) {
        if (!validLineSpacing(paragraphSpacingType, Number(value))) return;
        const lineSpacingType = ({ PERCENT: 'Percent', FIXED: 'Fixed', BETWEEN_LINES: 'SpaceOnly', AT_LEAST: 'Minimum' } as Record<string, string>)[paragraphSpacingType];
        const result = await target.commands.execute('format:set-para', { lineSpacing: Math.round(Number(value) * (paragraphSpacingType === 'PERCENT' ? 1 : 100)), lineSpacingType });
        if (!result.ok) notify(result.message ?? '줄 간격을 적용하지 못했습니다.', true);
        return;
      }
      if (id === 'edit.findPrevious' || id === 'edit.findNext') {
        const result = await target.commands.execute('edit:find-again', { direction: id === 'edit.findPrevious' ? 'previous' : 'next' }, { allowDialog: true });
        if (!result.ok) notify(result.message ?? '검색 결과로 이동하지 못했습니다.', true);
        return;
      }
      if (id === 'document.statistics' || id === 'view.properties') {
        try {
          const sequence = studioLoadSeq.current, request = ++studioCountRequest.current;
          const [text, pages] = await Promise.all([target.hwpctrl.call('GetTextFile', ['UNICODE', '']), target.hwpctrl.call('PageCount')]);
          if (sequence !== studioLoadSeq.current || studioLoadsInFlight.current) return;
          if (request === studioCountRequest.current) setStudioStatus(previous => ({ ...previous, ...studioTextStatistics(text), pages: Number(pages) || previous.pages }));
          setShowProperties(previous => id === 'document.statistics' || !previous);
        } catch (error) { notify(error instanceof Error ? error.message : '문서 정보를 읽지 못했습니다.', true); }
        return;
      }
      const mapped = STUDIO_COMMANDS[id];
      if (mapped) {
        // The native paste may arrive after an earlier clean-state reply.
        // Keep the original document in place through the IPC handoff.
        const paste = id === 'edit.paste';
        const output = id === 'file.print' || id === 'file.exportPdf';
        if (output) ++pendingOutputs.current;
        if (paste) {
          ++pendingPastes.current;
          ++studioDirtyGeneration.current;
        }
        try {
          const result = nativeEdit && window.hancraft?.studioEditAction
            ? await window.hancraft.studioEditAction(id.slice(5) as 'cut' | 'copy' | 'paste' | 'selectAll' | 'undo' | 'redo')
            : await target.commands.execute(mapped, undefined, { allowDialog: true });
          if (!result.ok && result.reason === 'disabled' && output) {
            const action = id === 'file.print' ? '인쇄' : 'PDF 내보내기';
            notify(`${action}를 시작하지 못했습니다. 문서가 열렸는지 확인해 주세요.`, true);
          } else if (!result.ok && result.reason !== 'disabled') {
            notify(result.message ?? `이 명령을 실행하지 못했습니다. (${result.reason})`, true);
          }
        } catch (error) { notify(error instanceof Error ? error.message : '편집 명령을 실행하지 못했습니다.', true); }
        finally {
          if (paste) --pendingPastes.current;
          if (output) --pendingOutputs.current;
          if (paste || output) wakeFinder.current?.();
        }
        return;
      }
    }
    const chain = () => editor.chain().focus();
    if (editorDialog && !savingCommand) return;
    const discreteEdit = (id.startsWith('format.') && !['format.focus', 'format.paragraphFocus', 'format.font', 'format.paragraph'].includes(id)) || id.startsWith('table.') || id === 'insert.table';
    if (discreteEdit) editor.view.dispatch(closeHistory(editor.state.tr));
    if (id === 'file.new') return confirmReplace(() => {
      readRevision.current = ++requestOrder.current;
      loadDocument(createDocument());
    });
    if (id === 'file.open') {
      if (!window.hancraft) return fileInput.current?.click();
      await readNative(window.hancraft, false);
      return;
    }
    if (id === 'file.print') {
      ++pendingOutputs.current;
      try {
        if (window.hancraft) {
          if (!window.hancraft.printDocument) throw new Error('인쇄 기능을 사용하려면 새 버전 앱을 실행해 주세요.');
          const result = await window.hancraft.printDocument();
          if (result.canceled) notify('인쇄를 취소했습니다.');
        } else window.print();
      } catch (error) { notify(error instanceof Error ? error.message : '인쇄에 실패했습니다.', true); }
      finally { --pendingOutputs.current; wakeFinder.current?.(); }
      return;
    }
    if (id === 'file.exportPdf') {
      ++pendingOutputs.current;
      try {
        if (window.hancraft) { const result = await window.hancraft.exportPdf(); notify(result ? 'PDF 파일을 내보냈습니다.' : 'PDF 내보내기를 취소했습니다.'); }
        else window.print();
      } catch (error) { notify(error instanceof Error ? error.message : 'PDF 내보내기에 실패했습니다.', true); }
      finally { --pendingOutputs.current; wakeFinder.current?.(); }
      return;
    }
    if (id === 'edit.undo') chain().undo().run();
    else if (id === 'edit.redo') chain().redo().run();
    else if (id === 'edit.selectAll') chain().selectAll().run();
    else if (['edit.cut', 'edit.copy', 'edit.paste'].includes(id)) {
      editor.commands.focus();
      const action = id.slice(5) as 'cut' | 'copy' | 'paste';
      try { if (window.hancraft) await window.hancraft.editAction(action); else if (!window.document.execCommand(action)) notify('키보드의 Ctrl/⌘ 단축키로 실행해 주세요.'); }
      catch (error) { notify(error instanceof Error ? error.message : '클립보드 작업을 실행하지 못했습니다.', true); }
    }
    else if (id === 'format.bold') chain().toggleBold().run();
    else if (id === 'format.italic') chain().toggleItalic().run();
    else if (id === 'format.underline') chain().toggleUnderline().run();
    else if (id === 'format.strike') chain().toggleStrike().run();
    else if (id === 'format.color') {
      if (value !== undefined) { applyCharacterStyle(editor, { color: value }); setLastTextColor(value); setPalette(null); }
      else setPalette(previous => previous === 'color' ? null : 'color');
    }
    else if (id === 'format.backgroundColor' && value !== undefined) applyCharacterStyle(editor, { backgroundColor: value });
    else if (id === 'format.highlight') {
      if (value !== undefined) { if (value) chain().setMark('highlight', { color: value }).run(); else chain().unsetMark('highlight').run(); setPalette(null); }
      else setPalette(previous => previous === 'highlight' ? null : 'highlight');
    }
    else if (id === 'format.lineSpacing' && value !== undefined && validLineSpacing(paragraphSpacingType, Number(value))) applyParagraphStyle(editor, { lineSpacingType: paragraphSpacingType, lineSpacing: Number(value) });
    else if (id === 'format.fontSize' && value && parseFontSize(value) !== null) chain().setFontSize(`${parseFontSize(value)}pt`).run();
    else if (id === 'format.fontFamily' && value) chain().setFontFamily(value).run();
    else if (id === 'format.applyStyle' && value) {
      try { applySourceStyle(editor, value); editor.commands.focus(undefined, { scrollIntoView: false }); }
      catch (error) { notify(error instanceof Error ? error.message : '스타일을 적용하지 못했습니다.', true); }
    }
    else if (id === 'format.fontSizeIncrease' || id === 'format.fontSizeDecrease') chain().setFontSize(`${stepFontSize(Number.parseFloat(fontSize), id.endsWith('Increase') ? 1 : -1)}pt`).run();
    else if (id.startsWith('format.align')) chain().setTextAlign(({ 'format.alignLeft': 'left', 'format.alignCenter': 'center', 'format.alignRight': 'right', 'format.alignJustify': 'justify' } as Record<string, string>)[id]).run();
    else if (id === 'format.body') chain().unsetFontSize().unsetBold().run();
    else if (id === 'format.heading') chain().setFontSize('20pt').setBold().run();
    else if (id === 'insert.table') chain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run();
    else if (id === 'insert.pageBreak') chain().insertPageBreak().run();
    else if (id === 'table.addRow') chain().addRowAfter().run();
    else if (id === 'table.addColumn') chain().addColumnAfter().run();
    else if (id === 'table.deleteRow') chain().deleteRow().run();
    else if (id === 'table.deleteColumn') chain().deleteColumn().run();
    else if (id === 'table.delete') chain().deleteTable().run();
    else if (id === 'view.zoomIn') setZoom(previous => clampZoom(previous + 10));
    else if (id === 'view.zoomOut') setZoom(previous => clampZoom(previous - 10));
    else if (id === 'view.zoomReset') setZoom(100);
    else if (id === 'view.setZoom' && value && Number.isFinite(Number(value))) setZoom(clampZoom(Number(value)));
    else if (id === 'view.outline') setShowOutline(previous => !previous);
    else if (id === 'view.properties') setShowProperties(previous => !previous);
    else if (id === 'view.paragraphMarks') setParagraphMarks(previous => !previous);
    else if (id === 'view.fitWidth' || id === 'view.fitPage') {
      const space = window.document.querySelector('.canvas-scroll') as HTMLElement | null;
      if (space) setZoom(clampZoom(Math.floor(id === 'view.fitWidth' ? (space.clientWidth - 96) / paperWidth * 100 : Math.min((space.clientWidth - 96) / paperWidth, (space.clientHeight - 70) / paperHeight) * 100)));
    }
    else if (id === 'document.statistics') setShowProperties(true);
    else if (id === 'edit.find') setShowFind(true);
    else if (id === 'edit.findNext' || id === 'edit.findPrevious') {
      if (!matches.length) return;
      const index = (matchIndex + (id === 'edit.findPrevious' ? -1 : 1) + matches.length) % matches.length; setMatchIndex(index); chain().setTextSelection(matches[index]).run();
    }
    else if (id === 'page.settings' || id === 'page.setup') setEditorDialog('page');
    else if (id === 'format.focus' || id === 'format.font') setEditorDialog('font');
    else if (id === 'format.paragraphFocus' || id === 'format.paragraph') setEditorDialog('paragraph');
    else if (id === 'edit.replace') setEditorDialog('replace');
    else if (id === 'help.about') setAbout(true);
    else if (id === 'help.shortcuts') setHelp(true);
    if (discreteEdit) editor.view.dispatch(closeHistory(editor.state.tr));
    setRevision(previous => previous + 1);
  }, [editor, document, importing, save, saveFeedback, hasPendingEdits, confirmReplace, loadDocument, readNative, notify, fontSize, matches, matchIndex, editorDialog, paperWidth, paperHeight, paragraphSpacingType, bridge, drafts, licensed, supersedeOpening]);
  commandRef.current = runCommand;

  const savePrompt = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (!pending || help) return;
    // 저장 중에는 단추가 비활성화됩니다. 취소나 실패 뒤에도 초점을 창 안에 둡니다.
    const panel = savePrompt.current;
    if (busy) panel?.focus();
    else panel?.querySelector('button')?.focus();
  }, [pending, busy, help]);

  // 메뉴로 열면 문서 iframe에 남은 초점 때문에 입력과 Esc가 뒤 문서로 갑니다.
  const helpClose = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!help) return;
    const previous = window.document.activeElement;
    helpClose.current?.focus();
    return () => {
      const active = window.document.activeElement;
      if (!(previous instanceof HTMLElement) || !previous.isConnected || (active && active !== window.document.body)) return;
      // 본문은 편집기를 통해 초점과 선택 범위를 함께 복원합니다.
      if (editor && !editor.isDestroyed && previous === editor.view.dom) editor.view.focus();
      else previous.focus();
    };
  }, [help, editor]);

  useEffect(() => {
    const nativeCommands = new Set(['format.fontSizeIncrease', 'format.fontSizeDecrease', 'insert.pageBreak', 'file.new', 'file.open', 'file.save', 'file.saveAs', 'file.print', 'file.saveAndClose', 'file.saveAndQuit', 'file.saveAndUpdate', 'file.exportPdf', 'edit.undo', 'edit.redo', 'edit.selectAll', 'edit.cut', 'edit.copy', 'edit.paste', 'edit.find', 'edit.findNext', 'edit.findPrevious', 'edit.replace', 'format.font', 'format.paragraph', 'page.setup', 'page.number', 'view.zoomIn', 'view.zoomOut', 'view.zoomReset']);
    const onKey = (event: KeyboardEvent) => {
      // A prefix applies only to the very next key, even if IME or a dialog handles it.
      const prefix = shortcutPrefix.current;
      shortcutPrefix.current = null;
      if (event.isComposing || event.keyCode === 229) return;
      if (window.document.querySelector('.editor-dialog,.about-dialog,.feedback-dialog,.recovery-dialog,.update-dialog')) return;
      const target = event.target as HTMLElement;
      // 앱 메뉴와 마찬가지로 저장 단축키는 유지합니다. 도움말의 Esc는 아래에서 처리합니다.
      if (window.document.querySelector('.save-prompt,.welcome-dialog[open]') || (event.key !== 'Escape' && window.document.querySelector('.help-modal'))) {
        const id = commandForKey(event);
        if (id !== 'file.save' && id !== 'file.saveAs') {
          // 본문에 초점이 남아 있으면 편집기 자체의 단축키 처리도 막습니다.
          if (id && target.closest?.('.document-content')) { event.preventDefault(); event.stopPropagation(); }
          return;
        }
      }
      if ((target.tagName === 'INPUT' || target.tagName === 'SELECT') && !['Escape', 'F1', 'F2', 'F7'].includes(event.key) && !['edit.findNext', 'edit.findPrevious', 'format.font', 'format.paragraph', 'format.focus', 'format.paragraphFocus'].includes(commandForKey(event) ?? '')) return;
      let id: string | null = null;
      if (event.key === 'Escape') {
        if (saveControls.current?.contains(target) && saveTrigger.current?.getAttribute('aria-expanded') === 'true') {
          event.preventDefault(); saveTrigger.current.focus();
        }
        setFileMenu(false); setPageMenu(false); setSaveMenu(false); setShowFind(false); setHelp(false); setPalette(null); return;
      }
      if (prefix && Date.now() - prefix.at < 1800 && !event.ctrlKey && !event.metaKey && !event.altKey) {
        const suffix = event.key.toLowerCase();
        id = ({ n: { t: 'insert.table' }, q: { i: 'document.statistics', d: 'document.statistics', f: 'edit.find' }, g: { q: 'view.zoomReset' } } as Record<string, Record<string, string>>)[prefix.key]?.[suffix] ?? null;
      } else if (event.ctrlKey && !event.metaKey && !event.altKey && ['n', 'q', 'g'].includes(event.key.toLowerCase())) {
        shortcutPrefix.current = { key: event.key.toLowerCase(), at: Date.now() }; event.preventDefault(); event.stopPropagation(); return;
      }
      id ??= commandForKey(event);
      if (!id) return;
      if (window.hancraft && (event.metaKey || id === 'page.setup') && nativeCommands.has(id)) return;
      if (!window.hancraft && ['edit.cut', 'edit.copy', 'edit.paste'].includes(id)) return;
      event.preventDefault(); event.stopPropagation(); commandRef.current(id);
    };
    window.addEventListener('keydown', onKey, true);
    const unsubscribe = window.hancraft?.onCommand(id => {
      // 문서 위 창(저장 여부·정보·도움말 등)이 떠 있으면 뒤 문서를 바꾸는 메뉴 명령을 막습니다.
      // 창 안의 입력란(피드백 내용 등)에서는 오려 두기·붙이기·되돌리기를 그 입력란에 씁니다.
      const field = window.document.activeElement;
      const editingField = (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) && Boolean(field.closest(MENU_BLOCKING_MODAL));
      if (!id.startsWith('file.') && !id.startsWith('help.') && window.document.querySelector(MENU_BLOCKING_MODAL) && !(editingField && FIELD_EDIT_COMMANDS.includes(id))) return;
      // 앱 메뉴는 키보드 처리기를 거치지 않습니다. 열기와 종료 시 저장 경로는 유지합니다.
      if (!id.startsWith('file.') && window.document.querySelector('.update-dialog[open],.welcome-dialog[open]')) return;
      return commandRef.current(id);
    });
    return () => { window.removeEventListener('keydown', onKey, true); unsubscribe?.(); };
  }, []);

  const command = (id: string, value?: string) => { void runCommand(id, value); };
  const menuCommand = (id: string) => {
    const item = commandDefinitions.find(entry => entry.id === id);
    return <button key={id} role="menuitem" onClick={() => command(id)}><span>{item?.label ?? id}</span><kbd>{item?.shortcut}</kbd></button>;
  };

  return <div className={`app-shell mac-reference ${window.hancraft ? 'is-native' : 'is-browser'} ${paragraphMarks ? 'show-paragraph-marks' : ''}`}>
    <style media="print">{[{ id: '', pageSettings }, ...((editor?.state.doc.attrs.hwpxSections ?? [{ id: 's0', pageSettings }]) as { id: string; pageSettings: PageSettings }[]).map(section => ({ ...section, pageSettings: section.id === 's0' ? pageSettings : section.pageSettings ?? pageSettings }))].map(section => {
      const p = section.pageSettings;
      return `@page${section.id ? ` hancraft-${section.id}` : ''} { size: ${p.width}mm ${p.height}mm; margin: ${p.marginTop + p.header}mm ${p.marginRight}mm ${p.marginBottom + p.footer}mm ${p.marginLeft + p.gutter}mm; }`;
    }).join('\n')}</style>
    <input ref={fileInput} type="file" accept=".hwpx,.hwp,.docx,.pdf" hidden aria-label="문서 파일 선택" onChange={async event => {
      const file = event.target.files?.[0];
      if (!file) return;
      event.target.value = '';
      const read = readRevision.current = ++requestOrder.current;
      if (!/\.(hwpx|hwp|docx|pdf)$/i.test(file.name)) {
        notify('HWP, HWPX, DOCX 또는 PDF 파일을 선택해 주세요.', true);
        return;
      }
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (read === readRevision.current) await openBytes(bytes, file.name);
      } catch (error) {
        if (read === readRevision.current) notify(error instanceof Error ? error.message : '파일을 열지 못했습니다.', true);
      }
    }} />
    <header className={`titlebar ${window.hancraft ? 'is-desktop' : ''}`}>
      <div className="window-title"><FileText size={13}/><span>{document.name}</span>{dirty && <span className="dirty-dot" title="저장하지 않은 변경사항"/>}<ChevronDown size={13}/></div>
      <button className="brand" onClick={() => command('help.about')} title={`${product.editor} 정보`}><img src="./assets/jaecom-icon.png" alt="ㅈ"/><span>{product.name}</span></button>
    </header>
    <nav className="menubar" aria-label="주 메뉴">{menus.map(menu => <button key={menu} className={activeMenu === menu ? 'selected' : ''} onClick={() => {
      if (menu === '파일') { setPageMenu(false); setFileMenu(previous => !previous); }
      else { setFileMenu(false); setActiveMenu(menu); if (menu === '도움말') setHelp(true); setPageMenu(previous => menu === '쪽' && !previous); if (menu === '도구') command('document.statistics'); }
    }}>{menu}</button>)}
      {pageMenu && <div className="file-dropdown" role="menu" aria-label="쪽 메뉴">{['page.setup', 'page.number', 'insert.pageBreak'].map(menuCommand)}</div>}
      {fileMenu && <div className="file-dropdown" role="menu">{['file.new', 'file.open', 'file.save', 'file.saveAs', 'file.print', 'file.exportPdf'].map(menuCommand)}<div className="menu-divider"/>{menuCommand('document.statistics')}</div>}
    </nav>
    <section className="main-toolbar" aria-label="기본 도구 상자">
      <div className="large-tools clipboard-tools">{([['lg_cut', 'edit.cut', '오려 두기'], ['lg_copy', 'edit.copy', '복사하기'], ['lg_paste', 'edit.paste', '붙이기']] as const).map(([icon, id, label]) => <ToolButton key={id} label={label} className="tall-tool" disabled={id !== 'edit.paste' && (rhwpMode ? !(id === 'edit.copy' ? studioContext.canCopy : studioContext.canCut) : editor?.state.selection.empty)} onClick={() => command(id)}><span className="large-icon"><NativeIcon name={icon}/>{id === 'edit.paste' && <ChevronDown size={16}/>}</span><span>{label}</span></ToolButton>)}<ToolButton label="모양 복사 — 이번 버전에서 지원하지 않습니다" className="tall-tool" disabled onClick={() => {}}><span className="large-icon"><NativeIcon name="lg_copyproperty"/></span><span>모양 복사</span></ToolButton></div>
      <div className="large-tools insert-tools"><ToolButton label="표 만들기" className="tall-tool" onClick={() => command('insert.table')}><span className="large-icon"><NativeIcon name="lg_inserttabledlg"/><ChevronDown size={16}/></span><span>표</span></ToolButton>{([['lg_insertchartlist', '차트'], ['lg_insertshapelist', '도형'], ['lg_insertpicturedlg', '그림']] as const).map(([icon, label]) => <ToolButton key={label} label={`${label} — 이번 버전에서 지원하지 않습니다`} className="tall-tool" disabled onClick={() => {}}><span className="large-icon"><NativeIcon name={icon}/><ChevronDown size={16}/></span><span>{label}</span></ToolButton>)}</div>
      <div className="large-tools field-tools"><ToolButton label="누름틀 — 이번 버전에서 지원하지 않습니다" className="tall-tool" disabled onClick={() => {}}><span className="large-icon"><NativeIcon name="lg_insertfieldctrl"/></span><span>누름틀</span></ToolButton></div>
      <div className="large-tools object-tools">{([['lg_containsselection', '개체 선택'], ['lg_lockshapeobject', '개체 보호'], ['lg_columnlist', '단']] as const).map(([icon, label]) => <ToolButton key={label} label={`${label} — 이번 버전에서 지원하지 않습니다`} className="tall-tool" disabled onClick={() => {}}><span className="large-icon"><NativeIcon name={icon}/>{label !== '개체 선택' && <ChevronDown size={16}/>}</span><span>{label}</span></ToolButton>)}</div>
      <div className="toolbar-right"><div className="toolbar-search-group"><button className="toolbar-search" aria-label="찾기" onClick={() => command('edit.find')}><Search size={15}/><ChevronDown size={8}/><span>찾기</span></button><div><button aria-label="이전 찾기" disabled={!rhwpMode && !matches.length} onClick={() => command('edit.findPrevious')}><ChevronRight size={15} style={{ transform: 'rotate(180deg)' }}/></button><button aria-label="다음 찾기" disabled={!rhwpMode && !matches.length} onClick={() => command('edit.findNext')}><ChevronRight size={15}/></button></div></div><div><button onClick={() => command('view.properties')}><NativeIcon name="sm_workspaces"/>작업 창</button><button onClick={() => command('help.shortcuts')}><NativeIcon name="sm_help"/>도움말</button></div></div>
    </section>
    <section className="format-toolbar" aria-label="서식 도구 상자">
      <div className="quick-actions"><ToolButton label="새 문서" onClick={() => command('file.new')}><NativeIcon name="sm_new"/></ToolButton><ToolButton label="불러오기" onClick={() => command('file.open')}><NativeIcon name="sm_opendlg"/></ToolButton><div ref={saveControls} className="save-controls" onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setSaveMenu(false);
      }} onKeyDown={event => {
        if (event.key === 'Tab' && saveMenu) {
          setSaveMenu(false); saveTrigger.current?.focus(); return;
        }
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
        if (!saveMenu && event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        event.preventDefault();
        if (!saveMenu) { saveMenuFocusLast.current = event.key === 'ArrowUp'; setSaveMenu(true); return; }
        const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role=menuitem]'));
        const index = items.indexOf(window.document.activeElement as HTMLButtonElement);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
          : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
        items[next]?.focus();
      }}><ToolButton label="저장" onClick={() => command('file.save')} disabled={busy}><NativeIcon name="sm_save"/></ToolButton><button ref={saveTrigger} className="save-dropdown" aria-label="저장 메뉴" aria-haspopup="menu" aria-expanded={saveMenu} onMouseDown={event => event.preventDefault()} onClick={() => { saveMenuFocusLast.current = false; setSaveMenu(previous => !previous); }}><ChevronDown size={16}/></button>{saveMenu && <div className="file-dropdown save-options" role="menu" aria-label="저장 메뉴" style={{ top: saveTrigger.current?.getBoundingClientRect().bottom, left: Math.max(4, Math.min(saveTrigger.current?.getBoundingClientRect().left ?? 0, window.innerWidth - 264)) }}>{[['file.saveAs', '다른 이름으로 저장하기...'], ['file.exportPdf', 'PDF로 저장하기...']].map(([id, label]) => <button key={id} type="button" role="menuitem" tabIndex={-1} onMouseDown={event => event.preventDefault()} onClick={() => { saveTrigger.current?.focus(); command(id); }}>{label}</button>)}</div>}</div><span className="control-divider"/><ToolButton label="인쇄" onClick={() => command('file.print')}><NativeIcon name="sm_printdlg"/></ToolButton><span className="control-divider"/><ToolButton label="되돌리기" onClick={() => command('edit.undo')} disabled={rhwpMode ? !studioContext.canUndo : !editor?.can().undo()}><NativeIcon name="sm_undo"/></ToolButton><ToolButton label="다시 실행" onClick={() => command('edit.redo')} disabled={rhwpMode ? !studioContext.canRedo : !editor?.can().redo()}><NativeIcon name="sm_redo"/></ToolButton></div>
      <span className="control-divider"/>
      {rhwpMode ? <div className="style-combo"><button type="button" className="style-select" aria-label="스타일" aria-haspopup="dialog" onMouseDown={event => event.preventDefault()} onClick={() => command('format.applyStyle')}><span>스타일</span><ChevronDown size={16}/></button></div> : <StyleCombo value={selectedStyle} styles={document.styles} supported={supportedStyles} onChange={id => command('format.applyStyle', id)}/>}
      <select aria-label="글꼴 범위" className="font-scope" disabled title="글꼴 범위 선택은 이번 버전에서 지원하지 않습니다"><option>대표</option></select>
      <select ref={fontSelect} aria-label="글꼴" aria-busy={fontsLoading} title={fontsLoading ? '설치된 글꼴을 불러오는 중입니다.' : `${availableFonts.length}개 글꼴`} value={fontFamily} onChange={event => command('format.fontFamily', event.target.value)}>{!availableFonts.includes(fontFamily) && <option value={fontFamily}>{fontFamily}</option>}{availableFonts.map(font => <option key={font} value={font}>{font}</option>)}</select>
      <NumberCombo label="글자 크기" value={Number(fontSize)} unit="pt" min={MIN_FONT_SIZE} max={MAX_FONT_SIZE} step={1} validate={value => parseFontSize(value) !== null} choices={[8,9,10,11,12,14,16,18,20,24,28,32,36,48,72]} onChange={value => command('format.fontSize', String(value))}/>
      <span className="control-divider"/>
      <ToolButton label="굵게" active={rhwpMode ? studioFormat.bold : editor?.isActive('bold')} onClick={() => command('format.bold')}><NativeIcon name="sm_bold"/></ToolButton>
      <ToolButton label="기울임" active={rhwpMode ? studioFormat.italic : editor?.isActive('italic')} onClick={() => command('format.italic')}><NativeIcon name="sm_italic"/></ToolButton>
      <div className="split-tool"><ToolButton label="밑줄" active={rhwpMode ? studioFormat.underline : editor?.isActive('underline')} onClick={() => command('format.underline')}><NativeIcon name="sm_underline"/></ToolButton><button className="split-arrow" disabled aria-label="밑줄 설정 — 이번 버전에서 지원하지 않습니다" title="밑줄 종류 선택은 이번 버전에서 지원하지 않습니다"><ChevronDown size={16}/></button></div>
      <div className="split-tool"><ToolButton label="취소선" active={rhwpMode ? studioFormat.strikethrough : editor?.isActive('strike')} onClick={() => command('format.strike')}><NativeIcon name="sm_strikeout"/></ToolButton><button className="split-arrow" disabled aria-label="취소선 설정 — 이번 버전에서 지원하지 않습니다" title="취소선 종류 선택은 이번 버전에서 지원하지 않습니다"><ChevronDown size={16}/></button></div>
      <div className="split-tool"><ToolButton label="글자색" onClick={() => command('format.color', lastTextColor)}><span className="color-icon"><NativeIcon name="sm_textfillcolor"/><i className="current-color" style={{ backgroundColor: lastTextColor }}/></span></ToolButton><button className="split-arrow" aria-label="글자색 선택" onMouseDown={event => event.preventDefault()} onClick={() => command('format.color')}><ChevronDown size={16}/></button></div>
      <div className="split-tool"><ToolButton label="형광펜" active={palette === 'highlight'} onClick={() => command('format.highlight')}><span className="color-icon"><NativeIcon name="sm_textmarkercolor"/><i className="current-color" style={{ backgroundColor: rhwpMode ? studioFormat.shadeColor ?? '#ffff00' : editor?.getAttributes('highlight').color ?? '#ffff00' }}/></span></ToolButton><button className="split-arrow" aria-label="형광펜 색 선택" onMouseDown={event => event.preventDefault()} onClick={() => command('format.highlight')}><ChevronDown size={16}/></button></div>
      <ToolButton label="글씨 크게" className="font-step" onClick={() => command('format.fontSizeIncrease')}><Type size={18}/><Plus size={8}/></ToolButton><ToolButton label="글씨 작게" className="font-step" onClick={() => command('format.fontSizeDecrease')}><Type size={15}/><Minus size={8}/></ToolButton>
      <span className="control-divider"/>
      {([['sm_paraboth', 'Justify', '양쪽 정렬'], ['sm_paraleft', 'Left', '왼쪽 정렬'], ['sm_paracenter', 'Center', '가운데 정렬'], ['sm_pararight', 'Right', '오른쪽 정렬']] as const).map(([icon, alignment, label]) => <ToolButton key={alignment} label={label} active={rhwpMode ? studioFormat.alignment === alignment.toLowerCase() : editor?.isActive({ textAlign: alignment.toLowerCase() })} onClick={() => command(`format.align${alignment}`)}><NativeIcon name={icon}/></ToolButton>)}
      <ToolButton label="배분 정렬 — 이번 버전에서 지원하지 않습니다" disabled onClick={() => {}}><NativeIcon name="sm_paradistribution"/></ToolButton><ToolButton label="나눔 정렬 — 이번 버전에서 지원하지 않습니다" disabled onClick={() => {}}><NativeIcon name="sm_paraboth"/></ToolButton><span className="control-divider"/><NumberCombo label="줄 간격" value={Number(paragraphSpacing)} unit={paragraphSpacingType === 'PERCENT' ? '%' : 'pt'} precision={paragraphSpacingType === 'PERCENT' ? 0 : 2} min={0} max={paragraphSpacingType === 'PERCENT' ? 500 : MAX_LINE_SPACING_PT} step={paragraphSpacingType === 'PERCENT' ? 10 : 0.01} choices={paragraphSpacingType === 'PERCENT' ? [0, 100, 130, 150, 160, 180, 200, 250, 300, 500] : [0, 5, 10, 12, 15, 20, 30]} validate={value => validLineSpacing(paragraphSpacingType, value)} onChange={value => command('format.lineSpacing', String(value))}/><div className="workspace-spacer"/><button className="format-overflow" aria-label="서식 대화상자" onClick={() => command('format.font')}><ChevronsDown size={18}/></button>
    </section>
    {window.hancraft && fileMenu && <div className="file-dropdown native-save-menu" role="menu">{['file.save', 'file.saveAs', 'file.exportPdf'].map(menuCommand)}</div>}
    {palette && <div className="color-palette" role="menu" aria-label={palette === 'color' ? '글자색 선택' : '형광펜 색 선택'}><div className="palette-title">{palette === 'color' ? '글자색' : '형광펜'}</div><div className="color-grid">{['#000000','#444444','#888888','#cccccc','#ffffff','#c00000','#ff0000','#ff9900','#ffff00','#92d050','#00b050','#00b0f0','#0070c0','#002060','#7030a0','#ff00ff'].map(color => <button key={color} role="menuitem" aria-label={color} title={color} style={{ background: color }} onMouseDown={event => event.preventDefault()} onClick={() => command(palette === 'color' ? 'format.color' : 'format.highlight', color)}/>)}</div><button className="palette-clear" onMouseDown={event => event.preventDefault()} onClick={() => command(palette === 'color' ? 'format.color' : 'format.highlight', palette === 'color' ? '#000000' : '')}>{palette === 'color' ? '자동 (검정)' : '색 없음'}</button></div>}
    {(rhwpMode ? studioContext.inTable : editor?.isActive('table')) && <div className="table-toolbar" aria-label="표 편집"><span>표</span>{[[Rows3, 'table.addRow', '아래에 행 추가'], [Columns3, 'table.addColumn', '오른쪽에 열 추가'], [Trash2, 'table.deleteRow', '행 지우기'], [Trash2, 'table.deleteColumn', '열 지우기'], [Trash2, 'table.delete', '표 지우기']].map(([Icon, id, label]) => { const I = Icon as typeof Copy; return <ToolButton key={String(id)} label={String(label)} onClick={() => command(String(id))}><I size={15}/><span>{String(label)}</span></ToolButton>; })}</div>}

    {showFind && <div className="find-bar" role="search"><Search size={16}/><input autoFocus placeholder="문서에서 찾기" value={query} onChange={event => { setQuery(event.target.value); setMatchIndex(0); }}/><span data-testid="find-count">{query ? `${matches.length ? (matchIndex % matches.length) + 1 : 0} / ${matches.length}` : '검색어를 입력하세요'}</span><button disabled={!matches.length} onClick={() => command('edit.findNext')}>다음 찾기<ChevronRight size={14}/></button><button onClick={() => command('edit.replace')}>찾아 바꾸기</button><button aria-label="찾기 닫기" onClick={() => setShowFind(false)}><X size={16}/></button></div>}

    {showProtection && <div className="hwp-import-notice" role="status">암호 보호를 유지하려고 자동 복구본을 만들지 않습니다. 저장하면 암호 없는 HWPX 사본이 만들어집니다.</div>}
    {(importing || document.importedFrom) && <div className="hwp-import-notice" role="status">{importing ? '문서를 가져오는 중… 원본은 변경하지 않습니다.' : document.warnings.join(' ')}</div>}
    <div className="editor-workspace">
      {showOutline && <aside className="outline-panel" aria-label="문서 탐색"><div className="panel-heading"><span>문서 탐색</span><button aria-label="문서 개요 닫기" onClick={() => setShowOutline(false)}><PanelLeftClose size={15}/></button></div><div className="outline-tabs"><button className={!showSamples ? 'active' : ''} onClick={() => setShowSamples(false)}>문서 개요</button><button className={showSamples ? 'active' : ''} onClick={() => setShowSamples(true)}>샘플 문서</button></div>{showSamples ? <div className="sample-list">{samples.map(([name, label, detail]) => <button key={name} onClick={async () => {
        const read = readRevision.current = ++requestOrder.current;
        try {
          const response = await fetch(new URL(`samples/${name}`, window.document.baseURI));
          if (!response.ok) throw new Error('샘플 파일을 찾지 못했습니다.');
          const bytes = new Uint8Array(await response.arrayBuffer());
          if (read === readRevision.current) await openBytes(bytes, name);
        }
        catch (error) { if (read === readRevision.current) notify(error instanceof Error ? error.message : '샘플을 열지 못했습니다.', true); }
      }}><span className="sample-icon"><FileText size={20}/></span><strong>{label}</strong><small>{detail}</small><ChevronRight size={13}/></button>)}</div> : <><div className="page-thumbnail" onClick={() => editor?.commands.focus('start')} role="button" tabIndex={0} aria-label="문서 처음으로" onKeyDown={event => { if (event.key === 'Enter') editor?.commands.focus('start'); }}><span className="thumbnail-corner"/><div className="thumbnail-brand">{product.editor}</div><b>{outline[0]?.label.slice(0, 17) ?? '새 문서'}</b>{Array.from({ length: 8 }, (_, i) => <i key={i} style={{ width: `${i % 3 === 2 ? 65 : 100}%` }}/>)}</div><div className="thumbnail-label"><span className="page-number">1</span><span>문서 시작</span></div><div className="outline-items">{outline.slice(0, 9).map((entry, index) => <button key={`${index}-${entry.position}`} onClick={() => editor?.chain().focus().setTextSelection(entry.position).scrollIntoView().run()}><span>{String(index + 1).padStart(2, '0')}</span><span>{entry.label.slice(0, 27)}</span></button>)}</div></>}<div className="outline-bottom"><ShieldCheck size={17}/><span>내 파일은 내 기기에<small>문서를 서버로 보내지 않습니다.</small></span></div></aside>}

      {rhwpMode && <main className="rhwp-area" aria-label="문서 작업 공간" ref={studioHost}>{studioError && <p className="rhwp-error" role="alert">문서 화면을 불러오지 못했습니다: {studioError}</p>}</main>}
      <div className={rhwpMode ? 'legacy-canvas-offscreen' : 'legacy-canvas'}>
      <div className="ruler-corner" aria-hidden="true">∟</div>
      <VerticalRuler pages={rulerPages} zoom={zoom} scrollTop={canvasScrollTop} gap={PAGE_GAP}/>
      <main className="canvas-scroll" aria-label="문서 작업 공간" onScroll={event => setCanvasScrollTop(event.currentTarget.scrollTop)}><div className="paper-stage" style={{ width: `${stageWidth * zoom / 100}px` }}>
        <div className="section-ruler-position" style={{ marginLeft: `${(stageWidth - rulerSettings.width * 96 / 25.4) / 2 * zoom / 100}px` }}><HorizontalRuler page={rulerSettings} zoom={zoom} paragraph={editor?.getAttributes('paragraph') ?? {}}/></div><div className="paper" data-orientation={pageSettings.width > pageSettings.height ? 'landscape' : 'portrait'} style={{ zoom: zoom / 100, width: `${stageWidth}px`, minHeight: `${totalPaperHeight}px`, padding: `${pageSettings.marginTop + pageSettings.header}mm ${pageSettings.marginRight}mm ${pageSettings.marginBottom + pageSettings.footer}mm ${pageSettings.marginLeft + pageSettings.gutter}mm`, '--page-top': `${pageSettings.marginTop + pageSettings.header}mm`, '--page-bottom': `${pageSettings.marginBottom + pageSettings.footer}mm`, '--page-left': `${pageSettings.marginLeft + pageSettings.gutter}mm`, '--page-right': `${pageSettings.marginRight}mm`, '--page-height': `${pageSettings.height}mm`, '--document-font': displayFont(defaultStyle.fontFamily).family, '--document-weight': displayFont(defaultStyle.fontFamily).bold ? 700 : 400, '--document-size': `${defaultStyle.fontSize ?? 10}pt`, '--document-color': defaultStyle.color ?? '#000000' } as CSSProperties}>{rulerPages.map((page, index) => <div key={index} className="page-surface" aria-hidden="true" data-page-section={layout?.pages[index]?.section ?? 's0'} style={{ top: rulerPages.slice(0, index).reduce((sum, previous) => sum + previous.height * 96 / 25.4 + PAGE_GAP, 0), left: (stageWidth - page.width * 96 / 25.4) / 2, width: page.width * 96 / 25.4, height: page.height * 96 / 25.4, '--surface-top': `${page.marginTop + page.header}mm`, '--surface-left': `${page.marginLeft + page.gutter}mm`, '--surface-right': `${page.marginRight}mm` } as CSSProperties}/>)}<EditorContent editor={editor}/></div></div></main>
      </div>

      {showProperties && <aside className="properties-panel" aria-label="문서 정보"><div className="panel-heading"><span><Settings2 size={15}/>문서 정보</span><button aria-label="문서 정보 닫기" onClick={() => setShowProperties(false)}><X size={14}/></button></div><div className="properties-body"><div className="document-type-icon"><FileText size={27}/><span>HWPX</span></div><h3>{document.name.replace(/\.hwpx$/i, '')}</h3><p className="document-type-caption">개방형 문서 · 한국어</p><section><h4>현재 문서</h4><dl><div><dt>글자 수</dt><dd>{statistics.characters.toLocaleString()}<span> 자</span></dd></div><div><dt>공백 제외</dt><dd>{statistics.charactersNoSpaces.toLocaleString()}<span> 자</span></dd></div>{rhwpMode ? <div><dt>쪽</dt><dd>{studioStatus.pages}<span> 쪽</span></dd></div> : <><div><dt>문단</dt><dd>{statistics.paragraphs}<span> 개</span></dd></div><div><dt>표</dt><dd>{statistics.tables}<span> 개</span></dd></div></>}</dl></section><section><h4>편집 용지<button aria-label="용지 정보 보기" onClick={() => command('page.settings')}><Info size={13}/></button></h4>{rhwpMode ? <button onClick={() => command('page.settings')}>현재 문서의 용지 설정 열기</button> : <><div className="paper-info"><div className="small-paper">{Math.abs(Math.min(pageSettings.width, pageSettings.height) - 210) < 0.1 && Math.abs(Math.max(pageSettings.width, pageSettings.height) - 297) < 0.1 ? 'A4' : '용지'}</div><div><strong>{pageSettings.width > pageSettings.height ? '가로' : '세로'} 용지</strong><span>{pageSettings.width} × {pageSettings.height} mm</span></div></div><p className="subtle-note">화면의 글줄과 표 행을 기준으로<br/>쪽을 나누어 표시합니다.</p></>}</section><section><h4>파일 상태</h4><div className={`save-state ${dirty ? 'unsaved' : ''}`}>{dirty ? <span className="state-dot"/> : <Check size={14}/>}<span>{dirty ? '저장하지 않은 변경사항' : '변경사항 없음'}</span></div><p className="subtle-note">{dirty ? 'Ctrl+S 또는 ⌘S로 저장하세요.' : '원본의 미편집 데이터를 보존합니다.'}</p></section>{document.warnings.length > 0 && <div className="preservation-note"><ShieldCheck size={17}/><strong>원본 데이터 보호</strong>{document.warnings.map((warning, i) => <p key={i}>{warning}</p>)}</div>}<div className="shortcut-card"><span className="eyebrow">작은 도움말</span><strong>익숙한 단축키 그대로</strong><p>문서 열기 <kbd>Alt O</kbd><br/>되돌리기 <kbd>Ctrl Z</kbd><br/>문서 저장 <kbd>Ctrl S</kbd></p><button onClick={() => command('help.shortcuts')}>단축키 모두 보기<ArrowUpRight size={12}/></button></div></div></aside>}
    </div>

    <footer className="statusbar" aria-label="상태 표시줄"><span data-testid="page-status" title="실제 화면의 줄과 표 행으로 계산한 쪽">{rhwpMode ? `${studioStatus.page}/${studioStatus.pages}쪽` : paginationError ? '쪽 계산 오류' : `${status.page}/${status.pages}쪽`}</span><span>1단</span><span data-testid="line-status">{status.line}줄</span><span data-testid="column-status">{status.column}칸</span><button data-testid="character-count" onClick={() => command('document.statistics')}>{(rhwpMode ? studioStatus.characters : statistics.characters).toLocaleString()}글자</button><span className="status-mode">문자 입력</span><span>{status.section}/{status.sections}구역</span><span className="status-mode">삽입</span><div className="status-save" data-testid="save-status" title={dirty ? '변경사항 있음' : '변경사항 없음'}>{dirty && <span className="state-dot"/>}<span className="sr-only">{busy ? '저장 중…' : dirty ? '변경사항 있음' : '변경사항 없음'}</span></div><div className="workspace-spacer"/><div className="status-view-controls"><ToolButton label="쪽 윤곽" active onClick={() => command('view.zoomReset')}><NativeIcon name="sm_viewoptionpaper"/></ToolButton><ToolButton label="폭 맞춤" onClick={() => command('view.fitWidth')}><NativeIcon name="sm_zoomwidth"/></ToolButton><ToolButton label="쪽 맞춤" onClick={() => command('view.fitPage')}><NativeIcon name="sm_zoomfit"/></ToolButton><ToolButton label="축소" onClick={() => command('view.zoomOut')} disabled={zoom <= MIN_ZOOM}><NativeIcon name="sm_viewexpand"/></ToolButton><input type="range" min={MIN_ZOOM} max={MAX_ZOOM} step="5" value={zoom} aria-label="확대 비율" onChange={event => command('view.setZoom', event.target.value)}/><ToolButton label="확대" onClick={() => command('view.zoomIn')} disabled={zoom >= MAX_ZOOM}><NativeIcon name="sm_viewreduce"/></ToolButton><button className="zoom-value" data-testid="zoom-value" onClick={() => command('view.zoomReset')}><NativeIcon name="sm_statusbarzoomdlg"/>{zoom}%</button></div></footer>

    {toast && <div className={`toast ${toast.error ? 'error' : ''}`} role={toast.error ? 'alert' : 'status'}>{toast.error ? <Info size={17}/> : <Check size={17}/>}<span>{toast.message}</span><button aria-label="알림 닫기" onClick={() => setToast(null)}><X size={14}/></button></div>}
    {editorDialog && editor && <EditorDialogs key={editorDialog} kind={editorDialog} editor={editor} fonts={availableFonts} onClose={() => { setEditorDialog(null); editor.commands.focus(); }}/>}
    {about && <AboutDialog onClose={() => setAbout(false)}/>}
    {feedback && <FeedbackDialog draft={feedbackDraft} onDraft={setFeedbackDraft} onClose={() => setFeedback(false)}/>}
    {bridge && drafts && drafts.length > 0 &&
      <RecoveryDialog suspended={!licensed || Boolean(pending)} items={drafts} bridge={bridge} close={() => setDrafts([])} restore={async (item, bytes) => {
        // Older stores cut the extension at 180 UTF-16 units. Only treat
        // a partial extension as generated at that exact boundary.
        const title = item.name.normalize('NFC');
        const stem = title.replace(/\.hwpx?$/i, '');
        const suffix = item.name.length === 180 && stem === title ? / \(복구본\)(?:\.(?:hw?)?)?$/i : / \(복구본\)$/;
        const name = stem.replace(suffix, '') + ' (복구본).hwpx';
        return (await openBytes(bytes, name, undefined, item.id)) ?? null;
      }}/>}
    {pending && <div className="modal-backdrop"><section ref={savePrompt} tabIndex={-1} role="dialog" aria-modal="true" aria-label="저장하지 않은 변경사항" className="modal save-prompt" onKeyDown={event => {
      if (event.key !== 'Tab') return;
      const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled');
      const first = buttons[0], last = buttons[buttons.length - 1];
      if (!first) event.preventDefault();
      else if (event.shiftKey && (event.target === first || event.target === event.currentTarget)) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && event.target === last) { event.preventDefault(); first.focus(); }
    }}><div className="modal-icon"><Save size={23}/></div><h2>변경한 내용을 저장할까요?</h2><p>저장하지 않고 계속하면 지금 문서에서<br/>바꾼 내용이 사라집니다.</p>{!window.hancraft && <p>브라우저에서는 다운로드 완료를 확인할 수 없습니다. 파일을 확인한 뒤 ‘저장하지 않고 계속’을 선택해 주세요.</p>}<div className="modal-actions"><button disabled={busy} onClick={() => { pendingRevision.current++; setPending(null); cancelPending.current?.(); const behind = window.document.querySelector<HTMLElement>('.about-dialog button,.editor-dialog button'); if (behind) behind.focus(); else if (rhwpMode) studioHost.current?.querySelector('iframe')?.focus(); else editor?.view.focus(); }}>계속 편집</button><button disabled={busy} onClick={() => { pendingRevision.current++; const action = pending; setPending(null); action(); }}>저장하지 않고 계속</button><button className="primary" disabled={busy} onClick={async () => { const revision = pendingRevision.current; if (await save() && revision === pendingRevision.current) { pendingRevision.current++; const action = pending; setPending(null); action(); } }}>저장 후 계속</button></div></section></div>}
    {help && <div className="modal-backdrop" onMouseDown={() => setHelp(false)}><section className="modal help-modal" role="dialog" aria-modal="true" aria-label={`${product.editor} 안내`} tabIndex={-1} onKeyDown={event => { if (event.key === 'Tab') { event.preventDefault(); helpClose.current?.focus(); } }} onMouseDown={event => event.stopPropagation()}><button className="modal-close" aria-label="안내 닫기" ref={helpClose} onClick={() => setHelp(false)}><X size={18}/></button><span className="eyebrow">HWPX DOCUMENT EDITOR</span><h2>{product.name}</h2><p>한글 문서를 자유롭게 작성하고 나누는 독립 오픈소스 편집기입니다. HWPX를 편집하고 HWP 5 문서를 HWPX로 가져올 수 있습니다. HWP 원본은 보존하며 복잡한 조판·일부 객체와 서식은 원본과 다를 수 있습니다.</p><div className="help-shortcuts">{commandDefinitions.filter(item => item.shortcut && !item.id.startsWith('table.')).slice(0, 18).map(item => <div key={item.id}><span>{item.label}</span><kbd>{item.shortcut}</kbd></div>)}</div><p className="help-footnote">Mac에서는 ⌘N/O/S/Z/B/I/U/F 등의 별칭도 지원합니다.<br/>미지원 객체는 표식으로 표시하고 원본 데이터는 보존합니다.<br/>HANCRAFT 독립 구현 · 소스 MIT License · 파일은 기기 안에서 처리됩니다.<br/>본 제품은 한컴의 HWP 문서 파일(.hwp) 공개 문서를 참고하여 개발하였습니다.</p></section></div>}
  </div>;
}
