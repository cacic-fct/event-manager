import { Inject, Injectable, type MessageEvent } from '@nestjs/common';
import { createHmac, createHash } from 'node:crypto';
import Redis from 'ioredis';
import { REALTIME_REDIS } from '../redis/redis.provider';
import { Observable } from 'rxjs';

const REPLAY_TTL_SECONDS = 15 * 60;
const MAX_REPLAY_EVENTS = 512;
const GENERATION_DURATION_MS = 6 * 60 * 60 * 1000;
const SSE_REPLAY_DATA_ENCODING = 'json-v1';

type StoredDataEncoding = typeof SSE_REPLAY_DATA_ENCODING | 'text-v1';

const SSE_REPLAY_PUBLISH_SCRIPT = `
-- sse-replay-publish
local latest = redis.call('LINDEX', KEYS[1], 0)
if latest then
  local parsed, previous = pcall(cjson.decode, latest)
  if parsed and type(previous) == 'table' and previous.fingerprint == ARGV[1] then
    return latest
  end
end

local sequence = redis.call('INCR', KEYS[2])
local event = cjson.decode(ARGV[2])
event.id = ARGV[3] .. tostring(sequence)
event.fingerprint = ARGV[1]
local stored = cjson.encode(event)

redis.call('LPUSH', KEYS[1], stored)
redis.call('LTRIM', KEYS[1], 0, tonumber(ARGV[4]) - 1)
redis.call('EXPIRE', KEYS[1], tonumber(ARGV[5]))
redis.call('EXPIRE', KEYS[2], tonumber(ARGV[5]))
return stored
`;

interface StoredSseEvent {
  id: string;
  type?: string;
  retry?: number;
  data: string | object;
  dataEncoding?: StoredDataEncoding;
  fingerprint: string;
}

@Injectable()
export class SseReplayService {
  private readonly cursorSecret = this.readCursorSecret();

  constructor(@Inject(REALTIME_REDIS) private readonly redis: Redis) {}

  scope(channel: string, ...parts: readonly (string | undefined | null)[]): string {
    const material = JSON.stringify([channel, ...parts.map((part) => part ?? '')]);
    const digest = createHmac('sha256', this.cursorSecret).update(material).digest('base64url').slice(0, 22);

    return `${channel}:${digest}`;
  }

  replay(scope: string, lastEventId: string | undefined, source: Observable<MessageEvent>): Observable<MessageEvent> {
    return new Observable<MessageEvent>((subscriber) => {
      let lastDeliveredId = lastEventId;
      let replayFinished = false;
      let sourceCompleted = false;
      const buffered: MessageEvent[] = [];
      const pendingPublishes = new Set<Promise<void>>();

      const deliver = (event: MessageEvent) => {
        if (event.id === lastDeliveredId) {
          return;
        }

        lastDeliveredId = event.id;
        subscriber.next(event);
      };

      const completeWhenReady = () => {
        if (sourceCompleted && replayFinished && pendingPublishes.size === 0) {
          subscriber.complete();
        }
      };

      const sourceSubscription = source.subscribe({
        next: (event) => {
          if (this.isHeartbeat(event)) {
            subscriber.next(event);
            return;
          }

          const recorded =
            event.id && this.isCursorForScope(event.id, scope)
              ? Promise.resolve(event)
              : this.publish(scope, event).then((stored) => this.toMessageEvent(stored));
          const publication = recorded
            .then((stored) => {
              if (replayFinished) {
                deliver(stored);
              } else {
                buffered.push(stored);
              }
            })
            .catch(() => subscriber.next(event));
          pendingPublishes.add(publication);
          void publication.finally(() => {
            pendingPublishes.delete(publication);
            completeWhenReady();
          });
        },
        error: (error: unknown) => subscriber.error(error),
        complete: () => {
          sourceCompleted = true;
          completeWhenReady();
        },
      });

      void this.readReplay(scope, lastEventId)
        .then((events) => {
          for (const event of events) {
            deliver(this.toMessageEvent(event));
          }
          replayFinished = true;

          for (const event of buffered) {
            deliver(event);
          }
          completeWhenReady();
        })
        .catch((error: unknown) => subscriber.error(error));

      return () => {
        sourceSubscription.unsubscribe();
      };
    });
  }

  async record(scope: string, event: MessageEvent): Promise<MessageEvent> {
    return this.toMessageEvent(await this.publish(scope, event));
  }

