import { Request, Response, NextFunction } from 'express';
import { workflowsService } from './workflows.service';

export const workflowsController = {
  async list(req: Request, res: Response, next: NextFunction) {
    try {
      res.status(200).json({ workflows: await workflowsService.list(req.user.id) });
    } catch (err) {
      next(err);
    }
  },

  async create(req: Request, res: Response, next: NextFunction) {
    try {
      res.status(201).json(await workflowsService.create(req.user.id, req.body));
    } catch (err) {
      next(err);
    }
  },

  async update(req: Request, res: Response, next: NextFunction) {
    try {
      res.status(200).json(await workflowsService.update(req.user.id, req.params.id, req.body));
    } catch (err) {
      next(err);
    }
  },

  async remove(req: Request, res: Response, next: NextFunction) {
    try {
      res.status(200).json(await workflowsService.remove(req.user.id, req.params.id));
    } catch (err) {
      next(err);
    }
  },

  async run(req: Request, res: Response, next: NextFunction) {
    try {
      const { id: userId, plan, organizationId, storageBindingId } = req.user;
      const result = await workflowsService.run(userId, req.params.id, req.body, {
        plan,
        organizationId,
        storageBindingId,
      });
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  },
};
