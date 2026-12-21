import crypto from 'crypto';
import { db } from '../../lib/mysql';
import { env } from '../../config/env';
import { AppError } from '../../middleware/errorHandler.middleware';
import { encryptJson, isSecretBoxConfigured, decryptJson } from '../../lib/secretBox';
import { isMailerConfigured, sendMail } from '../../lib/mailer';
import {
  activateNewBinding,
  buildIamPolicyFor,
  getAllowedByocOrigins,
  getOrganizationIdForUser,
  requiredCorsConfigFor,
  runStorageTest,
  translateStorageError,
  verifyAndCleanupCorsProbe,
} from '../../lib/storage';
import type { ProviderCredentials, StorageProviderKind } from '../../lib/storage/types';
import { getRequestContext } from '../../lib/requestContext';
import type { Request } from 'express';

const SETUP_TOKEN_TTL_HOURS = 48;
const BYOC_PROVIDERS: StorageProviderKind[] = ['AWS_S3', 'R2', 'AZURE_BLOB', 'GCS', 'MINIO'];

function hashToken(raw: string): string {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80);
  return base || 'org';
}

async function uniqueSlug(name: string): Promise<string> {
  const slug = slugify(name);
  let n = 0;
  while (true) {
    const candidate = n === 0 ? slug : `${slug}-${n}`;
    const existing = await db.select('tbl_organization', 'id', 'slug = ?', [candidate]);
    if (!existing) return candidate;
    n += 1;
  }
}

async function writeAudit(
  organizationId: string,
  actorId: string | null,
  action: string,
  detail: string | null,
  req?: Request
): Promise<void> {
  const ctx = req ? getRequestContext(req) : { ipAddress: null };
  await db.insert('tbl_org_infra_audit', {
    id: crypto.randomUUID(),
    organizationId,
    actorId,
    action,
    detail,
    ipAddress: ctx.ipAddress,
  });
}

function publicStorageRow(cfg: any) {
  if (!cfg) {
    return {
      provider: 'PLATFORM' as const,
      bucket: null,
      region: null,
      endpoint: null,
      status: 'UNCONFIGURED' as const,
      lastTestedAt: null,
      lastHealthyAt: null,
      lastError: null,
      consecutiveFailures: 0,
      corsVerifiedAt: null,
      activeBindingId: null,
      hasSecret: false,
    };
  }
  return {
    provider: cfg.provider,
    bucket: cfg.bucket,
    region: cfg.region,
    endpoint: cfg.endpoint,
    status: cfg.status,
    lastTestedAt: cfg.lastTestedAt,
    lastHealthyAt: cfg.lastHealthyAt ?? null,
    lastError: cfg.lastError,
    consecutiveFailures: Number(cfg.consecutiveFailures ?? 0),
    corsVerifiedAt: cfg.corsVerifiedAt ?? null,
    activeBindingId: cfg.activeBindingId ?? null,
    hasSecret: Boolean(cfg.encryptedCredentials || cfg.activeBindingId),
  };
}

/**
 * Only reuse saved credentials when the target provider MATCHES the currently
 * saved provider — prevents accidentally sending AWS keys to R2/Azure/etc.
 */
async function resolveCredentials(
  organizationId: string,
  input: {
    provider: StorageProviderKind;
    credentials?: ProviderCredentials;
    useSavedSecrets?: boolean;
  }
): Promise<ProviderCredentials | undefined> {
  let credentials = input.credentials;
  const missing =
    !credentials ||
    (!(credentials as any).accessKeyId &&
      !(credentials as any).connectionString &&
      !(credentials as any).accountKey);

  if (missing && input.useSavedSecrets) {
    const cfg = await db.select(
      'tbl_org_storage_config',
      'provider, encryptedCredentials, activeBindingId',
      'organizationId = ?',
      [organizationId]
    );
    if (!cfg || cfg.provider !== input.provider) {
      return undefined;
    }
    let enc = cfg.encryptedCredentials as string | undefined;
    if (!enc && cfg.activeBindingId) {
      const binding = await db.select(
        'tbl_org_storage_binding',
        'encryptedCredentials',
        'id = ?',
        [cfg.activeBindingId]
      );
      enc = binding?.encryptedCredentials;
    }
    if (enc) credentials = decryptJson(enc);
  }
  return credentials;
}

