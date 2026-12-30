import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import product from '../../product.json';
import type { UpdateEntry, UpdatePrompt } from '../native';

const HIGHLIGHTS = 3;
const NEXT_STEP = '업데이트를 누르면 GitHub의 내려받기 페이지를 엽니다.';

function releaseDay(date?: string) {
  const [, year, month, day] = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date ?? '') ?? [];
  if (!year) return '';
  // Like the Mac updater, leave out a day that does not exist (2026-02-30, month 13).
  const parsed = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  if (Number(year) < 1 || parsed.getUTCFullYear() !== Number(year) || parsed.getUTCMonth() !== Number(month) - 1 ||
      parsed.getUTCDate() !== Number(day)) return '';
  return `${Number(year) === new Date().getFullYear() ? '' : `${year}년 `}${Number(month)}월 ${Number(day)}일`;
}
// Read aloud, a version ends in 이, 사, 오 or 구 (no final consonant) or in a digit that has one.
const subject = (version: string) => /[2459]$/.test(version) ? '가' : '이';

export function byTopic({ notes, topics }: UpdateEntry) {
  const groups = new Map<string, string[]>();
  notes.forEach((note, index) => {
    const topic = topics?.[index] ?? '';
    groups.set(topic, [...groups.get(topic) ?? [], note]);
  });
  return [...groups];
}
export const Notes = ({ notes }: { notes: string[] }) => <ul>{notes.map((note, index) => <li key={index}>{note}</li>)}</ul>;

// 문서 위에 창을 띄운다. close는 창을 닫고 보던 곳으로 초점을 돌려준다.
export function useModal(content: unknown) {
  const dialog = useRef<HTMLDialogElement>(null);
  const previous = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element || element.open) return;
    previous.current = document.activeElement as HTMLElement | null;
    element.showModal();
    // The question can interrupt typing. Keep Space and Return away from both buttons.
    element.focus();
    // 문서를 불러온 프레임이 알림 뒤에서 키 입력을 가져갈 수 있습니다.
    // Chromium이 프레임으로 키보드 초점을 넘긴 다음 작업에서 되돌립니다.
    const keepFocus = () => window.setTimeout(() => {
      if (element.isConnected && element.open && document.activeElement?.matches('.rhwp-area iframe')) element.focus();
    }, 0);
    window.addEventListener('blur', keepFocus);
    return () => window.removeEventListener('blur', keepFocus);
  }, [content]);
  function close() {
    dialog.current?.close();
    // 화면을 다시 불러오면 알림을 연 뒤에 편집 프레임이 준비될 수 있습니다.
    const target = previous.current;
    if (target?.isConnected && target !== document.body) target.focus();
    else document.querySelector<HTMLIFrameElement>('.rhwp-area iframe')?.focus();
  }
  return { dialog, close };
}

export function UpdateDialog() {
  const [update, setUpdate] = useState<UpdatePrompt | null>(null);
  useEffect(() => {
    const bridge = window.hancraft;
    if (!bridge?.takeUpdatePrompt) return;
    let live = true;
    const take = () => { bridge.takeUpdatePrompt!().then(next => { if (live) setUpdate(next); }).catch(() => {}); };
    const unsubscribe = bridge.onUpdateAvailable?.(take);
    take();
    return () => { live = false; unsubscribe?.(); };
  }, []);
  const { dialog, close } = useModal(update);
  if (!update) return null;
  const { id, version, currentVersion, entries: [latest, ...older] } = update;
  const day = releaseDay(latest.date);
  const rest = [{ ...latest, notes: latest.notes.slice(HIGHLIGHTS), topics: latest.topics?.slice(HIGHLIGHTS) }, ...older]
    .filter(entry => entry.notes.length);
  const count = rest.reduce((sum, entry) => sum + entry.notes.length, 0);
  function answer(accepted: boolean) {
    close();
    setUpdate(null);
    window.hancraft?.answerUpdate?.(id, accepted).catch(() => {});
  }
  return <dialog ref={dialog} className="update-dialog" tabIndex={-1} aria-labelledby="update-title"
    onCancel={event => { event.preventDefault(); answer(false); }}>
    <header><img src="./assets/jaecom-icon.png" alt=""/><div>
      <h2 id="update-title">{product.editor} {version}{subject(version)} 나왔습니다</h2>
      <p>지금 버전 {currentVersion}{day && ` · ${day} 공개`}</p>
    </div></header>
    <div className="update-body">
      <Notes notes={latest.notes.slice(0, HIGHLIGHTS)}/>
      {count > 0 && <details><summary>나머지 {count}개 보기</summary>
        <div className="update-notes" tabIndex={0} role="region" aria-label="나머지 변경 내용">{rest.map(entry => <section key={entry.version}>
          {older.length > 0 && <h3>{entry.version}{releaseDay(entry.date) && ` · ${releaseDay(entry.date)}`}</h3>}
          {byTopic(entry).map(([topic, notes]) => <div key={topic}>{topic && <h4>{topic}</h4>}<Notes notes={notes}/></div>)}
        </section>)}</div>
      </details>}
    </div>
    <footer><p>{NEXT_STEP}</p>
      <button type="button" onClick={() => answer(false)}>나중에</button>
      <button type="button" className="primary" onClick={() => answer(true)}>업데이트</button>
    </footer>
  </dialog>;
}
