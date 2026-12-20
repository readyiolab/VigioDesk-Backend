import { db } from '../../lib/mysql';
import { pushToQueue } from '../../lib/queue';
import {
  deleteObject,
  getObjectBytes,
  getSignedDownloadUrl,
} from '../../lib/s3';
import { env } from '../../config/env';
import { PLAN_LIMITS, TOOL_INPUT_TYPES } from '../../../../shared/constants';
import { AppError } from '../../middleware/errorHandler.middleware';
import { CreateJobInput } from './jobs.types';
import { ToolName } from '../../../../shared/types';
import {
  asPlan,
  getActiveStorageBindingId,
  getOrganizationIdForUser,
  reportRuntimeStorageFailure,
} from '../../lib/storage';
import { isOwnedUploadKey } from '../../lib/objectKeyOwnership';
import { logger } from '../../lib/logger';
import { probeObjects } from '../../lib/objectProbeCache';
import crypto from 'crypto';

const DETECT_FORM_MAX_BYTES = 15 * 1024 * 1024;

export type CreateJobContext = {
  plan?: 'FREE' | 'PRO' | 'ENTERPRISE';
  organizationId?: string | null;
  storageBindingId?: string | null;
};

async function validateInputs(
  inputFiles: string[],
  tool: ToolName,
  maxFileSize: number,
  bindingId: string | null,
  organizationId: string | null,
  userId: string,
  options: Record<string, any> = {}
): Promise<void> {
  let allowed = TOOL_INPUT_TYPES[tool] || [];

  if (tool === 'htmlToPdf') {
    const url = String(options.url || '').trim();
    const html = String(options.html || '').trim();
    if (!url && !html) {
      throw new AppError('HTML to PDF requires a URL or HTML content.', 400);
    }
    if (url && !/^https?:\/\//i.test(url)) {
      throw new AppError('URL must start with http:// or https://', 400);
    }
    return;
  }

  if (!inputFiles.length) {
    throw new AppError('At least one input file is required.', 400);
  }

  if (tool === 'compare' && inputFiles.length < 2) {
    throw new AppError('Compare requires two PDF files.', 400);
  }

  if (tool === 'workflow') {
    const steps = Array.isArray(options.steps) ? options.steps : [];
    if (!steps.length) throw new AppError('Workflow requires at least one step.', 400);
  }

  // Office convert is direction-specific: Office→PDF vs PDF→Office.
  if (tool === 'officeConvert') {
    const direction = options.direction === 'from-pdf' ? 'from-pdf' : 'to-pdf';
    allowed = direction === 'from-pdf' ? ['pdf'] : ['office'];
    if (direction === 'from-pdf') {
      const fmt = options.targetFormat;
      if (!fmt || !['docx', 'pptx', 'xlsx'].includes(fmt)) {
        throw new AppError('PDF to Office requires targetFormat: docx, pptx, or xlsx.', 400);
      }
    }
  }

  if (tool === 'unlock' && !String(options.password || '').trim()) {
    throw new AppError('Password is required to unlock this PDF.', 400);
  }

  if (tool === 'watermark') {
    const hasImage = inputFiles.length > 1;
    const text = String(options.text || '').trim();
    if (!hasImage && !text) {
      throw new AppError('Provide watermark text or upload an image.', 400);
    }
  }

  if (tool === 'organize') {
    const pages = Array.isArray(options.pages) ? options.pages : [];
    if (!pages.length) throw new AppError('Organize requires a non-empty pages list.', 400);
  }

  if (tool === 'redact') {
    const regions = Array.isArray(options.regions) ? options.regions : [];
    if (!regions.length) throw new AppError('Redact requires at least one region.', 400);
  }

  if (tool === 'editPdf') {
    const stamps = Array.isArray(options.stamps) ? options.stamps : [];
    if (!stamps.length) throw new AppError('Edit PDF requires at least one stamp.', 400);
  }

  if (tool === 'fillPdf') {
    const values = options.values && typeof options.values === 'object' ? options.values : null;
    if (!values || !Object.keys(values).length) {
      throw new AppError('Fill PDF requires form field values.', 400);
    }
  }

  for (const key of inputFiles) {
    if (!isOwnedUploadKey(key, userId, organizationId)) {
      throw new AppError('Invalid file key for this account.', 403);
    }
  }

  let probes;
  try {
    // Cached + concurrency-capped ranged GETs (was unbounded Promise.all per file).
    probes = await probeObjects(inputFiles, bindingId);
  } catch (err) {
    await reportRuntimeStorageFailure(organizationId, err);
    throw new AppError('An uploaded file could not be found. Please re-upload.', 400);
  }

  for (let i = 0; i < inputFiles.length; i++) {
    const key = inputFiles[i]!;
    const { size, category } = probes[i]!;

    if (size <= 0) {
      await deleteObject(key, bindingId);
      throw new AppError('An uploaded file is empty.', 400);
    }
    if (size > maxFileSize) {
      await deleteObject(key, bindingId);
      const maxMb = Math.floor(maxFileSize / (1024 * 1024));
      throw new AppError(`A file exceeds your plan limit of ${maxMb}MB.`, 400);
    }

    if (!allowed.includes(category as import('../../../../shared/fileType').FileCategory)) {
      await deleteObject(key, bindingId);
      if (tool === 'officeConvert') {
        const direction = options.direction === 'from-pdf' ? 'from-pdf' : 'to-pdf';
        if (direction === 'to-pdf') {
          throw new AppError(
            category === 'pdf'
              ? 'Office → PDF needs a Word, Excel, or PowerPoint file — this upload looks like a PDF. Switch to PDF → Office, or upload a .docx / .xlsx / .pptx.'
              : category === 'image'
                ? 'Office → PDF needs a Word, Excel, or PowerPoint file — this upload looks like an image.'
                : 'Office → PDF needs a Word, Excel, or PowerPoint file (content check failed). Upload a real .docx, .xlsx, .pptx, or legacy .doc / .xls / .ppt.',
            400
          );
        }
        throw new AppError(
          category === 'office'
            ? 'PDF → Office needs a PDF file — this upload looks like an Office document. Switch to Office → PDF.'
            : 'PDF → Office needs a PDF file (content check failed).',
          400
        );
      }
      throw new AppError(`An uploaded file is not a valid input for this tool.`, 400);
    }
  }

  // Watermark: first file must be PDF; optional second file is the image.
  if (tool === 'watermark' && probes[0]?.category !== 'pdf') {
    throw new AppError('Watermark requires a PDF as the first file.', 400);
  }
}

