import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import App from '../src/App';

const state = vi.hoisted(() => ({ execute: vi.fn(async () => ({ ok: true })), spacing: 180, spacingType: 'Percent', text: '한글 😀\r\n문서' }));
vi.mock('../src/rhwp/studio', async importOriginal => ({
  ...await importOriginal<typeof import('../src/rhwp/studio')>(),
  rhwpMode: true,
  createDocumentStudio: async () => ({
    commands: { execute: state.execute, context: async () => ({ caretFormat: { fontSize: 1000, fontFamily: '함초롬바탕', lineSpacing: state.spacing, lineSpacingType: state.spacingType } }) },
    hwpctrl: { call: async (method: string) => method === 'PageCount' ? 2 : state.text }, getSelectionContext: async () => ({ page: 1 }), destroy() {},
  }),
}));
afterEach(() => { cleanup(); vi.clearAllMocks(); state.spacing = 180; state.spacingType = 'Percent'; });

async function setup() {
  render(createElement(App));
  await screen.findByRole('textbox', { name: '문서 편집 영역' });
  await act(async () => {});
}

it('applies toolbar font size and family directly to the visible studio document', async () => {
  await setup();
  const size = screen.getByRole('spinbutton', { name: '글자 크기' });
  fireEvent.change(size, { target: { value: '18' } });
  fireEvent.blur(size);
  await waitFor(() => expect(state.execute).toHaveBeenCalledWith('format:set-char', { fontSize: 1800 }));
  fireEvent.change(screen.getByRole('combobox', { name: '글꼴' }), { target: { value: '함초롬돋움' } });
  await waitFor(() => expect(state.execute).toHaveBeenCalledWith('format:set-char', { fontName: '함초롬돋움' }));
});

it('reads paragraph spacing from the studio and applies an entered percentage without a dialog', async () => {
  await setup();
  const spacing = screen.getByRole('spinbutton', { name: '줄 간격' });
  await waitFor(() => expect((spacing as HTMLInputElement).value).toBe('180'));
  fireEvent.change(spacing, { target: { value: '200' } });
  fireEvent.blur(spacing);
  await waitFor(() => expect(state.execute).toHaveBeenCalledWith('format:set-para', { lineSpacing: 200, lineSpacingType: 'Percent' }));
});

it('opens the host color palette and applies the chosen text color to the studio', async () => {
  await setup();
  fireEvent.click(screen.getByRole('button', { name: '글자색 선택' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: '#ff0000' }));
  await waitFor(() => expect(state.execute).toHaveBeenCalledWith('format:set-char', { textColor: '#ff0000' }));
  expect(screen.queryByRole('menu', { name: '글자색 선택' })).toBeNull();
});

it('keeps fixed line spacing in points in the toolbar and converts to HWP units when applying', async () => {
  // WASM's paragraph context reports fixed spacing in CSS px; applying uses raw HWP units.
  state.spacing = 16; state.spacingType = 'Fixed';
  await setup();
  const spacing = screen.getByRole('spinbutton', { name: '줄 간격' });
  await waitFor(() => expect((spacing as HTMLInputElement).value).toBe('12.00'));
  fireEvent.change(spacing, { target: { value: '14.5' } });
  fireEvent.blur(spacing);
  await waitFor(() => expect(state.execute).toHaveBeenCalledWith('format:set-para', { lineSpacing: 1450, lineSpacingType: 'Fixed' }));
});

it('finds in both directions through the studio even when the legacy document has no matches', async () => {
  await setup();
  const previous = screen.getByRole('button', { name: '이전 찾기' });
  const next = screen.getByRole('button', { name: '다음 찾기' });
  expect((previous as HTMLButtonElement).disabled).toBe(false);
  expect((next as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(previous);
  await waitFor(() => expect(state.execute).toHaveBeenCalledWith('edit:find-again', { direction: 'previous' }, { allowDialog: true }));
  fireEvent.click(next);
  await waitFor(() => expect(state.execute).toHaveBeenCalledWith('edit:find-again', { direction: 'next' }, { allowDialog: true }));
});

it('shows real studio text counts and opens the document style dialog instead of a stale style list', async () => {
  await setup();
  fireEvent.click(screen.getByTestId('character-count'));
  const panel = await screen.findByRole('complementary', { name: '문서 정보' });
  await waitFor(() => expect(within(panel).getByText('글자 수').nextElementSibling?.textContent).toBe('6 자'));
  expect(within(panel).getByText('공백 제외').nextElementSibling?.textContent).toBe('5 자');
  expect(within(panel).queryByText('문단')).toBeNull();
  expect(within(panel).queryByText('표', { exact: true })).toBeNull();
  expect(panel.closest('.legacy-canvas-offscreen')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '스타일' }));
  await waitFor(() => expect(state.execute).toHaveBeenCalledWith('format:style-dialog', undefined, { allowDialog: true }));
  expect(screen.queryByRole('listbox', { name: '문단 스타일' })).toBeNull();
});


it('steps the toolbar font size by one point while accepting tenths entered directly', async () => {
  await setup();
  fireEvent.click(screen.getByRole('button', { name: '글자 크기 늘리기' }));
  await waitFor(() => expect(state.execute).toHaveBeenCalledWith('format:set-char', { fontSize: 1100 }));
  fireEvent.click(screen.getByRole('button', { name: '글자 크기 줄이기' }));
  await waitFor(() => expect(state.execute).toHaveBeenCalledWith('format:set-char', { fontSize: 1000 }));
  const size = screen.getByRole('spinbutton', { name: '글자 크기' });
  fireEvent.change(size, { target: { value: '10.5' } });
  fireEvent.blur(size);
  await waitFor(() => expect(state.execute).toHaveBeenCalledWith('format:set-char', { fontSize: 1050 }));
});

it('remembers the chosen ink on the main button and reapplies it without opening the palette', async () => {
  await setup();
  fireEvent.click(screen.getByRole('button', { name: '글자색 선택' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: '#ff0000' }));
  await waitFor(() => expect(state.execute).toHaveBeenCalledWith('format:set-char', { textColor: '#ff0000' }));
  const ink = screen.getByRole('button', { name: /^글자색$/ });
  expect((ink.querySelector('.current-color') as HTMLElement).style.backgroundColor).toBe('rgb(255, 0, 0)');
  state.execute.mockClear();
  fireEvent.click(ink);
  await waitFor(() => expect(state.execute).toHaveBeenCalledWith('format:set-char', { textColor: '#ff0000' }));
  expect(screen.queryByRole('menu', { name: '글자색 선택' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '글자색 선택' }));
  expect(await screen.findByRole('menu', { name: '글자색 선택' })).toBeTruthy();
});

it('opens page-number settings from the page menu in the visible document', async () => {
 await setup();
 fireEvent.click(screen.getByRole('button',{name:/^쪽$/}));
 fireEvent.click(await screen.findByRole('menuitem',{name:'쪽 번호 매기기'}));
 await waitFor(()=>expect(state.execute).toHaveBeenCalledWith('page:page-number',undefined,{allowDialog:true}));
});
