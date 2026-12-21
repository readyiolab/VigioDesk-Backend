import { Router } from 'express';
import { publicByocSetupLimiter } from '../../middleware/rateLimit.middleware';
import { enterpriseController } from './enterprise.controller';

/**
 * Public one-time IT Admin BYOC setup routes — mounted at /api/byoc-setup.
 * Security: gated strictly by a 48h SHA-256-hashed single-use token.
 */
const router = Router();

router.use(publicByocSetupLimiter);

router.get('/:token', enterpriseController.getPublicSetup);
router.post('/:token/test', enterpriseController.testPublicSetup);
router.put('/:token/save', enterpriseController.savePublicSetup);

export default router;
