import crypto from 'crypto';
import { db } from '../../lib/mysql';
import { env } from '../../config/env';
import { AppError } from '../../middleware/errorHandler.middleware';
import type { DiagramDocument } from './diagrams.types';
import { parsePagination, paginationMeta } from '../../lib/pagination';
import { cacheDel, cacheGetJson, cacheSetJson, listCacheKey } from '../../lib/listCache';

const MAX_VERSIONS = 20;
const VERSION_SNAPSHOT_MIN_INTERVAL_MS = 5 * 60 * 1000;
const SHARE_VALID_CACHE_TTL_S = 30;

const PAPER_A4 = { w: 794, h: 1123 };

export function emptyDocument(): DiagramDocument {
  return {
    version: 2,
    pages: [{ id: crypto.randomUUID(), name: 'Page-1', nodes: [], edges: [] }],
    settings: {
      grid: true,
      gridSize: 10,
      pageView: true,
      background: '#ffffff',
      connectionArrows: true,
      connectionPoints: true,
      guides: true,
      paper: 'a4-portrait',
      pageWidth: PAPER_A4.w,
      pageHeight: PAPER_A4.h,
      theme: 'automatic',
    },
  };
}

function newId() {
  return crypto.randomUUID();
}

function parseContent(contentJson: unknown, opts?: { strict?: boolean }): DiagramDocument {
  if (contentJson == null) return emptyDocument();
  if (typeof contentJson === 'object') return contentJson as DiagramDocument;
  try {
    return JSON.parse(String(contentJson)) as DiagramDocument;
  } catch {
    if (opts?.strict) throw new AppError('Diagram content is corrupt', 422);
    return emptyDocument();
  }
}

async function assertFolderInOrg(
  organizationId: string,
  folderId: string | null | undefined
): Promise<void> {
  if (folderId == null || folderId === '') return;
  const folder = await db.select(
    'tbl_diagram_folder',
    'id',
    'id = ? AND organizationId = ?',
    [folderId, organizationId]
  );
  if (!folder) throw new AppError('Folder not found in this organization', 400);
}

function publicDiagram(row: any, includeContent = false, opts?: { omitOrg?: boolean }) {
  const base: Record<string, unknown> = {
    id: row.id as string,
    folderId: (row.folderId as string | null) ?? null,
    title: row.title as string,
    currentVersion: Number(row.currentVersion ?? 1),
    createdBy: row.createdBy as string,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    thumbnailPngKey: (row.thumbnailPngKey as string | null) ?? null,
  };
  if (!opts?.omitOrg) {
    base.organizationId = row.organizationId as string;
  }
  if (includeContent) {
    return { ...base, content: parseContent(row.contentJson, { strict: true }) };
  }
  return base;
}

function shareUrl(token: string) {
  return `${env.APP_URL.replace(/\/$/, '')}/diagrams/shared/${token}`;
}

function publicShare(row: any) {
  return {
    id: row.id as string,
    diagramId: row.diagramId as string,
    token: row.token as string,
    role: row.role as 'VIEW' | 'EDIT',
    expiresAt: row.expiresAt ?? null,
    revokedAt: row.revokedAt ?? null,
    createdAt: row.createdAt,
    url: shareUrl(row.token),
  };
}

async function requireDiagram(organizationId: string, id: string, includeContent = true) {
  const fields = includeContent
    ? '*'
    : 'id, organizationId, folderId, title, currentVersion, createdBy, createdAt, updatedAt, thumbnailPngKey';
  const row = await db.select(
    'tbl_diagram',
    fields,
    'id = ? AND organizationId = ?',
    [id, organizationId]
  );
  if (!row) throw new AppError('Diagram not found', 404);
  return row;
}

async function insertVersion(
  diagramId: string,
  version: number,
  contentJson: string,
  createdBy: string,
  opts?: { force?: boolean }
) {
  if (!opts?.force) {
    const latest = await db.query<any>(
      `SELECT createdAt FROM tbl_diagram_version
        WHERE diagramId = ?
        ORDER BY version DESC
        LIMIT 1`,
      [diagramId]
    );
    if (
      latest?.createdAt &&
      Date.now() - new Date(latest.createdAt).getTime() < VERSION_SNAPSHOT_MIN_INTERVAL_MS
    ) {
      return;
    }
  }
  await db.insert('tbl_diagram_version', {
    id: newId(),
    diagramId,
    version,
    contentJson,
    createdBy,
  });
  await pruneVersions(diagramId);
}

