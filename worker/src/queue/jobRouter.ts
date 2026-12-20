import crypto from 'crypto';
import { Job } from 'bullmq';
import { JobPayload } from '../../../shared/types';
import { logger } from '../lib/logger';
import { db } from '../lib/mysql';
import { env } from '../config/env';
import { scanFile } from '../lib/clamav';
import { downloadFromS3, cleanupLocalFile, deleteFromS3 } from '../storage/s3';
import { jobStorageContext } from '../storage/context';
import { moveToDeadLetter } from './deadLetter';

// Import processors
import { mergeProcessor } from '../processors/merge.processor';
import { splitProcessor } from '../processors/split.processor';
import { compressProcessor } from '../processors/compress.processor';
import { jpgToPdfProcessor } from '../processors/jpgToPdf.processor';
import { pdfToJpgProcessor } from '../processors/pdfToJpg.processor';
import { rotateProcessor } from '../processors/rotate.processor';
import { watermarkProcessor } from '../processors/watermark.processor';
import { protectProcessor } from '../processors/protect.processor';
import { unlockProcessor } from '../processors/unlock.processor';
import { pageNumbersProcessor } from '../processors/pageNumbers.processor';
import { officeConvertProcessor } from '../processors/officeConvert.processor';
import { ocrProcessor } from '../processors/ocr.processor';
import { organizeProcessor } from '../processors/organize.processor';
import { cropProcessor } from '../processors/crop.processor';
import { redactProcessor } from '../processors/redact.processor';
import { editPdfProcessor } from '../processors/editPdf.processor';
import { fillPdfProcessor } from '../processors/fillPdf.processor';
import { pdfToMarkdownProcessor } from '../processors/pdfToMarkdown.processor';
import { compareProcessor } from '../processors/compare.processor';
import { htmlToPdfProcessor } from '../processors/htmlToPdf.processor';
import { pdfaProcessor } from '../processors/pdfa.processor';
import { repairProcessor } from '../processors/repair.processor';
import { scanToPdfProcessor } from '../processors/scanToPdf.processor';
import { workflowProcessor } from '../processors/workflow.processor';

/**
 * Optional malware scan. Only runs when CLAMAV_ENABLED is true, in which case it
 * downloads each input, streams it to clamd, and throws on a detection so the
 * job never reaches the PDF parsers. A no-op (and zero I/O) when disabled.
 */
async function scanInputs(jobId: string, inputFiles: string[]): Promise<void> {
  if (!env.CLAMAV_ENABLED) return;

  const SCAN_CONCURRENCY = 4;
  let nextIdx = 0;
  let firstError: Error | null = null;

  await Promise.all(
    Array.from({ length: Math.min(SCAN_CONCURRENCY, inputFiles.length) }, async () => {
      while (nextIdx < inputFiles.length) {
        if (firstError) return;
        const i = nextIdx++;
        const key = inputFiles[i];
        let localPath = '';
        try {
          localPath = await downloadFromS3(key);
          const result = await scanFile(localPath);
          if (!result.clean) {
            logger.warn({ jobId, key, signature: result.signature }, 'Malware detected in upload');
            firstError = new Error('Uploaded file failed the security scan and was rejected.');
            return;
          }
        } catch (err: any) {
          firstError = err instanceof Error ? err : new Error(String(err));
          return;
        } finally {
          if (localPath) cleanupLocalFile(localPath);
        }
      }
    })
  );

  if (firstError) throw firstError;
}

/**
 * Safety-net DB update called from worker.on('failed') when a job fails due to
 * stalled recovery (maxStalledCount) and never enters jobRouter's catch block.
 */
export async function markJobFailedSafely(
  job: Job<JobPayload> | undefined,
  err: Error
): Promise<void> {
  if (!job?.data?.jobId) return;
  const maxAttempts = job.opts.attempts ?? 1;
  const isStalled = /stalled/i.test(err?.message || '');
  if (!isStalled && job.attemptsMade < maxAttempts) return;

  const { jobId, inputFiles, organizationId, storageBindingId } = job.data;
  const errorMsg = (err?.message || 'Job failed after retries').slice(0, 1000);
  try {
    await db.execute(
      `UPDATE tbl_job
          SET status = 'FAILED', errorMessage = ?, completedAt = ?
        WHERE id = ? AND status IN ('QUEUED', 'PROCESSING')`,
      [errorMsg, new Date(), jobId]
    );
  } catch (dbErr) {
    logger.error({ jobId, dbErr }, 'Safety-net failed to mark job FAILED');
  }
  if (Array.isArray(inputFiles) && inputFiles.length) {
    await jobStorageContext
      .run(
        {
          organizationId: organizationId ?? null,
          storageBindingId: storageBindingId ?? null,
        },
        () => deleteFromS3(inputFiles)
      )
      .catch(() => undefined);
  }
}

