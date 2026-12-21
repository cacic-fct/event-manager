import { Injectable, type MessageEvent } from '@nestjs/common';
import { filter, type Observable } from 'rxjs';
import { RealtimeInvalidationService } from '../realtime/realtime-invalidation.service';

@Injectable()
export class EventFormResultEventsService {
  constructor(private readonly realtime: RealtimeInvalidationService) {}

  watchResults(formId: string): Observable<MessageEvent> {
    return this.realtime.watch(this.scope(formId)).pipe(filter((event) => event.type === 'message'));
  }

  async emitResultsDeltas(formIds: readonly string[], options?: { throwOnError?: boolean }): Promise<void> {
    for (const formId of [...new Set(formIds)]) {
      await this.emitResultsDelta(formId, options);
    }
  }

  async emitResultsDelta(formId: string, options?: { throwOnError?: boolean }): Promise<void> {
    await this.realtime.publish(
      this.scope(formId),
      { formId, updatedAt: new Date().toISOString() },
      { type: 'message', throwOnError: options?.throwOnError },
    );
  }

  private scope(formId: string): string {
    return this.realtime.scope('event-form-results', formId);
  }
}
