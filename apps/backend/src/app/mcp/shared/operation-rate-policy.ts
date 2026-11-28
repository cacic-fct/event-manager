import type { RateLimitPolicy } from '../../rate-limit/rate-limit.policies';

export function mcpOperationRatePolicy(
  surface: string,
  operation: string,
  attempts: number,
  windowSeconds: number,
): RateLimitPolicy {
  return {
    name: `mcp-${surface}-${operation}`,
    windowMs: windowSeconds * 1000,
    freeAttempts: attempts,
    maxAttempts: attempts,
    baseCooldownMs: windowSeconds * 1000,
    maxCooldownMs: windowSeconds * 1000,
  };
}
