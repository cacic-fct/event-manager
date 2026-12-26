const { NxAppWebpackPlugin } = require('@nx/webpack/app-plugin');
const { join } = require('path');
const { DefinePlugin } = require('webpack');

module.exports = {
  output: {
    path: join(__dirname, '../../dist/apps/backend'),
    clean: true,
    ...(process.env.NODE_ENV !== 'production' && {
      devtoolModuleFilenameTemplate: '[absolute-resource-path]',
    }),
  },
  plugins: [
    // Asset paths in the bundled server are relative to its emitted chunks.
    new DefinePlugin({ 'import.meta.dirname': '__dirname' }),
    new NxAppWebpackPlugin({
      target: 'node',
      compiler: 'tsc',
      main: './src/main.ts',
      tsConfig: './tsconfig.app.json',
      assets: [
        './src/assets',
        {
          glob: 'sports-match-overlay.css',
          input: './src/app/sports/overlays',
          output: '.',
        },
        {
          glob: '**/*',
          input: '../../certificate-templates',
          output: 'certificate-templates',
        },
      ],
      optimization: false,
      outputHashing: 'none',
      generatePackageJson: true,
      // Certificate assets, migration tooling and compiler helpers load outside the import graph.
      runtimeDependencies: ['@fontsource-variable/inter', 'dotenv', 'prisma', 'tslib'],
      sourceMap: true,
    }),
  ],
};
