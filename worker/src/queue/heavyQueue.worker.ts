import { Worker } from 'bullmq';
import { redis } from '../lib/redis';
import {
  HEAVY_JOBS_QUEUE,
  OCR_JOBS_QUEUE,
  OFFICE_JOBS_QUEUE,
  BROWSER_JOBS_QUEUE,
  PDF_CPU_JOBS_QUEUE,
} from '../../../shared/constants';
import { jobRouter, markJobFailedSafely } from './jobRouter';
import { logger } from '../lib/logger';

function createPdfWorker(
  queueName: string,
  label: string,
  concurrency: number,
  lockDuration = 120_000
) {
  const worker = new Worker(queueName, jobRouter, {
    connection: redis as any,
    concurrency: Math.max(1, concurrency),
    lockDuration,
    // Detect workers that died mid-job and recover the job rather than losing it.
    stalledInterval: 30_000,
    maxStalledCount: 2,
  });

  worker.on('active', (job) => {
    logger.info({ jobId: job.id, name: job.name, queue: queueName }, `${label}: job active`);
  });

  worker.on('completed', (job) => {
    logger.info({ jobId: job.id, name: job.name, queue: queueName }, `${label}: job completed`);
  });

  worker.on('failed', (job, err) => {
    logger.error({ jobId: job?.id, name: job?.name, queue: queueName, err }, `${label}: job failed`);
    void markJobFailedSafely(job, err);
  });

  logger.info({ queueName, concurrency }, `${label} listener initialized`);
  return worker;
}

export const startHeavyWorker = () =>
  createPdfWorker(
    HEAVY_JOBS_QUEUE,
    'Heavy worker',
    Number(process.env.HEAVY_QUEUE_CONCURRENCY || 2),
    240_000
  );

export const startPdfCpuWorker = () =>
  createPdfWorker(
    PDF_CPU_JOBS_QUEUE,
    'PDF CPU worker',
    Number(process.env.PDF_CPU_CONCURRENCY || 3),
    180_000
  );

export const startOcrWorker = () =>
  createPdfWorker(
    OCR_JOBS_QUEUE,
    'OCR worker',
    Number(process.env.OCR_QUEUE_CONCURRENCY || 2),
    300_000
  );

export const startOfficeWorker = () =>
  createPdfWorker(
    OFFICE_JOBS_QUEUE,
    'Office worker',
    Number(process.env.OFFICE_QUEUE_CONCURRENCY || 2),
    240_000
  );

export const startBrowserWorker = () =>
  createPdfWorker(
    BROWSER_JOBS_QUEUE,
    'Browser PDF worker',
    Number(process.env.BROWSER_QUEUE_CONCURRENCY || 2),
    180_000
  );
