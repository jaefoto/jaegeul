import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FeedbackDialog } from '../src/components/FeedbackDialog';

function Harness() {
  const [draft, setDraft] = useState({ message: '', requestId: '' });
  const [open, setOpen] = useState(true);
  return <><button onClick={() => setOpen(true)}>열기</button>{open && <FeedbackDialog draft={draft} onDraft={setDraft} onClose={() => setOpen(false)}/>}</>;
}
afterEach(() => { cleanup(); delete window.hancraft; });
describe('in-app feedback', () => {
  it('counts emoji in the same units as the input limit', () => {
    render(<Harness/>);
    const input = screen.getByLabelText('피드백 내용') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: '😀'.repeat(1000) } });
    expect(screen.getByText(`${input.maxLength.toLocaleString()} / 2,000자`)).toBeTruthy();
  });
  it('rejects blank input, retains a closed draft, retries the same ID and confirms only accepted feedback', async () => {
    const sendFeedback = vi.fn().mockRejectedValueOnce(new Error('연결 실패')).mockImplementation(async value => ({ status: 'accepted', feedbackId: value.requestId }));
    window.hancraft = { sendFeedback } as any;
    render(<Harness/>);
    const input = screen.getByLabelText('피드백 내용');
    expect(document.activeElement).toBe(input);
    expect((screen.getByText('보내기') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(input, { target: { value: '표를 편집할 때 불편합니다.' } });
    fireEvent.click(screen.getByText('취소'));
    fireEvent.click(screen.getByText('열기'));
    expect((screen.getByLabelText('피드백 내용') as HTMLTextAreaElement).value).toBe('표를 편집할 때 불편합니다.');
    fireEvent.click(screen.getByText('보내기'));
    await screen.findByRole('alert');
    expect(screen.getByRole('alert').textContent).toBe('연결 실패');
    fireEvent.click(screen.getByText('보내기'));
    await screen.findByText(/피드백을 보냈습니다/);
    expect(sendFeedback).toHaveBeenCalledTimes(2);
    expect(sendFeedback.mock.calls[0][0]).toEqual(sendFeedback.mock.calls[1][0]);
    expect(sendFeedback.mock.calls[0][0].requestId).toMatch(/^[a-f0-9]{32}$/);
    fireEvent.click(screen.getByText('닫기'));
    fireEvent.click(screen.getByText('열기'));
    expect((screen.getByLabelText('피드백 내용') as HTMLTextAreaElement).value).toBe('');
  });
  it('prevents duplicate submission and dismissal while sending, then restores dismissal on failure', async () => {
    let reject!: (error: Error) => void;
    const sendFeedback = vi.fn(() => new Promise((_, fail) => { reject = fail; }));
    window.hancraft = { sendFeedback } as any;
    render(<Harness/>);
    fireEvent.change(screen.getByLabelText('피드백 내용'), { target: { value: '전송 중 시험' } });
    const form = screen.getByRole('dialog').querySelector('form')!;
    fireEvent.submit(form); fireEvent.submit(form);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(sendFeedback).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('dialog')).toBeTruthy();
    await act(async () => reject(new Error('다시 시도')));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('다시 시도'));
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
