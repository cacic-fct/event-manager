import backend from './jest.config.mts';

export default {
  ...backend,
  displayName: 'mcp-redis',
  testMatch: ['<rootDir>/src/app/mcp/shared/read-delivery.redis.spec.ts'],
  testPathIgnorePatterns: ['/node_modules/'],
  collectCoverage: false,
};
