CREATE TABLE "mcp_user_settings" (
  "userId" TEXT NOT NULL PRIMARY KEY,
  "mode" TEXT NOT NULL DEFAULT 'DISABLED',
  "operationModes" JSONB NOT NULL DEFAULT '{}',
  "version" INTEGER NOT NULL DEFAULT 0,
  "responsibilityAcknowledgedAt" TIMESTAMP(3),
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "mcp_user_settings_mode_check" CHECK ("mode" IN ('DISABLED', 'REVIEW', 'AUTHORIZED'))
);
CREATE TABLE "mcp_user_commands" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "userId" TEXT NOT NULL REFERENCES "mcp_user_settings"("userId") ON DELETE CASCADE ON UPDATE CASCADE,
  "resource" TEXT NOT NULL,
  "clientId" TEXT NOT NULL,
  "consentVersion" INTEGER NOT NULL,
  "operation" TEXT NOT NULL,
  "payload" TEXT NOT NULL,
  "fingerprint" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "state" TEXT NOT NULL DEFAULT 'PENDING',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "decidedAt" TIMESTAMP(3),
  CONSTRAINT "mcp_user_commands_state_check" CHECK ("state" IN ('PENDING','APPLYING','APPLIED','REJECTED','UNCERTAIN'))
);
CREATE UNIQUE INDEX "mcp_user_commands_userId_resource_clientId_idempotencyKey_key" ON "mcp_user_commands"("userId", "resource", "clientId", "idempotencyKey");
CREATE INDEX "mcp_user_commands_userId_createdAt_id_idx" ON "mcp_user_commands"("userId", "createdAt", "id");
CREATE INDEX "mcp_user_commands_state_decidedAt_idx" ON "mcp_user_commands"("state", "decidedAt");
CREATE INDEX "mcp_user_commands_expiresAt_idx" ON "mcp_user_commands"("expiresAt");
