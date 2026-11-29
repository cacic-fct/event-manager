# MCP backend guide

- Reuse `shared/` for the stateless HTTP transport, OAuth resource admission, account eligibility, browser review session checks, signed previews, and fixed GraphQL operations. Each MCP surface owns its routes, audience, OAuth scopes, client allowlist, operation catalog, delegations, authorization and approval policy.
- Build GraphQL operations from server-owned field names and projections. Validate request arguments with `parseMcpGraphqlArguments` before applying policy or passing values to `executeMcpGraphqlOperation`. Reuse the owning GraphQL resolver or domain service, with its usual authorization, ownership, visibility and eligibility checks.
- The admin GraphQL bridge runs with a request-bound internal principal and the admin read/apply context. Keep that context scoped to the admin bridge. Treat a user-facing operation's allowed arguments and result fields as its own contract.
- Review sessions authenticate the human. The calling surface authorizes the proposed change and its targets. Bind signed previews to a purpose unique to the surface and workflow, plus the authenticated actor, proposal identity and reviewed values.
- Run `bunx nx test backend --runInBand --testPathPatterns=mcp` and `bunx nx lint backend`. Run `bunx nx run backend:test-mcp-postgres` when changes touch command application or persistence boundaries.

## User surface

- `user-operations/` owns `/api/mcp/user`, its exact resource audience, `mcp:user:read` / `mcp:user:write`, client allowlist and explicit public/user operation catalogs. Automatic OAuth uses exact configured HTTPS client metadata IDs and the dedicated Keycloak policy. A single static OAuth client can also be configured. Anonymous requests may call public tools; authenticated personal tools never accept an arbitrary owner. Public tools select anonymous audience even with OAuth.
- Reuse `shared/read-context.ts` for user read-only execution, internal request identity, database protection and side-effect-free current-user resolution. Never enter `adminMcpExecution` for a user tool. Reuse owning resolvers/services and the shared GraphQL preparation/transport helpers.
- Every operation needs an explicit independent quota and rationale. Charge it before streaming the MCP response. Keep the source/schema/HTTP coverage tests current; session/credential/static/M2M/admin routes require an explicit classification rather than silent omission.
- Keep connection key issuance on the authenticated application route, with exact app-origin validation. Bind keys to the issuing session and MCP resource, store only their digests, and recheck the current session and account before each personal call. Never expose connection management as an MCP tool.
- Do not return bearer credentials, raw claims or offline collector write credentials from tools. Keep files and large responses bounded, short lived and identity bound. Rendering a public certificate preview is the existing public workflow, not permission for a domain write.
- Shared PDF verification and certificate archive services serve both HTTP and MCP. Keep their concurrency, cancellation, ownership and resource limits intact. Run their owning regression suites when changing them.
- Run `bunx nx run backend:test-mcp-read-delivery` for Redis delivery or quota changes, and the disposable PostgreSQL suite for shared read-only database changes. See [MCP pessoal](../../../../../docs/docs-backend/MCP%20pessoal.md) for setup and protocol behavior.

## Personal writes

- Keep every personal GraphQL mutation and HTTP domain write in the explicit write catalog or a justified administrative/protocol/M2M classification. Update source and actual-schema coverage when adding handlers.
- Only browser-authenticated settings may grant write consent, with an optimistic version and explicit acknowledgement for global or per-operation automatic authorization. DISABLED is an absolute ceiling. An MCP token cannot configure consent or approve a proposal.
- Personal execution uses `userMcpWriteExecution`, never `adminMcpExecution`. Reuse the shared transactional audit and Prisma protections without inheriting administrative scope or delegation authority.
- Bind commands to the account, resource, client, consent version, immutable encrypted arguments and reviewed snapshot. Keep idempotency stable; ambiguous writes must become UNCERTAIN without replay. Execution and recovery share the per-user PostgreSQL advisory lock.
- Preserve owning resolver/service checks and recheck consent and reviewed values at the domain transaction boundary. File payloads must remain owner/client-bound and hash-checked, including human inspection and approval.
- Include personal consent/decision metadata in LGPD exports; exclude encrypted payloads, snapshots, fingerprints and idempotency keys. Deleting consent must cascade commands and never restore it automatically.
