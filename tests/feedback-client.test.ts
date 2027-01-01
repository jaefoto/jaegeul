import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';

const { createLicenseClient } = createRequire(import.meta.url)('../electron/license-client.cjs');
const value = { requestId: 'a'.repeat(32), message: ' 표 편집이 불편합니다. ' };
const clientInfo = { appVersion: '1.0.0', osVersion: '15.5' };
const client = (fetchImpl: any) => createLicenseClient({ clientInfo, url: 'https://feedback.invalid/', fetchImpl });

describe('feedback without an account', () => {
  it('sends only the message and versions', async () => {
    const send = vi.fn(async (_url: string, _options: any) => ({ status: 200, json: async () => ({ status: 'accepted', feedbackId: value.requestId }) }));
    await expect(client(send).sendFeedback(value)).resolves.toEqual({ status: 'accepted', feedbackId: value.requestId });
    expect(send).toHaveBeenCalledTimes(1);
    expect(JSON.parse(send.mock.calls[0][1].body)).toEqual({ requestId: value.requestId, message: '표 편집이 불편합니다.', clientInfo });
  });
  it('rejects bad input before sending and never reports an unconfirmed send as sent', async () => {
    const send = vi.fn();
    for (const bad of [undefined, { ...value, message: ' ' }, { ...value, message: '가'.repeat(2001) }, { ...value, requestId: 'x' }])
      await expect(client(send).sendFeedback(bad)).rejects.toThrow('1~2,000');
    expect(send).not.toHaveBeenCalled();
    await expect(client(async () => { throw new Error('offline'); }).sendFeedback(value)).rejects.toThrow('내용은 유지');
    await expect(client(async () => ({ status: 200, json: async () => ({ status: 'accepted', feedbackId: 'b'.repeat(32) }) })).sendFeedback(value)).rejects.toThrow('내용은 유지');
    await expect(client(async () => ({ status: 429 })).sendFeedback(value)).rejects.toThrow('요청이 많습니다. 잠시 후 다시 보내 주세요.');
  });
});
