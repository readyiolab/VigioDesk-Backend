import { QueueEvents } from 'bullmq';
import { redis } from './redis';
import { PDF_JOB_QUEUES } from '../../../shared/constants';
import { logger } from './logger';

// QueueEvents open a dedicated blocking connection and poll Redis continuously.
// Create them lazily on the first SSE subscriber and tear them down when the
// last one disconnects so idle API nodes incur zero Redis traffic.
let queueEventsList: QueueEvents[] | null = null;
let subscriberCount = 0;

function ensureEvents(): QueueEvents[] {
  if (!queueEventsList) {
    queueEventsList = PDF_JOB_QUEUES.map((name) => {
      const qe = new QueueEvents(name, { connection: redis.duplicate() as any });
      qe.setMaxListeners(0);
      qe.on('error', (err) => logger.warn({ err, queue: name }, 'QueueEvents error'));
      return qe;
    });
  }
  return queueEventsList;
}

function maybeTeardown(): void {
  if (subscriberCount > 0) return;
  const toClose = queueEventsList;
  queueEventsList = null;
  if (!toClose) return;
  for (const qe of toClose) {
    qe.close().catch(() => undefined);
  }
}

export function closeAllQueueEvents(): void {
  subscriberCount = 0;
  maybeTeardown();
}

export interface JobEventHandlers {
  onProgress?: (progress: number | object) => void;
  onCompleted?: () => void;
  onFailed?: (reason?: string) => void;
}

/**
 * Subscribes to BullMQ events for a single job across all PDF queues and
 * returns an unsubscribe function. Connections are reference-counted.
 */
export function subscribeJob(jobId: string, handlers: JobEventHandlers): () => void {
  const list = ensureEvents();
  subscriberCount++;

  const onProgress = ({ jobId: id, data }: { jobId: string; data: any }) => {
    if (id === jobId) handlers.onProgress?.(data);
  };
  const onCompleted = ({ jobId: id }: { jobId: string }) => {
    if (id === jobId) handlers.onCompleted?.();
  };
  const onFailed = ({ jobId: id, failedReason }: { jobId: string; failedReason?: string }) => {
    if (id === jobId) handlers.onFailed?.(failedReason);
  };

  for (const qe of list) {
    qe.on('progress', onProgress);
    qe.on('completed', onCompleted);
    qe.on('failed', onFailed);
  }

  let unsubscribed = false;
  return () => {
    if (unsubscribed) return;
    unsubscribed = true;
    for (const qe of list) {
      qe.off('progress', onProgress);
      qe.off('completed', onCompleted);
      qe.off('failed', onFailed);
    }
    subscriberCount = Math.max(0, subscriberCount - 1);
    maybeTeardown();
  };
}
