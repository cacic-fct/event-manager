import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';
import { USER_MCP_HTTP_WRITE_EXCLUSIONS } from './write-coverage';
import { USER_MCP_REST_WRITES } from './write-rest-catalog';

it('classifies every HTTP write with actual personal equivalents and no silent exclusions', () => {
  const found: string[] = [];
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
          if (!ts.isMethodDeclaration(method)) continue;
          if (!(ts.getDecorators(method) ?? []).some((item) => /^@(Post|Patch|Put|Delete)\(/.test(item.getText())))
            continue;
          found.push(`${node.name?.text}.${method.name.getText()}`);
        }
      }
    }
  };
  inspect(resolve(process.cwd(), 'src/app'));
  expect(found.sort()).toEqual(
    [...USER_MCP_REST_WRITES.map((item) => item.source), ...Object.keys(USER_MCP_HTTP_WRITE_EXCLUSIONS)].sort(),
  );
  expect(new Set(found).size).toBe(found.length);
});
