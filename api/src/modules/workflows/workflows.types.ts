import { z } from 'zod';

const stepSchema = z.object({
  tool: z.string().min(1),
  options: z.record(z.any()).optional().default({}),
});

export const createWorkflowSchema = z.object({
  body: z.object({
    name: z.string().min(1).max(120),
    steps: z.array(stepSchema).min(1).max(12),
  }),
});

export const updateWorkflowSchema = z.object({
  body: z.object({
    name: z.string().min(1).max(120).optional(),
    steps: z.array(stepSchema).min(1).max(12).optional(),
  }),
});

export const runWorkflowSchema = z.object({
  body: z.object({
    inputFiles: z.array(z.string().min(1)).min(1),
  }),
});

export type CreateWorkflowInput = z.infer<typeof createWorkflowSchema>['body'];
export type UpdateWorkflowInput = z.infer<typeof updateWorkflowSchema>['body'];
export type RunWorkflowInput = z.infer<typeof runWorkflowSchema>['body'];