  private async publish(scope: string, event: MessageEvent): Promise<StoredSseEvent> {
    const fingerprint = this.fingerprint(event);
    const serializedData = this.serializeData(event.data);
    const key = this.eventsKey(scope);
    const generation = Math.floor(Date.now() / GENERATION_DURATION_MS).toString(36);
    const stored = await this.redis.eval(
      SSE_REPLAY_PUBLISH_SCRIPT,
      2,
      key,
      this.sequenceKey(scope, generation),
      fingerprint,
      JSON.stringify({
        data: serializedData.data,
        dataEncoding: serializedData.dataEncoding,
        type: event.type,
        retry: event.retry ?? 3_000,
      }),
      `sse1.${this.scopeTag(scope)}.${generation}.`,
      MAX_REPLAY_EVENTS.toString(),
      REPLAY_TTL_SECONDS.toString(),
    );
    const parsed = typeof stored === 'string' ? this.parseStoredEvent(stored) : null;
    if (!parsed) {
      throw new Error('Unexpected Redis SSE replay response.');
    }

    return parsed;
  }

  private async readReplay(scope: string, lastEventId: string | undefined): Promise<StoredSseEvent[]> {
    const rawEvents = await this.redis.lrange(this.eventsKey(scope), 0, -1);
    const events = rawEvents
      .map((event) => this.parseStoredEvent(event))
      .filter((event): event is StoredSseEvent => event !== null)
      .reverse();

    if (events.length === 0) {
      return [];
    }

    const latest = events[events.length - 1];

    if (!lastEventId) {
      return [latest];
    }

    if (!this.isCursorForScope(lastEventId, scope)) {
      return [latest];
    }

    const cursorIndex = events.findIndex((event) => event.id === lastEventId);
    return cursorIndex === -1 ? [latest] : events.slice(cursorIndex + 1);
  }

  private toMessageEvent(event: StoredSseEvent): MessageEvent {
    return {
      id: event.id,
      data: this.deserializeData(event),
      type: event.type,
      retry: event.retry,
    };
  }

  private fingerprint(event: MessageEvent): string {
    return createHash('sha256')
      .update(
        JSON.stringify({
          data: event.data,
          dataEncoding: SSE_REPLAY_DATA_ENCODING,
          type: event.type,
          retry: event.retry ?? 3_000,
        }),
      )
      .digest('base64url');
  }

  private serializeData(data: MessageEvent['data']): {
    data: string;
    dataEncoding: StoredDataEncoding;
  } {
    if (typeof data === 'string') {
      return { data, dataEncoding: 'text-v1' };
    }

    return {
      data: JSON.stringify(data) ?? 'null',
      dataEncoding: SSE_REPLAY_DATA_ENCODING,
    };
  }

  private deserializeData(event: StoredSseEvent): string | object {
    if (event.dataEncoding !== SSE_REPLAY_DATA_ENCODING || typeof event.data !== 'string') {
      return event.data;
    }

    try {
      const parsed = JSON.parse(event.data) as unknown;
      return parsed !== null && typeof parsed === 'object' ? parsed : event.data;
    } catch {
      return event.data;
    }
  }

  private isHeartbeat(event: MessageEvent): boolean {
    return (
      typeof event.data === 'object' && event.data !== null && 'type' in event.data && event.data.type === 'heartbeat'
    );
  }

  private readCursorSecret(): string {
    const configuredSecret = process.env.SSE_REPLAY_CURSOR_SECRET?.trim();
    if (configuredSecret) {
      return configuredSecret;
    }

    if (process.env.NODE_ENV === 'production') {
      throw new Error('SSE_REPLAY_CURSOR_SECRET is required in production.');
    }

    return 'local-development-sse-replay-secret';
  }

  private parseStoredEvent(value: string): StoredSseEvent | null {
    try {
      const event = JSON.parse(value) as StoredSseEvent;
      return typeof event.id === 'string' && typeof event.fingerprint === 'string' ? event : null;
    } catch {
      return null;
    }
  }

  private isCursorForScope(cursor: string, scope: string): boolean {
    return new RegExp(`^sse1\\.${this.scopeTag(scope)}\\.[0-9a-z]+\\.[0-9a-z]+$`).test(cursor);
  }

  private eventsKey(scope: string): string {
    return `sse-replay:v1:${scope}:events`;
  }

  private sequenceKey(scope: string, generation: string): string {
    return `sse-replay:v1:${scope}:sequence:${generation}`;
  }

  private scopeTag(scope: string): string {
    return scope.slice(scope.lastIndexOf(':') + 1);
  }
}
