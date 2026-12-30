import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { UpdateDialog } from '../src/components/UpdateDialog';
import type { UpdatePrompt } from '../src/native';

const dialog = HTMLDialogElement.prototype;
const methods = Object.getOwnPropertyDescriptors(dialog);
beforeEach(() => {
  dialog.showModal = function () { this.open = true; };
  dialog.close = function () { this.open = false; };
});
afterEach(() => {
  cleanup();
  delete window.hancraft;
  for (const key of ['showModal', 'close'] as const) {
    if (methods[key]) Object.defineProperty(dialog, key, methods[key]);
    else Reflect.deleteProperty(dialog, key);
  }
});

const prompt = (overrides: Partial<UpdatePrompt> = {}): UpdatePrompt => ({ id: 7, version: '0.9.8', currentVersion: '0.9.7', entries: [
  { version: '0.9.8', date: '2020-12-28', notes: ['하나', '둘', '셋', '넷', '다섯', '여섯'], topics: ['열기', '표', '저장', '표', '저장', '표'] }], ...overrides });
async function open(update: UpdatePrompt | null) {
  let notify!: () => void;
  const bridge = { takeUpdatePrompt: vi.fn(async () => update), answerUpdate: vi.fn(async () => {}), onUpdateAvailable: vi.fn((callback: () => void) => { notify = callback; return () => {}; }) };
  Object.assign(window, { hancraft: bridge });
  render(<UpdateDialog/>);
  await act(async () => {});
  return { bridge, notify: () => act(async () => notify()) };
}
const texts = (element: Element) => [...element.querySelectorAll('li')].map(item => item.textContent);

it('알림 중 편집 프레임이 초점을 요청해도 뒤 문서로 키를 보내지 않습니다', async () => {
  const { container } = render(<main className="rhwp-area"><iframe title="문서" /></main>);
  const frame = container.querySelector('iframe')!;
  frame.focus();
  await open(prompt());
  const dialog = screen.getByRole('dialog');
  expect(document.activeElement).toBe(dialog);
  frame.focus();
  window.dispatchEvent(new Event('blur'));
  await vi.waitFor(() => expect(document.activeElement).toBe(dialog));
  fireEvent.click(screen.getByRole('button', { name: '나중에' }));
  expect(document.activeElement).toBe(frame);
});

it('shows three changes first and groups the rest by topic', async () => {
  await open(prompt());
  const box = screen.getByRole('dialog', { name: '재글 0.9.8이 나왔습니다' });
  expect(within(box).getByText('지금 버전 0.9.7 · 2020년 12월 28일 공개')).toBeTruthy();
  expect(texts(box.querySelector('.update-body > ul')!)).toEqual(['하나', '둘', '셋']);
  expect(within(box).getByText('나머지 3개 보기')).toBeTruthy();
  const rest = box.querySelector('.update-notes')!;
  expect([...rest.querySelectorAll('h4')].map(item => item.textContent)).toEqual(['표', '저장']);
  expect(texts(rest)).toEqual(['넷', '여섯', '다섯']);
  expect(rest.querySelector('h3')).toBeNull();
  // Space and Return must not answer for someone who is still typing.
  expect(document.activeElement).toBe(box);
});
it('labels each version when several were skipped, without needing topics', async () => {
  await open(prompt({ version: '0.9.9', entries: [{ version: '0.9.9', notes: ['새 변경'] }, { version: '0.9.8', date: '2020-12-28', notes: ['앞선 변경'] }] }));
  const box = screen.getByRole('dialog', { name: '재글 0.9.9가 나왔습니다' });
  expect(within(box).getByText('지금 버전 0.9.7')).toBeTruthy();
  expect([...box.querySelectorAll('h3')].map(item => item.textContent)).toEqual(['0.9.8 · 2020년 12월 28일']);
  expect(box.querySelector('h4')).toBeNull();
});
it('has nothing to expand when every change is already visible', async () => {
  await open(prompt({ entries: [{ version: '0.9.8', notes: ['하나', '둘'] }] }));
  expect(document.querySelector('details')).toBeNull();
});
it.each([['업데이트', true], ['나중에', false], ['Escape', false]])('answers %s once and closes', async (name, accepted) => {
  const { bridge } = await open(prompt());
  const box = screen.getByRole('dialog');
  if (name === 'Escape') fireEvent(box, new Event('cancel', { cancelable: true }));
  else fireEvent.click(within(box).getByRole('button', { name }));
  await act(async () => {});
  expect(bridge.answerUpdate).toHaveBeenCalledExactlyOnceWith(7, accepted);
  expect(screen.queryByRole('dialog')).toBeNull();
});
it('stays hidden without an update and opens when main announces one later', async () => {
  const { bridge, notify } = await open(null);
  expect(screen.queryByRole('dialog')).toBeNull();
  bridge.takeUpdatePrompt.mockResolvedValue(prompt());
  await notify();
  expect(screen.getByRole('dialog')).toBeTruthy();
});
it('화면을 다시 불러와 알림이 먼저 뜨면 나중에 준비된 편집기로 돌아갑니다', async () => {
  await open(prompt());
  const { container } = render(<main className="rhwp-area"><iframe title="문서" /></main>);
  const frame = container.querySelector('iframe')!;
  fireEvent.click(screen.getByRole('button', { name: '나중에' }));
  expect(document.activeElement).toBe(frame);
});
it('편집기가 있어도 이전에 입력하던 다른 칸을 우선합니다', async () => {
  render(<><main className="rhwp-area"><iframe title="문서" /></main><input /></>);
  const field = screen.getByRole('textbox');
  field.focus();
  await open(prompt());
  fireEvent.click(screen.getByRole('button', { name: '나중에' }));
  expect(document.activeElement).toBe(field);
});
// The Mac updater (UpdatePresentation.formattedDate) drops a day that does not exist. Show the same thing here.
it.each(['2026-02-30', '2026-13-01', '2026-00-10', '2026-04-31'])('leaves out the impossible release day %s', async date => {
  await open(prompt({ entries: [{ version: '0.9.8', date, notes: ['하나'] }] }));
  expect(within(screen.getByRole('dialog')).getByText('지금 버전 0.9.7')).toBeTruthy();
});
it('still shows a leap day', async () => {
  await open(prompt({ entries: [{ version: '0.9.8', date: '2024-02-29', notes: ['하나'] }] }));
  expect(within(screen.getByRole('dialog')).getByText('지금 버전 0.9.7 · 2024년 2월 29일 공개')).toBeTruthy();
});
