import { Logger, type OnModuleDestroy, type Provider } from '@nestjs/common';
import Redis, { type RedisOptions } from 'ioredis';
import { getRedisConnectionOptions } from '../weather/redis-connection';
import { InMemoryRedisClient } from './in-memory-redis-client';

export class ManagedRedisClient extends Redis implements OnModuleDestroy {
  private readonly logger = new Logger(ManagedRedisClient.name);

  constructor(options: RedisOptions = getRedisConnectionOptions()) {
    super(options);
    this.on('error', (error: Error) => {
      this.logger.warn(`Redis connection error: ${error.message}`);
    });
  }

  onModuleDestroy(): void {
    this.disconnect();
  }
}

export const redisProvider: Provider<Redis> = {
  provide: Redis,
  useFactory: () =>
    process.env.BACKEND_E2E_IN_MEMORY_INFRA === 'true'
      ? (new InMemoryRedisClient() as unknown as Redis)
      : new ManagedRedisClient(),
};

export const REALTIME_REDIS = Symbol('REALTIME_REDIS');

export const realtimeRedisProvider: Provider<Redis> = {
  provide: REALTIME_REDIS,
  inject: [Redis],
  useFactory: (redis: Redis) =>
    process.env.BACKEND_E2E_IN_MEMORY_INFRA === 'true'
      ? redis
      : new ManagedRedisClient({
          ...getRedisConnectionOptions(),
          commandTimeout: 1500,
          enableOfflineQueue: false,
          autoResendUnfulfilledCommands: false,
          maxRetriesPerRequest: 0,
        }),
};
