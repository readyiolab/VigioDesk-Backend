import { z } from 'zod';
import { SUPPORTED_TOOLS } from '../../../../shared/constants';

export const createJobSchema = z.object({
  body: z.object({
    tool: z.enum(SUPPORTED_TOOLS as [string, ...string[]], {
      errorMap: () => ({ message: `Invalid tool name. Must be one of: ${SUPPORTED_TOOLS.join(', ')}` }),
    }),
    inputFiles: z
      .array(z.string().min(1, 'File key cannot be empty'))
      .default([]),
    options: z.record(z.any()).default({}),
  }),
});

export const detectFormFieldsSchema = z.object({
  body: z.object({
    fileKey: z.string().min(1),
  }),
});

export type CreateJobInput = z.infer<typeof createJobSchema>['body'];
export type DetectFormFieldsInput = z.infer<typeof detectFormFieldsSchema>['body'];
