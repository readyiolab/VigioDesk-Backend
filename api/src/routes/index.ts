import { Router } from 'express';
import healthRoutes from '../modules/health/health.routes';
import authRoutes from '../modules/auth/auth.routes';
import usersRoutes from '../modules/users/users.routes';
import uploadRoutes from '../modules/upload/upload.routes';
import jobsRoutes from '../modules/jobs/jobs.routes';
import billingRoutes from '../modules/billing/billing.routes';
import aiRoutes from '../modules/ai/ai.routes';
import { cloudRoutes } from '../modules/cloud/cloud.routes';
import enterpriseRoutes from '../modules/enterprise/enterprise.routes';
import publicByocSetupRoutes from '../modules/enterprise/public.routes';
import adminRoutes from '../modules/admin/admin.routes';
import orgsRoutes from '../modules/orgs/orgs.routes';
import lettersRoutes from '../modules/letters/letters.routes';
import trackingRoutes from '../modules/tracking/tracking.routes';
import webreportsRoutes from '../modules/webreports/webreports.routes';
import publicWebReportsRoutes from '../modules/webreports/public.routes';
import assetsRoutes from '../modules/assets/assets.routes';
import workflowsRoutes from '../modules/workflows/workflows.routes';

const router = Router();

// Mount modules
// NOTE: /webhooks is mounted separately in index.ts (raw body, no JSON parser,
// no general rate limiter) so it is intentionally absent here.
router.use('/health', healthRoutes);
router.use('/auth', authRoutes);
router.use('/users', usersRoutes);
router.use('/assets', assetsRoutes);
router.use('/upload', uploadRoutes);
router.use('/jobs', jobsRoutes);
router.use('/workflows', workflowsRoutes);
router.use('/billing', billingRoutes);
router.use('/ai', aiRoutes);
router.use('/cloud', cloudRoutes);
router.use('/enterprise', enterpriseRoutes);
router.use('/byoc-setup', publicByocSetupRoutes);
router.use('/admin', adminRoutes);
router.use('/orgs', orgsRoutes);
router.use('/letters', lettersRoutes);
router.use('/tracking', trackingRoutes);
router.use('/public/webreports', publicWebReportsRoutes);
router.use('/webreports', webreportsRoutes);

export default router;
