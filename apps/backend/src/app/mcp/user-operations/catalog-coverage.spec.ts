import { USER_MCP_HTTP_READ_EQUIVALENTS, USER_MCP_HTTP_READ_EXCLUSIONS } from './rest-coverage';
import { USER_MCP_LABELS } from './labels';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';
import { USER_MCP_OPERATIONS } from './catalog';
import { USER_MCP_REST_OPERATIONS } from './rest-catalog';

const additionalUserFields = new Set([
  'downloadCurrentUserCertificate',
  'downloadCurrentUserEventSubscriberList',
  'me',
  'eventsByMajorEventId',
  'editableEventMaterials',
  'eventCollectorInformation',
  'lecturerEventForms',
  'lecturerEventFormResults',
  'ticketTransfer',
]);
const administrativeFields = new Set(['currentUserAdminCalendarFeedSettings']);

function decorators(node: ts.ClassDeclaration | ts.MethodDeclaration): string[] {
  return (ts.getDecorators(node) ?? []).map((item) => item.getText());
}

function fieldName(method: ts.MethodDeclaration, expression: ts.CallExpression): string {
  const options = expression.arguments[1];
  if (options && ts.isObjectLiteralExpression(options)) {
    const name = options.properties.find((item) => item.name?.getText() === 'name');
    if (name && ts.isPropertyAssignment(name) && ts.isStringLiteral(name.initializer)) return name.initializer.text;
  }
  return method.name.getText();
}

describe('user MCP operation inventory', () => {
  it('covers every public operation and every user read in the backend source', () => {
    const required = new Set<string>();
    const inspect = (directory: string) => {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const path = resolve(directory, entry.name);
        if (entry.isDirectory()) {
          inspect(path);
          continue;
        }
        if (!entry.name.endsWith('resolver.ts')) continue;
        const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
        const visit = (node: ts.Node) => {
          if (ts.isClassDeclaration(node)) {
            const classPublic = decorators(node).some((item) => item === '@Public()');
            for (const method of node.members) {
              if (!ts.isMethodDeclaration(method)) continue;
              const methodPublic = classPublic || decorators(method).some((item) => item === '@Public()');
              for (const decorator of ts.getDecorators(method) ?? []) {
                const expression = decorator.expression;
                if (!ts.isCallExpression(expression)) continue;
                const kind = expression.expression.getText();
                if (!['Query', 'Mutation'].includes(kind)) continue;
                const name = fieldName(method, expression);
                const userRead =
                  kind === 'Query' &&
                  (/^(currentUser|my[A-Z]|public[A-Z])/.test(name) || additionalUserFields.has(name));
                if ((methodPublic || userRead) && !administrativeFields.has(name)) required.add(name);
              }
            }
          }
          ts.forEachChild(node, visit);
        };
        visit(source);
      }
    };
    inspect(resolve(process.cwd(), 'src/app'));
    expect([...required].sort()).toEqual(USER_MCP_OPERATIONS.map((item) => item.field).sort());
  });

  it('requires an independent reviewed quota for every operation and excludes credentials from projections', () => {
    const all = [...USER_MCP_OPERATIONS, ...USER_MCP_REST_OPERATIONS];
    expect(new Set(all.map((item) => item.field)).size).toBe(all.length);
    expect(new Set(all.map((item) => item.policy.name)).size).toBe(all.length);
    for (const item of all) {
      expect(USER_MCP_LABELS[item.field]).toBeDefined();
      expect(item.policy.maxAttempts).toBeGreaterThan(0);
      expect(item.policy.windowMs).toBeGreaterThan(0);
      expect(item.rateLimitReason.length).toBeGreaterThan(20);
    }
    for (const item of USER_MCP_OPERATIONS) {
      expect(item.selection).not.toMatch(
        /\b(token|claims|feedPath|aztecPayload|offlineCollectorCredential|scannerCode)\b/,
      );
    }
  });
});

describe('user MCP HTTP read inventory', () => {
  it('classifies every HTTP read and maps domain reads and live views to usable MCP operations', () => {
    const operations = new Set([...USER_MCP_OPERATIONS, ...USER_MCP_REST_OPERATIONS].map((item) => item.field));
    const found = new Set<string>();
    const inspect = (directory: string) => {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const path = resolve(directory, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== 'mcp') inspect(path);
          continue;
        }
        if (!entry.name.endsWith('controller.ts')) continue;
        const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
        for (const node of source.statements) {
          if (!ts.isClassDeclaration(node)) continue;
          for (const method of node.members) {
            if (!ts.isMethodDeclaration(method) || !decorators(method).some((item) => /^@(Get|Sse)\(/.test(item)))
              continue;
            const key = `${node.name?.text}.${method.name.getText()}`;
            found.add(key);
            expect({
              key,
              reviewed: !!USER_MCP_HTTP_READ_EQUIVALENTS[key] || !!USER_MCP_HTTP_READ_EXCLUSIONS[key],
            }).toEqual({ key, reviewed: true });
            for (const field of USER_MCP_HTTP_READ_EQUIVALENTS[key] ?? []) expect(operations.has(field)).toBe(true);
          }
        }
      }
    };
    inspect(resolve(process.cwd(), 'src/app'));
    expect([...found].sort()).toEqual(
      [...Object.keys(USER_MCP_HTTP_READ_EQUIVALENTS), ...Object.keys(USER_MCP_HTTP_READ_EXCLUSIONS)].sort(),
    );
  });
});