function buildGuidesPayload(bucket?: string | null) {
  const origins = getAllowedByocOrigins();
  const corsConfigs: Record<string, string> = {};
  const iamPolicies: Record<string, string> = {};
  for (const p of BYOC_PROVIDERS) {
    corsConfigs[p] = requiredCorsConfigFor(p, origins);
    iamPolicies[p] = buildIamPolicyFor(p, bucket);
  }
  return { origins, corsConfigs, iamPolicies };
}

/**
 * Resolve the caller's Enterprise org as either its owner OR an active ADMIN
 * member (lets invited IT/Ops admins configure cloud storage).
 */
async function resolveEnterpriseOrgForUser(userId: string) {
  const user = await db.select('tbl_user', 'id, email, name, plan, organizationId', 'id = ?', [
    userId,
  ]);
  if (!user) throw new AppError('User not found', 404);

  // 1. Check if caller owns an org.
  let org = await db.select('tbl_organization', '*', 'ownerUserId = ?', [userId]);
  let role: 'OWNER' | 'ADMIN' = 'OWNER';

  // 2. Otherwise allow active OWNER / ADMIN members of an ENTERPRISE org.
  if (!org) {
    const memberOrg = await db.query<any>(
      `SELECT o.*, m.role AS memberRole
         FROM tbl_org_user m
         JOIN tbl_organization o ON o.id = m.organizationId
        WHERE m.userId = ? AND m.status = 'ACTIVE' AND m.role IN ('OWNER', 'ADMIN')
          AND o.plan = 'ENTERPRISE'
        ORDER BY FIELD(m.role, 'OWNER', 'ADMIN') ASC
        LIMIT 1`,
      [userId]
    );
    if (memberOrg) {
      org = memberOrg;
      role = memberOrg.memberRole === 'OWNER' ? 'OWNER' : 'ADMIN';
    }
  }

  if (!org && user.plan !== 'ENTERPRISE') {
    throw new AppError('Cloud storage BYOC requires an Enterprise plan.', 403);
  }

  return { user, org, role };
}

async function saveStorageForOrg(
  organizationId: string,
  actorUserId: string | null,
  input: {
    provider: StorageProviderKind;
    bucket?: string;
    region?: string;
    endpoint?: string;
    credentials?: ProviderCredentials;
    corsProbeKey?: string;
    corsProbeVerified?: boolean;
  },
  req?: Request
) {
  if (input.provider !== 'PLATFORM' && !isSecretBoxConfigured()) {
    throw new AppError(
      'Server is not configured to store infrastructure secrets (INFRA_CREDENTIALS_KEY).',
      503
    );
  }

  let corsOk = true;
  let credentialsToStore: ProviderCredentials | undefined;

  if (input.provider !== 'PLATFORM') {
    if (input.provider === 'GCS' && (input.credentials as any)?.serviceAccountJson) {
      throw new AppError(
        translateStorageError('serviceAccountJson', 'GCS'),
        400
      );
    }

    const credentials =
      input.credentials ??
      (await resolveCredentials(organizationId, {
        provider: input.provider,
        useSavedSecrets: true,
      }));
    if (!credentials) {
      throw new AppError(
        'Please enter credentials for this cloud provider (saved keys cannot be reused when switching providers).',
        400
      );
    }
    credentialsToStore = credentials;

    const test = await runStorageTest({
      provider: input.provider,
      bucket: input.bucket,
      region: input.region,
      endpoint: input.endpoint,
      credentials,
    });
    if (!test.reachable || !test.canWrite) {
      throw new AppError(test.message || 'Storage connection test failed', 400);
    }

    corsOk = test.corsOk;
    // Allow live browser CORS probe to confirm CORS when GetBucketCors is unsupported (R2/MinIO/GCS).
    if (!corsOk && input.corsProbeKey) {
      const probeOk = await verifyAndCleanupCorsProbe(
        {
          provider: input.provider,
          bucket: input.bucket,
          region: input.region,
          endpoint: input.endpoint,
          credentials,
        },
        input.corsProbeKey
      );
      if (probeOk) corsOk = true;
    }

    if (!corsOk) {
      throw new AppError(
        test.message ||
          'Browser upload test has not passed yet. Apply the CORS config from Step 2 and run "Test & Verify Upload".',
        400
      );
    }
  }

  const encryptedCredentials =
    input.provider !== 'PLATFORM' && credentialsToStore
      ? encryptJson(credentialsToStore)
      : null;

  const existing = await db.select(
    'tbl_org_storage_config',
    'id',
    'organizationId = ?',
    [organizationId]
  );
  if (!existing) {
    await db.insert('tbl_org_storage_config', {
      id: crypto.randomUUID(),
      organizationId,
      provider: 'PLATFORM',
      status: 'UNCONFIGURED',
    });
  }

  await activateNewBinding(organizationId, {
    provider: input.provider,
    bucket: input.bucket,
    region: input.region,
    endpoint: input.endpoint,
    encryptedCredentials,
    corsOk,
  });

  await writeAudit(
    organizationId,
    actorUserId,
    input.provider === 'PLATFORM' ? 'STORAGE_RESET_PLATFORM' : 'STORAGE_SAVED',
    `Provider set to ${input.provider}${input.bucket ? ` (${input.bucket})` : ''}${actorUserId ? '' : ' via IT setup link'}`,
    req
  );

  const updated = await db.select(
    'tbl_org_storage_config',
    '*',
    'organizationId = ?',
    [organizationId]
  );
  return publicStorageRow(updated);
}

