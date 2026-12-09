import crypto from 'crypto';
import { db } from '../../lib/mysql';
import { AppError } from '../../middleware/errorHandler.middleware';
import { jobsService } from '../jobs/jobs.service';
import type { CreateWorkflowInput, RunWorkflowInput, UpdateWorkflowInput } from './workflows.types';

function parseSteps(raw: unknown) {
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw);
    } catch {
      return [];
    }
  }
  return raw;
}

export const workflowsService = {
  async list(userId: string) {
    const rows = await db.selectAll(
      'tbl_pdf_workflow',
      'id, name, stepsJson, createdAt, updatedAt',
      'userId = ? ORDER BY updatedAt DESC',
      [userId]
    );
    return (rows || []).map((r: any) => ({
      id: r.id,
      name: r.name,
      steps: parseSteps(r.stepsJson),
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    }));
  },

  async create(userId: string, input: CreateWorkflowInput) {
    const id = crypto.randomUUID();
    await db.insert('tbl_pdf_workflow', {
      id,
      userId,
      name: input.name.trim(),
      stepsJson: JSON.stringify(input.steps),
    });
    return { id, name: input.name.trim(), steps: input.steps };
  },

  async update(userId: string, id: string, input: UpdateWorkflowInput) {
    const row = await db.select('tbl_pdf_workflow', '*', 'id = ? AND userId = ?', [id, userId]);
    if (!row) throw new AppError('Workflow not found', 404);
    const name = input.name?.trim() || row.name;
    const steps = input.steps || parseSteps(row.stepsJson);
    await db.execute(`UPDATE tbl_pdf_workflow SET name = ?, stepsJson = ? WHERE id = ? AND userId = ?`, [
      name,
      JSON.stringify(steps),
      id,
      userId,
    ]);
    return { id, name, steps };
  },

  async remove(userId: string, id: string) {
    const row = await db.select('tbl_pdf_workflow', 'id', 'id = ? AND userId = ?', [id, userId]);
    if (!row) throw new AppError('Workflow not found', 404);
    await db.execute(`DELETE FROM tbl_pdf_workflow WHERE id = ? AND userId = ?`, [id, userId]);
    return { ok: true };
  },

  async run(
    userId: string,
    id: string,
    input: RunWorkflowInput,
    ctx: { plan?: any; organizationId?: string | null; storageBindingId?: string | null } = {}
  ) {
    const row = await db.select('tbl_pdf_workflow', '*', 'id = ? AND userId = ?', [id, userId]);
    if (!row) throw new AppError('Workflow not found', 404);
    const steps = parseSteps(row.stepsJson);
    if (!Array.isArray(steps) || !steps.length) {
      throw new AppError('Workflow has no steps', 400);
    }

    const job = await jobsService.createJob(
      userId,
      {
        tool: 'workflow',
        inputFiles: input.inputFiles,
        options: { steps },
      },
      ctx
    );
    return { job, workflowId: id };
  },
};