export async function jobRouter(job: Job<JobPayload>): Promise<void> {
  const { jobId, tool, inputFiles, options, organizationId, storageBindingId } = job.data;

  return jobStorageContext.run(
    {
      organizationId: organizationId ?? null,
      storageBindingId: storageBindingId ?? null,
    },
    async () => {
    logger.info({ jobId, tool, organizationId, storageBindingId }, 'Worker: Starting processing job');

    try {
      await db.execute(
        `UPDATE tbl_job
            SET status = 'PROCESSING',
                startedAt = COALESCE(startedAt, ?)
          WHERE id = ?`,
        [new Date(), jobId]
      );
    } catch (dbErr) {
      logger.error({ jobId, dbErr }, 'Failed to update job status to PROCESSING in DB');
    }

    const onProgress = async (pct: number) => {
      await job.updateProgress(Math.max(0, Math.min(94, Math.round(pct)))).catch(() => undefined);
    };

    try {
      await job.updateProgress(5);
      await scanInputs(jobId, inputFiles);
      await job.updateProgress(20);

      let result: { outputFileKey: string };

      switch (tool) {
        case 'merge':
          result = await mergeProcessor(jobId, inputFiles, options, onProgress);
          break;
        case 'split':
          result = await splitProcessor(jobId, inputFiles, options as any);
          break;
        case 'compress':
          result = await compressProcessor(jobId, inputFiles, options as any, onProgress);
          break;
        case 'jpgToPdf':
          result = await jpgToPdfProcessor(jobId, inputFiles, options);
          break;
        case 'pdfToJpg':
          result = await pdfToJpgProcessor(jobId, inputFiles, options, onProgress);
          break;
        case 'rotate':
          result = await rotateProcessor(jobId, inputFiles, options as any);
          break;
        case 'watermark':
          result = await watermarkProcessor(jobId, inputFiles, options as any);
          break;
        case 'protect':
          result = await protectProcessor(jobId, inputFiles, options as any);
          break;
        case 'unlock':
          result = await unlockProcessor(jobId, inputFiles, options as any);
          break;
        case 'pageNumbers':
          result = await pageNumbersProcessor(jobId, inputFiles, options as any);
          break;
        case 'officeConvert':
          result = await officeConvertProcessor(jobId, inputFiles, options as any);
          break;
        case 'ocr':
          result = await ocrProcessor(jobId, inputFiles, options as any, onProgress);
          break;
        case 'organize':
          result = await organizeProcessor(jobId, inputFiles, options as any);
          break;
        case 'crop':
          result = await cropProcessor(jobId, inputFiles, options as any);
          break;
        case 'redact':
          result = await redactProcessor(jobId, inputFiles, options as any);
          break;
        case 'editPdf':
          result = await editPdfProcessor(jobId, inputFiles, options as any);
          break;
        case 'fillPdf':
          result = await fillPdfProcessor(jobId, inputFiles, options as any);
          break;
        case 'pdfToMarkdown':
          result = await pdfToMarkdownProcessor(jobId, inputFiles, options as any);
          break;
        case 'compare':
          result = await compareProcessor(jobId, inputFiles, options as any);
          break;
        case 'htmlToPdf':
          result = await htmlToPdfProcessor(jobId, inputFiles, options as any, onProgress);
          break;
        case 'pdfa':
          result = await pdfaProcessor(jobId, inputFiles, options as any);
          break;
        case 'repair':
          result = await repairProcessor(jobId, inputFiles, options as any);
          break;
        case 'scanToPdf':
          result = await scanToPdfProcessor(jobId, inputFiles, options as any);
          break;
        case 'workflow':
          result = await workflowProcessor(jobId, inputFiles, options as any);
          break;
        default:
          throw new Error(`Unsupported tool: ${tool}`);
      }

      await job.updateProgress(95);
      logger.info(
        { jobId, tool, outputFileKey: result.outputFileKey },
        'Worker: Job completed successfully'
      );

      await db.execute(
        'UPDATE tbl_job SET status = "COMPLETED", completedAt = ?, outputFile = ? WHERE id = ?',
        [new Date(), result.outputFileKey, jobId]
      );

      // Customer tracking — best-effort, never fail the job.
      if (job.data?.userId) {
        await db
          .execute(
            `INSERT INTO tbl_customer_event (id, userId, contactId, visitorId, type, metaJson, createdAt)
             VALUES (?, ?, NULL, NULL, 'job_completed', ?, ?)`,
            [
              crypto.randomUUID(),
              job.data.userId,
              JSON.stringify({ tool, jobId }),
              new Date(),
            ]
          )
          .catch((err) =>
            logger.warn({ err, jobId }, 'Failed to record job_completed customer event')
          );
      }

      await job.updateProgress(100);
    } catch (err: any) {
      const errorMsg = err.message || 'Unknown processing error';
      const isFinalAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
      logger.error(
        { jobId, tool, attempt: job.attemptsMade + 1, isFinalAttempt, err },
        'Worker: Job failed during processing'
      );

      if (isFinalAttempt) {
        try {
          await db.execute(
            'UPDATE tbl_job SET status = "FAILED", errorMessage = ?, completedAt = ? WHERE id = ?',
            [errorMsg, new Date(), jobId]
          );
        } catch (dbErr) {
          logger.error({ jobId, dbErr }, 'Failed to update job status to FAILED in DB');
        }
        await deleteFromS3(inputFiles).catch((cleanupErr) =>
          logger.warn({ jobId, cleanupErr }, 'Failed to purge inputs of failed job')
        );
        await moveToDeadLetter(job.data, errorMsg, job.attemptsMade + 1);
      }
      throw err;
    }
  });
}