async function pruneVersions(diagramId: string) {
  // Single statement deletes anything older than the newest MAX_VERSIONS rows.
  await db.execute(
    `DELETE FROM tbl_diagram_version
      WHERE diagramId = ?
        AND id NOT IN (
          SELECT id FROM (
            SELECT id FROM tbl_diagram_version
             WHERE diagramId = ?
             ORDER BY version DESC
             LIMIT ?
          ) keep_versions
        )`,
    [diagramId, diagramId, MAX_VERSIONS]
  );
}

async function attachThumbnailUrls(rows: any[]): Promise<Record<string, unknown>[]> {
  const mapped = rows.map((r) => publicDiagram(r, false));
  const withThumb = mapped.filter((d) => typeof d.thumbnailPngKey === 'string' && d.thumbnailPngKey);
  if (!withThumb.length) return mapped;

  const { getSignedDownloadUrl } = await import('../../lib/s3.js');
  const CONCURRENCY = 6;
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, withThumb.length) }, async () => {
      while (next < withThumb.length) {
        const item = withThumb[next++]!;
        try {
          item.thumbnailUrl = await getSignedDownloadUrl(
            item.thumbnailPngKey as string,
            undefined,
            300
          );
        } catch {
          // Thumbnail signing is best-effort
        }
      }
    })
  );
  return mapped;
}

