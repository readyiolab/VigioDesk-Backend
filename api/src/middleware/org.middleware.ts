import { Request, Response, NextFunction } from 'express';
import { db } from '../lib/mysql';
import { redisHttp } from '../lib/redis';
import { AppError } from './errorHandler.middleware';

export type OrgRole = 'OWNER' | 'ADMIN' | 'HR_MANAGER' | 'VIEWER';

export const ORG_ROLE_RANK: Record<OrgRole, number> = {
  VIEWER: 1,
  HR_MANAGER: 2,
  ADMIN: 3,
  OWNER: 4,
};

export interface OrgContext {
  organizationId: string;
  role: OrgRole;
  membershipId: string;
  orgName: string;
}

declare global {
  namespace Express {
    interface Request {
      orgContext?: OrgContext;
    }
  }
}

export async function invalidateOrgContext(userId: string, orgId?: string): Promise<void> {
  try {
    if (orgId) {
      await redisHttp.del(`org:ctx:${userId}:${orgId}`);
    }
    await redisHttp.del(`org:ctx:${userId}:default`);
  } catch {
    // redis optional
  }
}

/**
 * Resolves the caller's active org membership.
 * Organization id comes from (in order):
 *   1. X-Organization-Id header
 *   2. :organizationId / :orgId route param
 *   3. body.organizationId
 *   4. query.organizationId
 * If none is provided, the user's first ACTIVE membership is used.
 */
export async function resolveOrgContext(req: Request): Promise<OrgContext> {
  if (!req.user?.id) {
    throw new AppError('Authentication required', 401);
  }

  const headerOrg = (req.headers['x-organization-id'] as string | undefined)?.trim();
  const paramOrg =
    (req.params.organizationId as string | undefined) ||
    (req.params.orgId as string | undefined);
  const bodyOrg = typeof req.body?.organizationId === 'string' ? req.body.organizationId : undefined;
  const queryOrg =
    typeof req.query?.organizationId === 'string' ? req.query.organizationId : undefined;

  const requestedOrgId = headerOrg || paramOrg || bodyOrg || queryOrg || null;
  const cacheKey = `org:ctx:${req.user.id}:${requestedOrgId || 'default'}`;

  try {
    const cached = await redisHttp.get(cacheKey);
    if (cached) {
      return JSON.parse(cached) as OrgContext;
    }
  } catch {
    // fallback to DB if redis down
  }

  let row: any;
  if (requestedOrgId) {
    row = await db.query<any>(
      `SELECT m.id AS membershipId, m.organizationId, m.role,
              o.name AS orgName, o.status AS orgStatus
         FROM tbl_org_user m
         JOIN tbl_organization o ON o.id = m.organizationId
        WHERE m.organizationId = ? AND m.userId = ? AND m.status = 'ACTIVE'
        LIMIT 1`,
      [requestedOrgId, req.user.id]
    );
    if (!row) {
      throw new AppError('You do not have access to this organization.', 403);
    }
  } else {
    row = await db.query<any>(
      `SELECT m.id AS membershipId, m.organizationId, m.role,
              o.name AS orgName, o.status AS orgStatus
         FROM tbl_org_user m
         JOIN tbl_organization o ON o.id = m.organizationId
        WHERE m.userId = ? AND m.status = 'ACTIVE'
        LIMIT 1`,
      [req.user.id]
    );
    if (!row) {
      throw new AppError('No organization membership found. Create or join an organization first.', 404);
    }
  }

  if (row.orgStatus !== 'ACTIVE') {
    throw new AppError('Organization is not active', 403);
  }

  const result: OrgContext = {
    organizationId: row.organizationId,
    role: row.role as OrgRole,
    membershipId: row.membershipId,
    orgName: row.orgName,
  };

  try {
    await redisHttp.set(cacheKey, JSON.stringify(result), 'EX', 300);
  } catch {
    // ignore cache write failures
  }

  return result;
}

/**
 * Middleware factory: requires the caller to hold one of the allowed roles
 * (or a higher-ranked role) in the resolved organization.
 *
 * Usage: `requireOrgRole(['OWNER', 'ADMIN'])`
 */
export function requireOrgRole(allowed: OrgRole[]) {
  const minRank = Math.min(...allowed.map((r) => ORG_ROLE_RANK[r]));

  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      const ctx = await resolveOrgContext(req);
      if (ORG_ROLE_RANK[ctx.role] < minRank) {
        throw new AppError(
          `This action requires one of: ${allowed.join(', ')}. Your role is ${ctx.role}.`,
          403
        );
      }
      req.orgContext = ctx;
      next();
    } catch (err) {
      next(err);
    }
  };
}

/** Attaches org context without enforcing a minimum role (any active member). */
export async function attachOrgContext(
  req: Request,
  _res: Response,
  next: NextFunction
): Promise<void> {
  try {
    req.orgContext = await resolveOrgContext(req);
    next();
  } catch (err) {
    next(err);
  }
}
