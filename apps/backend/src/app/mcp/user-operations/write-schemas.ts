import { z } from 'zod';
import { mcpReviewTokenSchemaPattern } from '../shared/review-token';

export const userMcpSettingsSchema = z.strictObject({
  mode: z.enum(['DISABLED', 'REVIEW', 'AUTHORIZED']),
  operationModes: z
    .record(z.string().max(150), z.enum(['REVIEW', 'AUTHORIZED']))
    .refine((value) => Object.keys(value).length <= 100),
  expectedVersion: z.number().int().min(0),
  responsibilityAcknowledged: z.boolean(),
});
export const userMcpReviewSchema = z.strictObject({ expectedFingerprint: z.string().regex(/^[a-f0-9]{64}$/) });
export const userMcpPreviewSchema = userMcpReviewSchema.extend({
  proposalId: z.uuid(),
  operation: z.string().max(150),
  token: z.string().regex(mcpReviewTokenSchemaPattern),
});
export const userMcpDecisionSchema = userMcpReviewSchema.extend({
  decision: z.enum(['APPROVE', 'REJECT']),
  review: userMcpPreviewSchema.optional(),
});