async function resolveValidSetupToken(rawToken: string) {
  const tokenHash = hashToken(rawToken);
  const row = await db.query<any>(
    `SELECT t.*, o.name AS orgName, o.plan AS orgPlan, o.status AS orgStatus, o.ownerUserId
       FROM tbl_org_storage_setup_token t
       JOIN tbl_organization o ON o.id = t.organizationId
      WHERE t.tokenHash = ?
      LIMIT 1`,
    [tokenHash]
  );
  if (!row) throw new AppError('Invalid setup link', 404);
  if (row.revokedAt) throw new AppError('This setup link has been revoked.', 410);
  if (row.usedAt) throw new AppError('This setup link has already been used.', 410);
  if (new Date(row.expiresAt).getTime() < Date.now()) {
    throw new AppError('This setup link has expired. Ask the organization owner for a new link.', 410);
  }
  if (row.orgStatus !== 'ACTIVE' || row.orgPlan !== 'ENTERPRISE') {
    throw new AppError('This organization is not eligible for BYOC setup.', 403);
  }
  return row;
}

export const enterpriseService = {
  async getOrCreateOrganization(userId: string, name?: string) {
    let { user, org, role } = await resolveEnterpriseOrgForUser(userId);

    if (!org) {
      const id = crypto.randomUUID();
      const orgName = (name || user.name || user.email || 'Enterprise').toString().slice(0, 200);
      const slug = await uniqueSlug(orgName);
      await db.insert('tbl_organization', {
        id,
        name: orgName,
        slug,
        plan: 'ENTERPRISE',
        status: 'ACTIVE',
        ownerUserId: userId,
      });
      await db.update('tbl_user', { organizationId: id }, 'id = ?', [userId]);
      await db.insert('tbl_org_storage_config', {
        id: crypto.randomUUID(),
        organizationId: id,
        provider: 'PLATFORM',
        status: 'UNCONFIGURED',
      });
      const existingMembership = await db.select(
        'tbl_org_user',
        'id',
        'organizationId = ? AND userId = ?',
        [id, userId]
      );
      if (!existingMembership) {
        await db.insert('tbl_org_user', {
          id: crypto.randomUUID(),
          organizationId: id,
          userId,
          role: 'OWNER',
          invitedBy: userId,
          status: 'ACTIVE',
        });
      }
      org = await db.select('tbl_organization', '*', 'id = ?', [id]);
      role = 'OWNER';
    }

    if (!org) throw new AppError('Organization could not be loaded', 500);

    // Keep RBAC membership in sync for owner.
    if (role === 'OWNER') {
      const membership = await db.select(
        'tbl_org_user',
        'id',
        'organizationId = ? AND userId = ?',
        [org.id, userId]
      );
      if (!membership) {
        await db.insert('tbl_org_user', {
          id: crypto.randomUUID(),
          organizationId: org.id,
          userId,
          role: 'OWNER',
          invitedBy: userId,
          status: 'ACTIVE',
        });
      }
    }

    const storage = await db.select(
      'tbl_org_storage_config',
      '*',
      'organizationId = ?',
      [org.id]
    );

    return {
      organization: {
        id: org.id,
        name: org.name,
        slug: org.slug,
        plan: org.plan,
        status: org.status,
        licenseKey: org.licenseKey,
        createdAt: org.createdAt,
      },
      storage: publicStorageRow(storage),
      guides: buildGuidesPayload(storage?.bucket),
      role,
    };
  },

  async getStorage(userId: string) {
    const data = await this.getOrCreateOrganization(userId);
    return data.storage;
  },

  async getSetupGuide(userId: string, bucket?: string) {
    const data = await this.getOrCreateOrganization(userId);
    return buildGuidesPayload(bucket || data.storage.bucket);
  },

  async testStorage(
    userId: string,
    input: {
      provider: StorageProviderKind;
      bucket?: string;
      region?: string;
      endpoint?: string;
      credentials?: ProviderCredentials;
      useSavedSecrets?: boolean;
    }
  ) {
    const { organization } = await this.getOrCreateOrganization(userId);

    if (input.provider === 'GCS' && (input.credentials as any)?.serviceAccountJson) {
      return {
        reachable: false,
        canWrite: false,
        corsOk: false,
        corsCheckMode: 'browser_probe_required' as const,
        corsProbeUrl: null,
        corsProbeKey: null,
        allowedOrigins: getAllowedByocOrigins(),
        requiredCorsConfig: requiredCorsConfigFor('GCS'),
        iamPolicy: buildIamPolicyFor('GCS', input.bucket),
        friendlyHint: translateStorageError('serviceAccountJson', 'GCS'),
        message: translateStorageError('serviceAccountJson', 'GCS'),
      };
    }

    const credentials = await resolveCredentials(organization.id, input);
    if (input.provider !== 'PLATFORM' && !credentials) {
      const msg =
        'Enter credentials for this provider before testing (saved keys are only reused for your currently connected provider).';
      return {
        reachable: false,
        canWrite: false,
        corsOk: false,
        corsCheckMode: 'browser_probe_required' as const,
        corsProbeUrl: null,
        corsProbeKey: null,
        allowedOrigins: getAllowedByocOrigins(),
        requiredCorsConfig: requiredCorsConfigFor(input.provider),
        iamPolicy: buildIamPolicyFor(input.provider, input.bucket),
        friendlyHint: msg,
        message: msg,
      };
    }

    return runStorageTest({
      provider: input.provider,
      bucket: input.bucket,
      region: input.region,
      endpoint: input.endpoint,
      credentials: credentials ?? null,
    });
  },

  async saveStorage(
    userId: string,
    input: {
      provider: StorageProviderKind;
      bucket?: string;
      region?: string;
      endpoint?: string;
      credentials?: ProviderCredentials;
      corsProbeKey?: string;
      corsProbeVerified?: boolean;
    },
    req?: Request
  ) {
    const { organization } = await this.getOrCreateOrganization(userId);
    return saveStorageForOrg(organization.id, userId, input, req);
  },

  async resetStorage(userId: string, req?: Request) {
    return this.saveStorage(userId, { provider: 'PLATFORM' }, req);
  },

  async runHealthCheckNow(userId: string, req?: Request) {
    const { organization, storage } = await this.getOrCreateOrganization(userId);
    if (storage.provider === 'PLATFORM') {
      return { ok: true, corsOk: true, message: 'Platform storage is healthy', storage };
    }
    const creds = await resolveCredentials(organization.id, {
      provider: storage.provider as StorageProviderKind,
      useSavedSecrets: true,
    });
    if (!creds) {
      throw new AppError('No saved credentials found for this provider.', 400);
    }
    const res = await runStorageTest({
      provider: storage.provider as StorageProviderKind,
      bucket: storage.bucket ?? undefined,
      region: storage.region ?? undefined,
      endpoint: storage.endpoint ?? undefined,
      credentials: creds,
    });
    const now = new Date();
    if (res.reachable && res.canWrite) {
      await db.execute(
        `UPDATE tbl_org_storage_config
            SET status = 'CONNECTED', lastTestedAt = ?, lastHealthyAt = ?,
                lastError = NULL, consecutiveFailures = 0,
                corsVerifiedAt = IF(?, ?, corsVerifiedAt)
          WHERE organizationId = ?`,
        [now, now, res.corsOk ? 1 : 0, res.corsOk ? now : null, organization.id]
      );
    } else {
      await db.execute(
        `UPDATE tbl_org_storage_config
            SET status = 'ERROR', lastTestedAt = ?, lastError = ?,
                consecutiveFailures = consecutiveFailures + 1
          WHERE organizationId = ?`,
        [now, (res.message || 'health check failed').slice(0, 2000), organization.id]
      );
    }
    await writeAudit(
      organization.id,
      userId,
      res.reachable && res.canWrite ? 'STORAGE_HEALTH_OK' : 'STORAGE_HEALTH_ERROR',
      res.message,
      req
    );
    const updated = await db.select(
      'tbl_org_storage_config',
      '*',
      'organizationId = ?',
      [organization.id]
    );
    return { ...res, storage: publicStorageRow(updated) };
  },

  async listAudit(userId: string, limit = 50) {
    const orgId = await getOrganizationIdForUser(userId);
    if (!orgId) return { entries: [] };
    const entries = await db.queryAll(
      `SELECT id, action, detail, ipAddress, createdAt, actorId
         FROM tbl_org_infra_audit
        WHERE organizationId = ?
        ORDER BY createdAt DESC
        LIMIT ?`,
      [orgId, Math.min(100, Math.max(1, limit))]
    );
    return { entries };
  },

  // ── One-time IT Admin setup links (Phase C) ───────────────────────────────
  async createSetupLink(
    userId: string,
    input: { email?: string; note?: string },
    req?: Request
  ) {
    const { organization } = await this.getOrCreateOrganization(userId);
    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = hashToken(rawToken);
    const id = crypto.randomUUID();
    const expiresAt = new Date(Date.now() + SETUP_TOKEN_TTL_HOURS * 60 * 60 * 1000);
    const email = input.email?.trim().toLowerCase() || null;
    const note = input.note?.trim().slice(0, 500) || null;

    await db.insert('tbl_org_storage_setup_token', {
      id,
      organizationId: organization.id,
      tokenHash,
      email,
      note,
      createdBy: userId,
      expiresAt,
    });

    const setupUrl = `${env.APP_URL.replace(/\/$/, '')}/byoc/setup/${rawToken}`;
    let emailSent = false;

    if (email && isMailerConfigured()) {
      const subject = `Set up cloud storage for ${organization.name} on Vigodesk`;
      const text = [
        `You've been invited to connect cloud storage (AWS S3, Cloudflare R2, Azure Blob, GCS, or MinIO) for ${organization.name} on Vigodesk.`,
        '',
        note ? `Note: ${note}` : '',
        `Open this secure one-time setup link (no Vigodesk account required):`,
        setupUrl,
        '',
        `This link expires in ${SETUP_TOKEN_TTL_HOURS} hours and stops working after setup completes.`,
      ]
        .filter(Boolean)
        .join('\n');
      const safeOrgName = escapeHtml(String(organization.name));
      const safeNote = note ? escapeHtml(note) : null;
      const safeSetupUrl = escapeHtml(setupUrl);
      const html = `
        <p>You've been invited to connect cloud storage for <strong>${safeOrgName}</strong> on Vigodesk.</p>
        ${safeNote ? `<p><em>${safeNote}</em></p>` : ''}
        <p><a href="${safeSetupUrl}" style="display:inline-block;padding:10px 18px;background:#0284c7;color:#fff;text-decoration:none;border-radius:8px;font-weight:600;">Open Cloud Storage Setup</a></p>
        <p style="font-size:12px;color:#64748b;">Or copy this link: ${safeSetupUrl}</p>
        <p style="font-size:12px;color:#64748b;">Expires in ${SETUP_TOKEN_TTL_HOURS} hours. No Vigodesk login required.</p>
      `;
      await sendMail({ to: email, subject, text, html })
        .then(() => {
          emailSent = true;
        })
        .catch(() => undefined);
    }

    await writeAudit(
      organization.id,
      userId,
      'SETUP_LINK_CREATED',
      email ? `Sent to ${email}` : 'Created shareable IT setup link',
      req
    );

    return { id, setupUrl, email, note, expiresAt, emailSent };
  },

  async listSetupLinks(userId: string) {
    const { organization } = await this.getOrCreateOrganization(userId);
    const rows = await db.queryAll(
      `SELECT id, email, note, expiresAt, usedAt, revokedAt, createdAt
         FROM tbl_org_storage_setup_token
        WHERE organizationId = ?
        ORDER BY createdAt DESC
        LIMIT 20`,
      [organization.id]
    );
    return { links: rows };
  },

  async revokeSetupLink(userId: string, linkId: string, req?: Request) {
    const { organization } = await this.getOrCreateOrganization(userId);
    const res = await db.execute(
      `UPDATE tbl_org_storage_setup_token
          SET revokedAt = ?
        WHERE id = ? AND organizationId = ? AND usedAt IS NULL AND revokedAt IS NULL`,
      [new Date(), linkId, organization.id]
    );
    if (res.affectedRows === 0) {
      throw new AppError('Setup link not found or already used/revoked.', 404);
    }
    await writeAudit(organization.id, userId, 'SETUP_LINK_REVOKED', linkId, req);
    return { ok: true };
  },

  async getPublicSetupContext(rawToken: string) {
    const tokenRow = await resolveValidSetupToken(rawToken);
    const storage = await db.select(
      'tbl_org_storage_config',
      '*',
      'organizationId = ?',
      [tokenRow.organizationId]
    );
    return {
      organizationName: tokenRow.orgName,
      note: tokenRow.note ?? null,
      expiresAt: tokenRow.expiresAt,
      storage: publicStorageRow(storage),
      guides: buildGuidesPayload(storage?.bucket),
    };
  },

  async testPublicSetup(
    rawToken: string,
    input: {
      provider: StorageProviderKind;
      bucket?: string;
      region?: string;
      endpoint?: string;
      credentials?: ProviderCredentials;
    }
  ) {
    await resolveValidSetupToken(rawToken);
    if (input.provider === 'GCS' && (input.credentials as any)?.serviceAccountJson) {
      return {
        reachable: false,
        canWrite: false,
        corsOk: false,
        corsCheckMode: 'browser_probe_required' as const,
        corsProbeUrl: null,
        corsProbeKey: null,
        allowedOrigins: getAllowedByocOrigins(),
        requiredCorsConfig: requiredCorsConfigFor('GCS'),
        iamPolicy: buildIamPolicyFor('GCS', input.bucket),
        friendlyHint: translateStorageError('serviceAccountJson', 'GCS'),
        message: translateStorageError('serviceAccountJson', 'GCS'),
      };
    }
    if (!input.credentials) {
      const msg = 'Enter cloud storage credentials to run the connection test.';
      return {
        reachable: false,
        canWrite: false,
        corsOk: false,
        corsCheckMode: 'browser_probe_required' as const,
        corsProbeUrl: null,
        corsProbeKey: null,
        allowedOrigins: getAllowedByocOrigins(),
        requiredCorsConfig: requiredCorsConfigFor(input.provider),
        iamPolicy: buildIamPolicyFor(input.provider, input.bucket),
        friendlyHint: msg,
        message: msg,
      };
    }
    return runStorageTest({
      provider: input.provider,
      bucket: input.bucket,
      region: input.region,
      endpoint: input.endpoint,
      credentials: input.credentials,
    });
  },

  async savePublicSetup(
    rawToken: string,
    input: {
      provider: StorageProviderKind;
      bucket?: string;
      region?: string;
      endpoint?: string;
      credentials?: ProviderCredentials;
      corsProbeKey?: string;
      corsProbeVerified?: boolean;
    },
    req?: Request
  ) {
    const tokenRow = await resolveValidSetupToken(rawToken);
    if (input.provider === 'PLATFORM') {
      throw new AppError('Choose a cloud storage provider to connect.', 400);
    }
    if (!input.credentials) {
      throw new AppError('Cloud credentials are required.', 400);
    }

    const saved = await saveStorageForOrg(tokenRow.organizationId, null, input, req);

    await db.execute(
      `UPDATE tbl_org_storage_setup_token SET usedAt = ? WHERE id = ?`,
      [new Date(), tokenRow.id]
    );

    // Notify org owner that IT setup completed.
    if (isMailerConfigured()) {
      const owner = await db.select('tbl_user', 'email, name', 'id = ?', [tokenRow.ownerUserId]);
      if (owner?.email) {
        const settingsUrl = `${env.APP_URL.replace(/\/$/, '')}/settings/cloud`;
        const safeProvider = escapeHtml(String(input.provider));
        const safeBucket = escapeHtml(String(input.bucket || ''));
        const safeOrgName = escapeHtml(String(tokenRow.orgName));
        const safeSettingsUrl = escapeHtml(settingsUrl);
        void sendMail({
          to: owner.email,
          subject: `[Vigodesk] Cloud storage connected for ${tokenRow.orgName}`,
          text: `Your IT team successfully connected ${input.provider} (${input.bucket || ''}) for ${tokenRow.orgName}.\nView status: ${settingsUrl}`,
          html: `<p>Your IT team successfully connected <strong>${safeProvider}</strong> (${safeBucket}) for <strong>${safeOrgName}</strong>.</p><p><a href="${safeSettingsUrl}">View Cloud storage status</a></p>`,
        }).catch(() => undefined);
      }
    }

    return saved;
  },
};
