import { useLayoutEffect, useRef, useState } from 'react';
import { FileText, History } from 'lucide-react';
import type { RecoveryBridge, RecoveryItem } from '../native';

export function formatRecoveryTime(time: number) {
  const date = new Date(time);
  const year = date.getFullYear() === new Date().getFullYear() ? '' : date.getFullYear() + '년 ';
  const hours = date.getHours();
  const day = (date.getMonth() + 1) + '월 ' + date.getDate() + '일 ';
  return year + day + (hours >= 12 ? '오후 ' : '오전 ') + (hours % 12 || 12) + '시 ' + date.getMinutes() + '분';
}

// Assign labels once so confirming or deleting one draft never renumbers another.
function recoveryRows(items: RecoveryItem[]) {
  const groups = new Map<string, RecoveryItem[]>();
  const rows = items.filter(item => !item.unavailable).map(item => {
    const time = item.broken ? '저장 시각을 알 수 없습니다.' : formatRecoveryTime(item.time);
    const key = item.name.normalize() + '\0' + time;
    const group = groups.get(key) ?? [];
    groups.set(key, group);
    const number = group.push(item);
    return { item, time, group, number };
  });
  return rows.map(({ item, time, group, number }) => ({
    ...item, label: group.length > 1 ? `복구본 ${number} · ${time}` : time,
  }));
}

export function RecoveryDialog({ items, bridge, close, restore, suspended }: {
  suspended?: boolean;
  items: RecoveryItem[]; bridge: RecoveryBridge; close: () => void;
  // null means the user chose to keep editing the current document.
  restore: (item: RecoveryItem, bytes: Uint8Array) => Promise<boolean | null>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  // An I/O failure is not evidence of corruption. Never offer these drafts for deletion.
  const unavailable = items.filter(item => item.unavailable).length;
  const [remaining, setRemaining] = useState(() => recoveryRows(items));
  const [id, setId] = useState(remaining[0]?.id ?? '');
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const selected = remaining.find(item => item.id === id);
  const disabled = busy || suspended;
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (suspended) {
      if (element.open) element.close();
    } else if (!busy && !element.open) {
      // A replacement prompt may finish before the Studio load settles.
      element.showModal();
    }
  }, [suspended, busy]);
  if (!selected) return null;
  async function act() {
    if (disabled || !selected) return;
    setBusy(true);
    setError('');
    try {
      if (confirm) {
        await bridge.recoveryRemove(id);
        const next = remaining.filter(item => item.id !== id);
        if (!next.length) return close();
        setRemaining(next); setId(next[0].id); setConfirm(false);
      } else {
        const bytes = await bridge.recoveryRead(id);
        if (!dialog.current?.open) return;
        const restored = await restore(selected, bytes);
        if (restored) close();
        else if (restored === false) setError('복구본을 열지 못했습니다. 복구본은 그대로 보관했습니다.');
      }
    } catch {
      setError(confirm ? '복구본을 버리지 못했습니다. 다시 시도해 주세요.' : '복구본을 읽지 못했습니다. 나중에 다시 열어 주세요.');
    } finally { setBusy(false); }
  }
  function cancel() {
    if (disabled) return;
    if (confirm) { setConfirm(false); setError(''); }
    else close();
  }
  return <dialog ref={dialog} className="modal recovery-dialog" aria-labelledby="recovery-title"
    onCancel={event => { event.preventDefault(); cancel(); }}>
    <div className="modal-icon"><History size={22}/></div>
    <h2 id="recovery-title">{confirm ? '복구본을 버릴까요?' : selected.broken ? '복구본을 읽을 수 없습니다.' : '저장하지 못한 내용을 복구할까요?'}</h2>
    <div className="recovery-list">{remaining.filter(item => !confirm || item.id === id).map(item =>
      <button key={item.id} type="button" disabled={disabled} aria-pressed={item.id === id}
        onClick={() => { setId(item.id); setError(''); }}>
        <FileText size={19} aria-hidden="true"/><strong title={item.name}>{item.name}</strong>
        <span>{item.label}</span>
      </button>)}</div>
    <p>{confirm ? '버린 복구본은 다시 열 수 없습니다. 원본 파일은 그대로 유지됩니다.' :
      selected.broken ? '원본 파일은 그대로 유지됩니다. 복구본을 보관하거나 버릴 수 있습니다.' :
      '복구본은 새 문서로 열립니다. 원본 파일은 그대로 유지됩니다.'}</p>
    {!confirm && <p>‘나중에 열기’를 선택하시면 다음 실행 때 다시 여쭤봅니다.</p>}
    {!confirm && unavailable > 0 && <p role="alert">복구본 {unavailable}개를 읽지 못했습니다. 파일은 그대로 보관했으며 다음 실행 때 다시 확인합니다.</p>}
    {error && <p role="alert">{error}</p>}
    <div className="modal-actions">
      {!confirm && <button disabled={disabled} className="discard" onClick={() => { setConfirm(true); setError(''); }}>복구본 버리기</button>}
      <button disabled={disabled} onClick={cancel}>{confirm ? '취소' : '나중에 열기'}</button>
      {(confirm || !selected.broken) && <button className={confirm ? 'danger' : 'primary'} disabled={disabled}
        onClick={act}>{confirm ? '복구본 버리기' : '복구본 열기'}</button>}
    </div>
  </dialog>;
}
