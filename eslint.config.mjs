import nx from '@nx/eslint-plugin';

export default [
  ...nx.configs['flat/base'],
  ...nx.configs['flat/typescript'],
  ...nx.configs['flat/javascript'],
  {
    ignores: ['**/dist', '**/out-tsc', 'docs/.docusaurus', 'docs/build', '**/mockServiceWorker.js'],
  },
  {
    files: ['**/*.ts', '**/*.tsx', '**/*.js', '**/*.jsx'],
    rules: {
      '@nx/enforce-module-boundaries': [
        'error',
        {
          enforceBuildableLibDependency: true,
          allow: [
            '^.*/eslint(\\.base)?\\.config\\.[cm]?[jt]s$',
            '^@cacic-fct/backend/http-app$',
            '^@cacic-fct/backend/ticketing-testing$',
            '^@cacic-fct/admin/testing$',
            // Storybook configuration shares repository-level discovery tooling.
            '^\\.\\./\\.\\./\\.\\./tools/storybook-library-stories\\.mjs$',
          ],
          depConstraints: [
            {
              sourceTag: 'scope:shared',
              onlyDependOnLibsWithTags: ['scope:shared'],
            },
            {
              sourceTag: 'scope:backend',
              onlyDependOnLibsWithTags: ['scope:shared', 'scope:backend'],
            },
            {
              sourceTag: 'scope:admin',
              onlyDependOnLibsWithTags: ['scope:shared', 'scope:admin'],
            },
            {
              sourceTag: 'scope:public',
              onlyDependOnLibsWithTags: ['scope:shared', 'scope:public'],
            },
            {
              sourceTag: 'scope:e2e',
              onlyDependOnLibsWithTags: ['scope:shared', 'scope:admin', 'scope:public', 'scope:backend'],
            },
          ],
        },
      ],
    },
  },
  {
    files: ['**/*.ts', '**/*.tsx', '**/*.cts', '**/*.mts', '**/*.js', '**/*.jsx', '**/*.cjs', '**/*.mjs'],
    // Override or add rules here
    rules: {},
  },
];

export const angularConfig = [
  ...nx.configs['flat/angular'],
  ...nx.configs['flat/angular-template'],
  {
    files: ['**/*.ts'],
    rules: {
      '@angular-eslint/prefer-host-metadata-property': 'error',
      '@angular-eslint/prefer-output-emitter-ref': 'error',
      '@angular-eslint/prefer-service-decorator': 'error',
      '@angular-eslint/prefer-signals': ['error', { preferReadonlySignalProperties: false, preferQuerySignals: false }],
      'no-restricted-syntax': [
        'error',
        {
          selector:
            'Decorator CallExpression[callee.name=/^(Component|Directive|Pipe)$/] > ObjectExpression.arguments > Property[key.name="standalone"][value.value=true]',
          message: 'Omit standalone: true. Angular uses standalone declarations by default.',
        },
        {
          selector:
            'Decorator CallExpression[callee.name="Component"] > ObjectExpression.arguments > Property[key.name="changeDetection"][value.object.name="ChangeDetectionStrategy"][value.property.name="OnPush"]',
          message: 'Omit changeDetection: ChangeDetectionStrategy.OnPush. Angular uses OnPush by default.',
        },
      ],
    },
  },
  {
    files: ['**/*.html'],
    rules: {
      '@angular-eslint/template/prefer-class-binding': 'error',
      '@angular-eslint/template/prefer-style-binding': 'error',
    },
  },
];
