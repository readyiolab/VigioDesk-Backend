import { Router } from 'express';
import { authMiddleware, requireFullAccount } from '../../middleware/auth.middleware';
import { validate } from '../../middleware/validate.middleware';
import { workflowsController } from './workflows.controller';
import { createWorkflowSchema, runWorkflowSchema, updateWorkflowSchema } from './workflows.types';

const router = Router();

router.use(authMiddleware, requireFullAccount);

router.get('/', workflowsController.list);
router.post('/', validate(createWorkflowSchema), workflowsController.create);
router.patch('/:id', validate(updateWorkflowSchema), workflowsController.update);
router.delete('/:id', workflowsController.remove);
router.post('/:id/run', validate(runWorkflowSchema), workflowsController.run);

export default router;