export const diagramsService = {
  emptyDocument,

  async list(organizationId: string, folderId?: string | null, page = 1, limit = 50) {
    const { page: safePage, limit: safeLimit, offset } = parsePagination(page, limit);
    let rows: any[];
    let total: number;
    if (folderId === undefined || folderId === null || folderId === '') {
      total = await db.count('tbl_diagram', 'organizationId = ?', [organizationId]);
      rows = await db.queryAll(
        `SELECT id, organizationId, folderId, title, currentVersion, createdBy, createdAt, updatedAt, thumbnailPngKey
           FROM tbl_diagram
          WHERE organizationId = ?
          ORDER BY updatedAt DESC
          LIMIT ? OFFSET ?`,
        [organizationId, safeLimit, offset]
      );
    } else {
      total = await db.count('tbl_diagram', 'organizationId = ? AND folderId = ?', [
        organizationId,
        folderId,
      ]);
      rows = await db.queryAll(
        `SELECT id, organizationId, folderId, title, currentVersion, createdBy, createdAt, updatedAt, thumbnailPngKey
           FROM tbl_diagram
          WHERE organizationId = ? AND folderId = ?
          ORDER BY updatedAt DESC
          LIMIT ? OFFSET ?`,
        [organizationId, folderId, safeLimit, offset]
      );
    }
    return {
      diagrams: await attachThumbnailUrls(rows),
      pagination: paginationMeta(safePage, safeLimit, total),
    };
  },

  async assertExists(organizationId: string, id: string) {
    return requireDiagram(organizationId, id, false);
  },

  async get(organizationId: string, id: string) {
    const row = await requireDiagram(organizationId, id);
    return publicDiagram(row, true);
  },

  async create(
    organizationId: string,
    userId: string,
    input: { title?: string; folderId?: string | null; content?: DiagramDocument }
  ) {
    await assertFolderInOrg(organizationId, input.folderId);
    const id = newId();
    const content = input.content ?? emptyDocument();
    const contentJson = JSON.stringify(content);
    await db.insert('tbl_diagram', {
      id,
      organizationId,
      folderId: input.folderId ?? null,
      title: input.title?.trim() || 'Untitled Diagram',
      contentJson,
      currentVersion: 1,
      createdBy: userId,
    });
    await insertVersion(id, 1, contentJson, userId, { force: true });
    return this.get(organizationId, id);
  },

  async update(
    organizationId: string,
    userId: string,
    id: string,
    input: {
      title?: string;
      folderId?: string | null;
      content?: DiagramDocument;
      thumbnailPngKey?: string | null;
      forceVersion?: boolean;
    }
  ) {
    const row = await requireDiagram(organizationId, id, false);
    const data: Record<string, unknown> = {};

    if (input.title !== undefined) data.title = input.title.trim() || row.title;
    if (input.folderId !== undefined) {
      await assertFolderInOrg(organizationId, input.folderId);
      data.folderId = input.folderId;
    }
    if (input.thumbnailPngKey !== undefined) data.thumbnailPngKey = input.thumbnailPngKey;

    if (input.content !== undefined) {
      const expectedVersion = Number(row.currentVersion || 1);
      const nextVersion = expectedVersion + 1;
      const contentJson = JSON.stringify(input.content);
      data.contentJson = contentJson;
      data.currentVersion = nextVersion;
      const result = await db.update(
        'tbl_diagram',
        data,
        'id = ? AND organizationId = ? AND currentVersion = ?',
        [id, organizationId, expectedVersion]
      );
      if (result.affected_rows === 0) {
        throw new AppError(
          'Diagram was updated elsewhere. Reload and try again.',
          409
        );
      }
      await insertVersion(id, nextVersion, contentJson, userId, {
        force: input.forceVersion,
      });
      // Return metadata directly — avoids re-fetching and re-parsing LONGTEXT contentJson.
      return publicDiagram(
        {
          ...row,
          title: data.title ?? row.title,
          folderId: data.folderId !== undefined ? data.folderId : row.folderId,
          thumbnailPngKey:
            data.thumbnailPngKey !== undefined ? data.thumbnailPngKey : row.thumbnailPngKey,
          currentVersion: nextVersion,
          updatedAt: new Date(),
        },
        false
      );
    }

    if (Object.keys(data).length === 0) {
      return publicDiagram(row, false);
    }
    await db.update('tbl_diagram', data, 'id = ? AND organizationId = ?', [
      id,
      organizationId,
    ]);
    return publicDiagram(
      {
        ...row,
        ...data,
        updatedAt: new Date(),
      },
      false
    );
  },

  async duplicate(organizationId: string, userId: string, id: string) {
    const row = await requireDiagram(organizationId, id);
    return this.create(organizationId, userId, {
      title: `${row.title} (Copy)`,
      folderId: row.folderId ?? null,
      content: parseContent(row.contentJson),
    });
  },

  async remove(organizationId: string, id: string) {
    await requireDiagram(organizationId, id, false);
    await db.delete('tbl_diagram', 'id = ? AND organizationId = ?', [id, organizationId]);
    return { ok: true };
  },

  async getThumbnailUrl(organizationId: string, id: string) {
    const row = await requireDiagram(organizationId, id, false);
    const key = row.thumbnailPngKey as string | null;
    if (!key) throw new AppError('No thumbnail', 404);
    const { getSignedDownloadUrl } = await import('../../lib/s3.js');
    const url = await getSignedDownloadUrl(key, undefined, 300);
    return { url };
  },

  async listVersions(organizationId: string, id: string) {
    await requireDiagram(organizationId, id, false);
    const rows = await db.queryAll<any>(
      `SELECT id, version, createdBy, createdAt
         FROM tbl_diagram_version
        WHERE diagramId = ?
        ORDER BY version DESC`,
      [id]
    );
    return rows.map((r) => ({
      id: r.id as string,
      version: Number(r.version),
      createdBy: r.createdBy as string,
      createdAt: r.createdAt,
    }));
  },

  async getVersionContent(
    organizationId: string,
    id: string,
    version: number
  ): Promise<DiagramDocument> {
    await requireDiagram(organizationId, id, false);
    const snap = await db.select(
      'tbl_diagram_version',
      '*',
      'diagramId = ? AND version = ?',
      [id, version]
    );
    if (!snap) throw new AppError('Version not found', 404);
    return parseContent(snap.contentJson);
  },

  async restoreVersion(
    organizationId: string,
    userId: string,
    id: string,
    version: number
  ) {
    await requireDiagram(organizationId, id, false);
    const snap = await db.select(
      'tbl_diagram_version',
      '*',
      'diagramId = ? AND version = ?',
      [id, version]
    );
    if (!snap) throw new AppError('Version not found', 404);
    const content = parseContent(snap.contentJson);
    await this.update(organizationId, userId, id, { content, forceVersion: true });
    return this.get(organizationId, id);
  },

  async listFolders(organizationId: string) {
    const cacheKey = listCacheKey('diagram-folders', organizationId);
    const cached = await cacheGetJson<Record<string, unknown>[]>(cacheKey);
    if (cached) return cached;
    const rows = await db.selectAll(
      'tbl_diagram_folder',
      'id, organizationId, name, createdBy, createdAt, updatedAt',
      'organizationId = ?',
      [organizationId],
      'ORDER BY name ASC'
    );
    await cacheSetJson(cacheKey, rows, 60);
    return rows;
  },

  async createFolder(organizationId: string, userId: string, name: string) {
    void cacheDel(listCacheKey('diagram-folders', organizationId));
    const id = newId();
    await db.insert('tbl_diagram_folder', {
      id,
      organizationId,
      name: name.trim(),
      createdBy: userId,
    });
    const row = await db.select(
      'tbl_diagram_folder',
      '*',
      'id = ? AND organizationId = ?',
      [id, organizationId]
    );
    return row;
  },

  async renameFolder(organizationId: string, id: string, name: string) {
    const row = await db.select(
      'tbl_diagram_folder',
      '*',
      'id = ? AND organizationId = ?',
      [id, organizationId]
    );
    if (!row) throw new AppError('Folder not found', 404);
    await db.update(
      'tbl_diagram_folder',
      { name: name.trim() },
      'id = ? AND organizationId = ?',
      [id, organizationId]
    );
    void cacheDel(listCacheKey('diagram-folders', organizationId));
    return db.select(
      'tbl_diagram_folder',
      '*',
      'id = ? AND organizationId = ?',
      [id, organizationId]
    );
  },

  async deleteFolder(organizationId: string, id: string) {
    const row = await db.select(
      'tbl_diagram_folder',
      '*',
      'id = ? AND organizationId = ?',
      [id, organizationId]
    );
    if (!row) throw new AppError('Folder not found', 404);
    // FK ON DELETE SET NULL clears diagram.folderId; explicit null for clarity.
    await db.execute(
      `UPDATE tbl_diagram SET folderId = NULL WHERE organizationId = ? AND folderId = ?`,
      [organizationId, id]
    );
    await db.delete('tbl_diagram_folder', 'id = ? AND organizationId = ?', [
      id,
      organizationId,
    ]);
    void cacheDel(listCacheKey('diagram-folders', organizationId));
    return { ok: true };
  },

  async createShare(
    organizationId: string,
    userId: string,
    diagramId: string,
    input: { role: 'VIEW' | 'EDIT'; expiresAt?: string | null }
  ) {
    await requireDiagram(organizationId, diagramId, false);
    const id = newId();
    const token = crypto.randomBytes(32).toString('hex');
    await db.insert('tbl_diagram_share', {
      id,
      diagramId,
      token,
      role: input.role || 'VIEW',
      createdBy: userId,
      expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
      revokedAt: null,
    });
    const row = await db.select('tbl_diagram_share', '*', 'id = ?', [id]);
    return publicShare(row);
  },

  async listShares(organizationId: string, diagramId: string) {
    await requireDiagram(organizationId, diagramId, false);
    const rows = await db.queryAll<any>(
      `SELECT s.*
         FROM tbl_diagram_share s
         JOIN tbl_diagram d ON d.id = s.diagramId
        WHERE s.diagramId = ? AND d.organizationId = ?
        ORDER BY s.createdAt DESC`,
      [diagramId, organizationId]
    );
    return rows.map(publicShare);
  },

  async revokeShare(organizationId: string, shareId: string) {
    const row = await db.query<any>(
      `SELECT s.id, s.token
         FROM tbl_diagram_share s
         JOIN tbl_diagram d ON d.id = s.diagramId
        WHERE s.id = ? AND d.organizationId = ?`,
      [shareId, organizationId]
    );
    if (!row) throw new AppError('Share not found', 404);
    await db.update(
      'tbl_diagram_share',
      { revokedAt: new Date() },
      'id = ?',
      [shareId]
    );
    if (row.token) {
      void cacheDel(listCacheKey('diagram-share-valid', String(row.token)));
    }
    return { ok: true };
  },

  /**
   * Lightweight share-token validation for cursor presence polls.
   * Never fetches tbl_diagram.contentJson (LONGTEXT). Cached 30s in Redis.
   */
  async validateShareToken(token: string): Promise<{ diagramId: string; role: 'VIEW' | 'EDIT' }> {
    const cacheKey = listCacheKey('diagram-share-valid', token);
    const cached = await cacheGetJson<{
      diagramId: string;
      role: 'VIEW' | 'EDIT';
      expiresAt: string | null;
      revokedAt: string | null;
    }>(cacheKey);
    if (cached) {
      if (cached.revokedAt) throw new AppError('This share link has been revoked', 410);
      if (cached.expiresAt && new Date(cached.expiresAt).getTime() < Date.now()) {
        throw new AppError('This share link has expired', 410);
      }
      return { diagramId: cached.diagramId, role: cached.role };
    }

    const row = await db.query<any>(
      `SELECT s.diagramId, s.role, s.expiresAt, s.revokedAt
         FROM tbl_diagram_share s
        WHERE s.token = ?
        LIMIT 1`,
      [token]
    );
    if (!row) throw new AppError('Shared diagram not found', 404);
    if (row.revokedAt) throw new AppError('This share link has been revoked', 410);
    if (row.expiresAt && new Date(row.expiresAt).getTime() < Date.now()) {
      throw new AppError('This share link has expired', 410);
    }

    const payload = {
      diagramId: String(row.diagramId),
      role: row.role as 'VIEW' | 'EDIT',
      expiresAt: row.expiresAt ? new Date(row.expiresAt).toISOString() : null,
      revokedAt: row.revokedAt ? new Date(row.revokedAt).toISOString() : null,
    };
    void cacheSetJson(cacheKey, payload, SHARE_VALID_CACHE_TTL_S);
    return { diagramId: payload.diagramId, role: payload.role };
  },

  async getByShareToken(token: string) {
    const row = await db.query<any>(
      `SELECT s.id AS shareId, s.token, s.role, s.expiresAt, s.revokedAt,
              d.id, d.organizationId, d.folderId, d.title, d.contentJson,
              d.currentVersion, d.createdBy, d.createdAt, d.updatedAt, d.thumbnailPngKey
         FROM tbl_diagram_share s
         JOIN tbl_diagram d ON d.id = s.diagramId
        WHERE s.token = ?`,
      [token]
    );
    if (!row) throw new AppError('Shared diagram not found', 404);
    if (row.revokedAt) throw new AppError('This share link has been revoked', 410);
    if (row.expiresAt && new Date(row.expiresAt).getTime() < Date.now()) {
      throw new AppError('This share link has expired', 410);
    }
    return {
      diagram: publicDiagram(row, true, { omitOrg: true }),
      share: {
        role: row.role as 'VIEW' | 'EDIT',
        token: row.token as string,
      },
    };
  },

  async updateByShareToken(
    token: string,
    input: { content: DiagramDocument; title?: string; forceVersion?: boolean }
  ) {
    const row = await db.query<any>(
      `SELECT s.id AS shareId, s.token, s.role, s.expiresAt, s.revokedAt, s.createdBy,
              d.id, d.organizationId, d.folderId, d.title, d.currentVersion,
              d.createdBy AS diagramCreatedBy, d.createdAt, d.thumbnailPngKey
         FROM tbl_diagram_share s
         JOIN tbl_diagram d ON d.id = s.diagramId
        WHERE s.token = ?`,
      [token]
    );
    if (!row) throw new AppError('Shared diagram not found', 404);
    if (row.revokedAt) throw new AppError('This share link has been revoked', 410);
    if (row.expiresAt && new Date(row.expiresAt).getTime() < Date.now()) {
      throw new AppError('This share link has expired', 410);
    }
    if (row.role !== 'EDIT') {
      throw new AppError('This share link is view-only', 403);
    }

    const expectedVersion = Number(row.currentVersion || 1);
    const nextVersion = expectedVersion + 1;
    const contentJson = JSON.stringify(input.content);
    const data: Record<string, unknown> = {
      contentJson,
      currentVersion: nextVersion,
    };
    if (input.title !== undefined) data.title = input.title.trim();

    const result = await db.update(
      'tbl_diagram',
      data,
      'id = ? AND currentVersion = ?',
      [row.id, expectedVersion]
    );
    if (result.affected_rows === 0) {
      throw new AppError('Diagram was updated elsewhere. Reload and try again.', 409);
    }
    await insertVersion(row.id, nextVersion, contentJson, row.createdBy, {
      force: input.forceVersion,
    });
    return publicDiagram(
      {
        id: row.id,
        organizationId: row.organizationId,
        folderId: row.folderId,
        title: data.title ?? row.title,
        currentVersion: nextVersion,
        createdBy: row.diagramCreatedBy,
        createdAt: row.createdAt,
        updatedAt: new Date(),
        thumbnailPngKey: row.thumbnailPngKey,
      },
      false,
      { omitOrg: true }
    );
  },
};
