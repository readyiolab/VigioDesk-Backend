import { Router } from 'express';
import { authMiddleware, requireFullAccount } from '../../middleware/auth.middleware';
import {
  enterpriseStorageLimiter,
  enterpriseSaveLimiter,
} from '../../middleware/rateLimit.middleware';
import { enterpriseController } from './enterprise.controller';

const router = Router();

router.use(authMiddleware, requireFullAccount);

router.get('/organization', enterpriseController.getOrganization);
router.post('/organization', enterpriseController.getOrganization);

router.get('/storage', enterpriseController.getStorage);
router.get('/storage/guide', enterpriseController.getGuide);
router.put('/storage', enterpriseSaveLimiter, enterpriseController.saveStorage);
router.post('/storage/test', enterpriseStorageLimiter, enterpriseController.testStorage);
router.post('/storage/health-check', enterpriseStorageLimiter, enterpriseController.runHealthCheckNow);
router.delete('/storage', enterpriseController.resetStorage);

router.get('/storage/setup-links', enterpriseController.listSetupLinks);
router.post('/storage/setup-links', enterpriseController.createSetupLink);
router.delete('/storage/setup-links/:id', enterpriseController.revokeSetupLink);

router.get('/audit', enterpriseController.listAudit);

export default router;
