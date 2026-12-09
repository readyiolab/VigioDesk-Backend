import { Router } from 'express';
import { jobsController } from './jobs.controller';
import { authMiddleware } from '../../middleware/auth.middleware';
import { validate } from '../../middleware/validate.middleware';
import { pollRateLimiter } from '../../middleware/rateLimit.middleware';
import { createJobSchema, detectFormFieldsSchema } from './jobs.types';

const router = Router();

router.post('/', authMiddleware, validate(createJobSchema), jobsController.createJob);
router.post(
  '/detect-form-fields',
  authMiddleware,
  validate(detectFormFieldsSchema),
  jobsController.detectFormFields
);
// Thin list endpoints (must be registered before /:jobId)
router.get('/active', authMiddleware, pollRateLimiter, jobsController.listActive);
router.get('/recent', authMiddleware, pollRateLimiter, jobsController.listRecent);
// Live progress via Server-Sent Events (authenticates via query token internally).
router.get('/:jobId/stream', jobsController.streamJob);
// Status polling gets its own higher-frequency limiter (fallback for SSE).
router.get('/:jobId', authMiddleware, pollRateLimiter, jobsController.getJob);
router.get('/:jobId/download', authMiddleware, jobsController.downloadJob);

export default router;
