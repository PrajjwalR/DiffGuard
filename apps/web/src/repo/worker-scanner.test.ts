import type { ScanResult } from '@ai-code-reviewer/repo-scan';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ScanRequest, ScanResponse } from './scan-protocol';
import { workerScanner } from './worker-scanner';

/** Stands in for the module worker: records messages and lets the test answer. */
class FakeWorker {
  static last: FakeWorker | null = null;
  sent: ScanRequest[] = [];
  terminated = false;
  onmessage: ((event: MessageEvent<ScanResponse>) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() {
    FakeWorker.last = this;
  }
  postMessage(message: ScanRequest) {
    this.sent.push(message);
  }
  terminate() {
    this.terminated = true;
  }
  reply(message: ScanResponse) {
    this.onmessage?.({ data: message } as MessageEvent<ScanResponse>);
  }
}

const RESULT: ScanResult = {
  rootName: 'shop',
  files: [],
  excluded: [],
  gitignoreFiles: 0,
  truncated: false,
  stats: { entries: 0, bytesRead: 0, durationMs: 0 },
};

const source = { kind: 'files' as const, files: [], skippedDirectories: [] };

function start() {
  vi.stubGlobal('Worker', FakeWorker);
  const scan = workerScanner.scan(source, () => undefined);
  const worker = FakeWorker.last;
  if (!worker) throw new Error('no worker');
  return { scan, worker };
}

describe('workerScanner', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('keeps the worker after the scan so approved files can be re-read on request', async () => {
    const { scan, worker } = start();
    expect(worker.sent).toEqual([{ type: 'scan', source }]);
    worker.reply({ type: 'done', result: RESULT });
    await expect(scan.result).resolves.toEqual(RESULT);
    expect(worker.terminated).toBe(false);

    const read = scan.read(['src/a.ts']);
    expect(worker.sent[1]).toEqual({ type: 'read', id: 1, paths: ['src/a.ts'] });
    worker.reply({
      type: 'read',
      id: 1,
      outcomes: [{ ok: true, path: 'src/a.ts', content: 'x', secrets: [] }],
    });
    await expect(read).resolves.toHaveLength(1);
  });

  it('releases the folder: terminates the worker and fails pending and later reads', async () => {
    const { scan, worker } = start();
    worker.reply({ type: 'done', result: RESULT });
    await scan.result;
    const pending = scan.read(['src/a.ts']);
    scan.cancel();
    expect(worker.terminated).toBe(true);
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    await expect(scan.read(['src/a.ts'])).rejects.toMatchObject({ name: 'AbortError' });
    expect(worker.sent).toHaveLength(2);
  });

  it('terminates the worker when a scan fails or is cancelled', async () => {
    const failed = start();
    failed.worker.reply({ type: 'error' });
    await expect(failed.scan.result).rejects.toThrow('could not be scanned');
    expect(failed.worker.terminated).toBe(true);

    const cancelled = start();
    cancelled.scan.cancel();
    await expect(cancelled.scan.result).rejects.toMatchObject({ name: 'AbortError' });
    expect(cancelled.worker.terminated).toBe(true);
  });
});
