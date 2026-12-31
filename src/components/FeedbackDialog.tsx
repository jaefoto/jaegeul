import { useEffect, useRef, useState } from 'react';
import metadata from '../../package.json';

const SENT_WITH = '앱 버전과 macOS 버전이';
type Draft = { requestId: string; message: string };
export function FeedbackDialog({ draft, onDraft, onClose }: { draft: Draft; onDraft: (value: Draft) => void; onClose: () => void }) {
  const panel = useRef<HTMLElement>(null);
  const text = useRef<HTMLTextAreaElement>(null);
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    text.current?.focus();
    return () => previous?.focus();
  }, []);
  const close = () => { if (!sending.current) onClose(); };
  return <div className="modal-backdrop"><section ref={panel} className="editor-dialog feedback-dialog" role="dialog" aria-modal="true" aria-label="피드백 보내기" onKeyDown={event => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
    if (event.key === 'Tab') {
      const controls = Array.from(panel.current!.querySelectorAll<HTMLElement>('button:not(:disabled),textarea:not(:disabled)'));
      if (!controls.length) { event.preventDefault(); return; }
      const first = controls[0], last = controls[controls.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    }
  }}><form onSubmit={async event => {
    event.preventDefault();
    if (sending.current || sent || !draft.message.trim()) return;
    sending.current = true; setBusy(true); setError('');
    try {
      if (!window.hancraft?.sendFeedback) throw new Error('피드백 전송을 지원하는 재글 앱에서 이용해 주세요.');
      const requestId = draft.requestId || crypto.randomUUID().replaceAll('-', '');
      onDraft({ ...draft, requestId });
      const result = await window.hancraft.sendFeedback({ requestId, message: draft.message });
      if (result.status !== 'accepted' || result.feedbackId !== requestId) throw new Error('전송을 확인하지 못했습니다. 잠시 후 다시 보내 주세요.');
      onDraft({ requestId: '', message: '' }); setSent(true);
    } catch (failure) { setError(failure instanceof Error ? failure.message : '전송하지 못했습니다. 잠시 후 다시 보내 주세요.'); }
    finally { sending.current = false; setBusy(false); }
  }}><header className="dialog-title"><h2>피드백 보내기</h2></header><div className="dialog-body">
    {sent ? <p role="status" className="feedback-success" tabIndex={-1} ref={node => node?.focus()}>피드백을 보냈습니다. 의견을 남겨 주셔서 감사합니다.</p> : <>
      <p id="feedback-help">불편한 점이나 바라는 기능을 알려 주세요.</p>
      <label className="feedback-label" htmlFor="feedback-message">피드백 내용</label>
      <textarea ref={text} id="feedback-message" aria-describedby="feedback-help feedback-privacy" maxLength={2000} rows={7} value={draft.message} disabled={busy} onChange={event => {
        onDraft({ requestId: '', message: event.target.value }); setError('');
      }} placeholder="어떤 작업 중에 불편했는지 알려 주시면 도움이 됩니다."/>
      <p className="feedback-count">{Array.from(draft.message).length.toLocaleString()} / 2,000자</p>
      <p id="feedback-privacy">{SENT_WITH} 함께 전달됩니다. 문서 내용이나 파일은 자동 첨부되지 않습니다. 비밀번호·제품키 등 민감한 정보는 적지 마세요.</p>
      <p className="feedback-version">재글 {metadata.version}</p>
      {busy && <p role="status">보내는 중…</p>}
      {error && <p className="dialog-error" role="alert">{error}</p>}
    </>}
  </div><footer className="dialog-footer"><button type="button" disabled={busy} onClick={close}>{sent ? '닫기' : '취소'}</button>{!sent && <button type="submit" className="primary" disabled={busy || !draft.message.trim()}>{busy ? '보내는 중…' : '보내기'}</button>}</footer></form></section></div>;
}