export const jobsService = {
  async createJob(userId: string, input: CreateJobInput, ctx: CreateJobContext = {}) {
    const started = Date.now();
    const { tool, inputFiles, options } = input;

    // Prefer auth-cache context from middleware; fall back to DB only when missing.
    let plan = ctx.plan ? asPlan(ctx.plan) : null;
    let organizationId =
      ctx.organizationId !== undefined ? ctx.organizationId : undefined;
    let storageBindingId =
      ctx.storageBindingId !== undefined ? ctx.storageBindingId : undefined;

    if (!plan) {
      const user = await db.select('tbl_user', 'id, plan', 'id = ?', [userId]);
      if (!user) {
        throw new AppError('User not found', 404);
      }
      plan = asPlan(user.plan);
    }

    if (organizationId === undefined) {
      organizationId = await getOrganizationIdForUser(userId);
    }
    if (storageBindingId === undefined) {
      storageBindingId = await getActiveStorageBindingId(organizationId);
    }

    const limits = PLAN_LIMITS[plan];
    const now = new Date();
    const windowCutoff = new Date(now.getTime() - 24 * 60 * 60 * 1000);

    const validateStarted = Date.now();
    await validateInputs(
      inputFiles,
      tool as ToolName,
      limits.maxFileSize,
      storageBindingId,
      organizationId,
      userId,
      options || {}
    );
    const validate_inputs_ms = Date.now() - validateStarted;

    const reserve = await db.execute(
      `UPDATE tbl_user
         SET dailyOpsUsed   = IF(dailyOpsResetAt < ?, 1, dailyOpsUsed + 1),
             dailyOpsResetAt = IF(dailyOpsResetAt < ?, ?, dailyOpsResetAt)
       WHERE id = ?
         AND (dailyOpsResetAt < ? OR dailyOpsUsed < ?)`,
      [windowCutoff, windowCutoff, now, userId, windowCutoff, limits.maxDailyOps]
    );

    if (reserve.affectedRows === 0) {
      throw new AppError(
        `Daily operations limit of ${limits.maxDailyOps} reached for your ${plan} plan. Please upgrade to PRO.`,
        403
      );
    }

    const jobId = crypto.randomUUID();
    const expiresAt = new Date(now.getTime() + env.JOB_TTL_MINUTES * 60 * 1000);
    const inputFilesStr = JSON.stringify(inputFiles);

    try {
      await db.insert('tbl_job', {
        id: jobId,
        userId,
        organizationId: organizationId ?? null,
        storageBindingId: storageBindingId ?? null,
        tool,
        status: 'QUEUED',
        inputFiles: inputFilesStr,
        expiresAt,
      });

      const enqueueStarted = Date.now();
      await pushToQueue(
        jobId,
        userId,
        tool as ToolName,
        inputFiles,
        options,
        plan,
        organizationId,
        storageBindingId
      );
      const enqueue_ms = Date.now() - enqueueStarted;

      logger.info(
        {
          jobId,
          tool,
          fileCount: inputFiles.length,
          validate_inputs_ms,
          enqueue_ms,
          create_job_ms: Date.now() - started,
        },
        'jobs.create'
      );
    } catch (err) {
      await db
        .execute(
          'UPDATE tbl_user SET dailyOpsUsed = GREATEST(dailyOpsUsed - 1, 0) WHERE id = ?',
          [userId]
        )
        .catch(() => undefined);
      // Never leave an orphaned QUEUED row behind when enqueueing fails.
      await db
        .execute(
          `UPDATE tbl_job SET status = 'FAILED', errorMessage = ?, completedAt = ? WHERE id = ?`,
          ['Failed to queue job. Please try again.', new Date(), jobId]
        )
        .catch(() => undefined);
      throw err;
    }

    return {
      id: jobId,
      userId,
      tool,
      status: 'QUEUED',
      inputFiles: inputFiles,
      outputFile: null,
      errorMessage: null,
      createdAt: now,
      completedAt: null,
      expiresAt,
    };
  },

  /** Thin rows for History polling — only in-flight jobs. */
  async listActiveJobs(userId: string) {
    const jobs = await db.selectAll(
      'tbl_job',
      'id, tool, status, outputFile, errorMessage, createdAt, completedAt, expiresAt',
      "userId = ? AND status IN ('QUEUED', 'PROCESSING')",
      [userId],
      'ORDER BY createdAt DESC LIMIT 50'
    );
    return jobs.map((job: any) => ({ ...job, inputFiles: [] as string[] }));
  },

  /** Recent jobs for History page (lean columns). */
  async listRecentJobs(userId: string, limit = 20) {
    const safeLimit = Math.min(50, Math.max(1, Number(limit) || 20));
    const jobs = await db.selectAll(
      'tbl_job',
      'id, tool, status, outputFile, errorMessage, createdAt, completedAt, expiresAt',
      'userId = ?',
      [userId],
      `ORDER BY createdAt DESC LIMIT ${safeLimit}`
    );
    return jobs.map((job: any) => ({ ...job, inputFiles: [] as string[] }));
  },

  async getJobById(jobId: string, userId: string): Promise<any> {
    const job: any = await db.select(
      'tbl_job',
      'id, userId, tool, status, inputFiles, outputFile, errorMessage, createdAt, completedAt, expiresAt, organizationId, storageBindingId',
      'id = ?',
      [jobId]
    );

    if (!job) {
      throw new AppError('Job not found', 404);
    }

    if (job.userId !== userId) {
      throw new AppError('Unauthorized access to job details', 403);
    }

    let inputFilesArray: string[] = [];
    try {
      if (job.inputFiles) {
        inputFilesArray =
          typeof job.inputFiles === 'string' ? JSON.parse(job.inputFiles) : job.inputFiles;
      }
    } catch {
      // fallback
    }

    return {
      ...job,
      inputFiles: inputFilesArray,
    };
  },

  async getDownloadUrl(jobId: string, userId: string): Promise<{ url: string }> {
    const job = await db.select(
      'tbl_job',
      'userId, status, outputFile, storageBindingId',
      'id = ?',
      [jobId]
    );

    if (!job) {
      throw new AppError('Job not found', 404);
    }
    if (job.userId !== userId) {
      throw new AppError('Unauthorized access to job', 403);
    }
    if (job.status !== 'COMPLETED' || !job.outputFile) {
      throw new AppError('Job is not ready for download', 400);
    }

    const url = await getSignedDownloadUrl(
      job.outputFile,
      undefined,
      env.DOWNLOAD_URL_TTL,
      job.storageBindingId
    );
    return { url };
  },

  /**
   * List AcroForm field names from an uploaded PDF (for the fillPdf / Forms tool).
   */
  async detectFormFields(userId: string, fileKey: string, ctx: CreateJobContext = {}) {
    let organizationId =
      ctx.organizationId !== undefined ? ctx.organizationId : await getOrganizationIdForUser(userId);
    let storageBindingId =
      ctx.storageBindingId !== undefined
        ? ctx.storageBindingId
        : await getActiveStorageBindingId(organizationId);

    if (!isOwnedUploadKey(fileKey, userId, organizationId)) {
      throw new AppError('Invalid file key for this account.', 403);
    }

    const { PDFDocument } = await import('pdf-lib');

    // Guard API RAM before downloading/parsing full PDF synchronously.
    let fileSize = 0;
    try {
      const [probe] = await probeObjects([fileKey], storageBindingId);
      fileSize = probe?.size ?? 0;
    } catch (err) {
      await reportRuntimeStorageFailure(organizationId, err);
      throw new AppError('Uploaded file could not be found. Please re-upload.', 400);
    }
    if (fileSize > DETECT_FORM_MAX_BYTES) {
      throw new AppError(
        `Form field detection is limited to ${Math.floor(DETECT_FORM_MAX_BYTES / (1024 * 1024))}MB PDFs. Please compress the file first.`,
        400
      );
    }

    let bytes: Buffer;
    try {
      bytes = await getObjectBytes(fileKey, storageBindingId);
    } catch (err) {
      await reportRuntimeStorageFailure(organizationId, err);
      throw new AppError('Uploaded file could not be found. Please re-upload.', 400);
    }

    const pdf = await PDFDocument.load(bytes, { ignoreEncryption: true });
    const form = pdf.getForm();
    const fields = form.getFields().map((field) => {
      const name = field.getName();
      const ctor = field.constructor.name;
      let type: 'text' | 'checkbox' | 'dropdown' | 'radio' | 'other' = 'text';
      if (ctor.includes('CheckBox')) type = 'checkbox';
      else if (ctor.includes('Dropdown')) type = 'dropdown';
      else if (ctor.includes('RadioGroup')) type = 'radio';
      else if (!ctor.includes('Text')) type = 'other';

      let options: string[] | undefined;
      try {
        if (type === 'dropdown' || type === 'radio') {
          const opts = (field as any).getOptions?.();
          if (Array.isArray(opts) && opts.length) {
            options = opts.map((o: any) => String(o));
          }
        }
      } catch {
        /* some pdf-lib field types may not expose options */
      }

      return { name, type, ...(options ? { options } : {}) };
    });

    return { fields, pageCount: pdf.getPageCount() };
  },
};
