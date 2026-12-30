// Document area backed by rhwp-studio (MIT, https://github.com/edwardkim/rhwp), embedded through the
// @rhwp/editor SDK. The SDK only accepts HTTP(S) origins, so Electron serves the app and the studio
// from two private https hosts (see electron/main.cjs servePrivateHttps).
import { createDocument } from '../core/hwpx';

export interface Studio {
  _request?(method: string, params: Record<string, unknown>): Promise<unknown>;
  loadFile(data: Uint8Array, fileName?: string, options?: { skipUnsavedGuard?: boolean; suppressDialogs?: boolean }): Promise<{ pageCount: number }>;
  exportHwp(): Promise<Uint8Array>;
  exportHwpx(): Promise<Uint8Array>;
  notifySaved(fileName?: string): Promise<unknown>;
  getDocumentState(): Promise<{ pageCount: number; changeSeq: number; documentEpoch: number; dirty: boolean; documentSha256: string }>;
  getSelectionContext(): Promise<{ page: number; documentEpoch?: number }>;
  hwpctrl: { call(method: string, args?: unknown[]): Promise<unknown> };
  commands: {
    execute(id: string, params?: Record<string, unknown>, options?: { allowDialog?: boolean }): Promise<{ ok: boolean; reason?: string; message?: string }>;
    context(): Promise<Record<string, unknown>>;
  };
  destroy(): void;
}

export const rhwpMode = typeof window !== 'undefined' && window.location.host === 'jaegeul.local';

export async function studioPageStatus(studio: Studio): Promise<{ page: number; pages: number }> {
  if (studio._request) {
    return await studio._request('getPageStatus', {}) as { page: number; pages: number };
  }
  const [pages, selection] = await Promise.all([studio.hwpctrl.call('PageCount'), studio.getSelectionContext()]);
  return { page: selection.page, pages: Number(pages) };
}

export function studioTextStatistics(value: unknown) {
  // Count Unicode code points without allocating a second string and two full character arrays.
  let characters = 0, charactersNoSpaces = 0;
  for (const character of String(value ?? '')) {
    if (character === '\r' || character === '\n') continue;
    characters++;
    if (!/\s/.test(character)) charactersNoSpaces++;
  }
  return { characters, charactersNoSpaces };
}

/**
 * Marks the studio document saved only if it still exports exactly `writtenHwpx` (patched studio compares
 * and marks clean in one step). Uses the SDK's request channel because its public notifySaved() only
 * forwards a file name.
 */
export async function notifySavedIfUnchanged(studio: Studio, fileName: string, writtenHwpx: Uint8Array, documentEpoch: number): Promise<boolean> {
  const request = (studio as unknown as { _request(method: string, params: object): Promise<{ clean?: boolean }> })._request;
  // The studio also refuses when another document (same bytes or not) has been loaded since: documentEpoch.
  const result = await request.call(studio, 'notifySaved', { fileName, expectedHwpx: writtenHwpx.slice(), expectedDocumentEpoch: documentEpoch });
  return result.clean === true;
}

export async function createDocumentStudio(container: HTMLElement): Promise<Studio> {
  const sdk = await import(/* @vite-ignore */ new URL('rhwp-sdk/index.js', window.location.href).href);
  const studio: Studio = await sdk.createStudio(container, { // chrome=embed: the studio registers no open/save/new commands or shortcuts (재글 owns the file), so
  // Ctrl+S/Ctrl+O inside the studio cannot replace or download the document behind 재글's back.
  studioUrl: 'https://studio.jaegeul.local/?chrome=embed&hostFonts=1', chrome: { menu: false, toolbar: false, statusbar: false }, plugins: ['hwpctrl'] });
  // Dark workspace and rulers like 재글's 한글-style window; pages stay white.
  await studio.commands.execute('view:theme-dark').catch(() => {});
  // Embed mode starts without a document. Finish the blank load before exposing the studio so a
  // queued Finder open cannot be replaced by a late startup load.
  try {
    const blank = createDocument();
    await studio.loadFile(blank.source, blank.name, { skipUnsavedGuard: true, suppressDialogs: true });
  } catch (error) {
    studio.destroy();
    throw error;
  }
  return studio;
}

/** 재글 command id → rhwp-studio command id. Commands not listed stay with 재글 (file, dialogs, panels). */
export const STUDIO_COMMANDS: Record<string, string> = {
  'edit.undo': 'edit:undo', 'edit.redo': 'edit:redo', 'edit.cut': 'edit:cut', 'edit.copy': 'edit:copy', 'edit.paste': 'edit:paste',
  'edit.selectAll': 'edit:select-all', 'edit.find': 'edit:find', 'edit.findNext': 'edit:find-again', 'edit.replace': 'edit:find-replace',
  'format.bold': 'format:bold', 'format.italic': 'format:italic', 'format.underline': 'format:underline', 'format.strike': 'format:strikethrough',
  'format.alignLeft': 'format:align-left', 'format.alignCenter': 'format:align-center', 'format.alignRight': 'format:align-right', 'format.alignJustify': 'format:align-justify',
  'format.fontSizeIncrease': 'format:font-size-increase', 'format.fontSizeDecrease': 'format:font-size-decrease',
  'format.font': 'format:char-shape', 'format.focus': 'format:char-shape', 'format.paragraph': 'format:para-shape', 'format.paragraphFocus': 'format:para-shape',
  'insert.table': 'table:create', 'insert.pageBreak': 'page:break',
  'table.addRow': 'table:insert-row-below', 'table.addColumn': 'table:insert-col-right', 'table.deleteRow': 'table:delete-row', 'table.deleteColumn': 'table:delete-col', 'table.delete': 'table:delete',
  'page.number': 'page:page-number', 'page.setup': 'page:setup', 'page.settings': 'page:setup',
  'view.zoomIn': 'view:zoom-in', 'view.zoomOut': 'view:zoom-out', 'view.zoomReset': 'view:zoom-100', 'view.fitWidth': 'view:zoom-fit-width', 'view.fitPage': 'view:zoom-fit-page',
  'view.paragraphMarks': 'view:para-mark',
  // Direct font/size/color/spacing changes use the parameterized commands in App.
  'format.applyStyle': 'format:style-dialog',
  'file.print': 'file:print', 'file.exportPdf': 'file:print-to-pdf',
};
