import { Request, Response, NextFunction } from 'express';
import { jobsService } from './jobs.service';
import { verifyToken, isTokenRevoked, CUSTOMER_JWT_AUDIENCE } from '../../lib/jwt';
import { subscribeJob } from '../../lib/queueEvents';

export const jobsController = {
  async createJob(req: Request, res: Response, next: NextFunction) {
    try {
      const { id: userId, plan, organizationId, storageBindingId } = req.user;
      const job = await jobsService.createJob(userId, req.body, {
        plan,
        organizationId,
        storageBindingId,
      });
      
      res.status(201).json({ job });
    } catch (err) {
      next(err);
    }
  },

  async listActive(req: Request, res: Response, next: NextFunction) {
    try {
      const jobs = await jobsService.listActiveJobs(req.user.id);
      res.status(200).json({ jobs });
    } catch (err) {
      next(err);
    }
  },

  async listRecent(req: Request, res: Response, next: NextFunction) {
    try {
      const limit = Number(req.query.limit) || 20;
      const jobs = await jobsService.listRecentJobs(req.user.id, limit);
      res.status(200).json({ jobs });
    } catch (err) {
      next(err);
    }
  },

  async getJob(req: Request, res: Response, next: NextFunction) {
    try {
      const { id: userId } = req.user;
      const { jobId } = req.params;
      const job = await jobsService.getJobById(jobId, userId);

      res.status(200).json({ job });
    } catch (err) {
      next(err);
    }
  },

  async downloadJob(req: Request, res: Response, next: NextFunction) {
    try {
      const { id: userId } = req.user;
      const { jobId } = req.params;
      const result = await jobsService.getDownloadUrl(jobId, userId);

      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  },

  async detectFormFields(req: Request, res: Response, next: NextFunction) {
    try {
      const { id: userId, organizationId, storageBindingId } = req.user;
      const result = await jobsService.detectFormFields(userId, req.body.fileKey, {
        organizationId,
        storageBindingId,
      });
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  },

  /**
   * Server-Sent Events stream of live job progress. Pushes updates instead of
   * the client polling. EventSource can't send an Authorization header, so the
   * token is passed as a query param and verified here (send only over HTTPS).
   */
  async streamJob(req: Request, res: Response) {
    const queryToken = String(req.query.token || '');
    const cookieToken = req.cookies?.saas_session as string | undefined;
    const token = cookieToken || queryToken;
    const { jobId } = req.params;

    if (!token) {
      res.status(401).json({ status: 'error', message: 'Authentication required' });
      return;
    }
    let userId: string;
    try {
      const decoded = verifyToken(token, { audience: CUSTOMER_JWT_AUDIENCE });
      if (decoded.jti && (await isTokenRevoked(decoded.jti))) {
        res.status(401).json({ status: 'error', message: 'Session logged out' });
        return;
      }
      userId = decoded.userId;
    } catch {
      res.status(401).json({ status: 'error', message: 'Invalid or expired token' });
      return;
    }

    // Verify the caller owns the job and get its current state.
    let job;
    try {
      job = await jobsService.getJobById(jobId, userId);
    } catch (err: any) {
      res.status(err?.statusCode || 404).json({
        status: 'error',
        message: err?.message || 'Job not found',
      });
      return;
    }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });

    const send = (event: string, data: unknown) => {
      if (res.writableEnded || res.destroyed) return;
      res.write(`event: ${event}\n`);
      res.write(`data: ${JSON.stringify(data)}\n\n`);
    };

    // Emit current state immediately.
    send('status', { status: job.status, progress: statusToProgress(job.status) });

    // If the job is already terminal, finish right away (include outputFile/expiresAt
    // so clients don't need an extra GET /jobs/:jobId round-trip).
    if (job.status === 'COMPLETED' || job.status === 'FAILED') {
      send('done', {
        status: job.status,
        errorMessage: job.errorMessage ?? null,
        outputFile: job.outputFile ?? null,
        expiresAt: job.expiresAt ?? null,
      });
      res.end();
      return;
    }

    let unsubscribe = () => {};
    let closed = false;
    const finish = async (status: 'COMPLETED' | 'FAILED') => {
      if (closed) return;
      closed = true;
      try {
        const fresh = await jobsService.getJobById(jobId, userId);
        send('done', {
          status,
          errorMessage: fresh.errorMessage ?? null,
          outputFile: fresh.outputFile ?? null,
          expiresAt: fresh.expiresAt ?? null,
        });
      } catch {
        send('done', { status, errorMessage: null, outputFile: null, expiresAt: null });
      }
      cleanup();
      if (!res.writableEnded && !res.destroyed) res.end();
    };

    unsubscribe = subscribeJob(jobId, {
      onProgress: (p) => send('progress', { progress: typeof p === 'number' ? p : 0 }),
      onCompleted: () => void finish('COMPLETED'),
      onFailed: () => void finish('FAILED'),
    });

    // Heartbeat so proxies keep the connection open.
    const heartbeat = setInterval(() => {
      if (!res.writableEnded && !res.destroyed) res.write(':ping\n\n');
    }, 25000);
    // Safety cap: never hold a stream open indefinitely.
    const maxLife = setTimeout(() => {
      send('timeout', {});
      cleanup();
      if (!res.writableEnded && !res.destroyed) res.end();
    }, 10 * 60 * 1000);

    function cleanup() {
      closed = true;
      clearInterval(heartbeat);
      clearTimeout(maxLife);
      unsubscribe();
    }

    req.on('close', cleanup);
  },
};

function statusToProgress(status: string): number {
  switch (status) {
    case 'QUEUED':
      return 0;
    case 'PROCESSING':
      return 20;
    case 'COMPLETED':
      return 100;
    default:
      return 0;
  }
}
