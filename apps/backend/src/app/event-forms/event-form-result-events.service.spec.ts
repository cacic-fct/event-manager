import { RealtimeInvalidationService } from '../realtime/realtime-invalidation.service';
import { EventFormResultEventsService } from './event-form-result-events.service';
const { jest } = import.meta;

describe('EventFormResultEventsService', () => {
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(new Date('2026-07-01T12:00:00.000Z'));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('emits result delta events once per form id', async () => {
    const replay = {
      scope: jest.fn((channel: string, formId: string) => `${channel}:${formId}`),
      record: jest.fn((_scope: string, event: unknown) => Promise.resolve(event)),
    };
    const realtime = new RealtimeInvalidationService({} as never, replay as never);
    const service = new EventFormResultEventsService(realtime);
    const events: unknown[] = [];
    const subscription = service.watchResults('form-1').subscribe((event) => events.push(event));

    await service.emitResultsDeltas(['form-1', 'form-1', 'form-2']);

    expect(events).toEqual([
      {
        type: 'message',
        retry: 3000,
        data: {
          formId: 'form-1',
          updatedAt: '2026-07-01T12:00:00.000Z',
        },
      },
    ]);
    expect(replay.record).toHaveBeenCalledTimes(2);
    expect(replay.record).toHaveBeenNthCalledWith(
      1,
      'event-form-results:form-1',
      expect.objectContaining({ data: expect.objectContaining({ formId: 'form-1' }) }),
    );
    expect(replay.record).toHaveBeenNthCalledWith(
      2,
      'event-form-results:form-2',
      expect.objectContaining({ data: expect.objectContaining({ formId: 'form-2' }) }),
    );
    subscription.unsubscribe();
  });

  it('notifies subscribers when replay persistence fails', async () => {
    const replay = {
      scope: jest.fn((channel: string, formId: string) => `${channel}:${formId}`),
      record: jest.fn().mockRejectedValue(new Error('Redis unavailable')),
    };
    const realtime = new RealtimeInvalidationService({} as never, replay as never);
    const service = new EventFormResultEventsService(realtime);
    const events: unknown[] = [];
    const subscription = service.watchResults('form-1').subscribe((event) => events.push(event));

    await service.emitResultsDelta('form-1');

    expect(events).toHaveLength(1);
    await expect(service.emitResultsDeltas(['form-1'], { throwOnError: true })).rejects.toThrow('Redis unavailable');
    subscription.unsubscribe();
  });

  it('evicts each form channel after its final subscriber disconnects', () => {
    const replay = {
      scope: jest.fn((channel: string, formId: string) => `${channel}:${formId}`),
      record: jest.fn(),
    };
    const realtime = new RealtimeInvalidationService({} as never, replay as never);
    const service = new EventFormResultEventsService(realtime);
    const first = service.watchResults('form-1').subscribe();
    const second = service.watchResults('form-1').subscribe();
    const other = service.watchResults('form-2').subscribe();

    expect(realtime['channels'].size).toBe(2);
    first.unsubscribe();
    expect(realtime['channels'].size).toBe(2);
    second.unsubscribe();
    expect(realtime['channels'].has('event-form-results:form-1')).toBe(false);
    other.unsubscribe();
    expect(realtime['channels'].size).toBe(0);
  });
});
