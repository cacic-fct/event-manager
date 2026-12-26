import { AuthService } from '@cacic-fct/shared-angular/auth';
import { MyDayStore } from './my-day.store';
import { ScheduleSessionComponent } from './schedule-session.component';
import { HttpClient } from '@angular/common/http';
import { Component, Injector, Service, inject } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialog, MatDialogModule } from '@angular/material/dialog';
import { ActivatedRoute } from '@angular/router';
import { toSignal } from '@angular/core/rxjs-interop';
import type {
  GraphqlResponse,
  PublicEvent,
  ScheduleAlternative,
  ScheduleChange,
  ScheduleSwitchReview,
} from '@cacic-fct/event-manager-public-contracts';
import { filter, map, switchMap } from 'rxjs';
import { graphqlError } from '../shared/rate-limit-error';

const fields = 'id name emoji startDate endDate locationName';
const reviewFields = `revision ranked leaving { ${fields} } joining { ${fields} }`;

@Component({
  selector: 'app-schedule-switch-dialog',
  imports: [ScheduleSessionComponent, MatButtonModule, MatDialogModule],
  template: `
    <h2 mat-dialog-title>Confirmar troca de atividades?</h2>
    <mat-dialog-content>
      @if (review.ranked) {
        <p>Estas são as vagas disponíveis na ordem que você escolheu.</p>
      }
      @for (section of sections; track section.title) {
        <h3>{{ section.title }}</h3>
        @for (event of section.events; track event.id) {
          <app-schedule-session [event]="event" />
        }
      }
      <p>
        Se a troca falhar, suas vagas ficam garantidas. Após a troca, bilhetes e respostas anteriores podem perder a
        validade.
      </p>
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button [mat-dialog-close]="false">Manter como está</button>
      <button mat-flat-button [mat-dialog-close]="true">Confirmar troca</button>
    </mat-dialog-actions>
  `,
  styles: `
    h3 {
      font: var(--mat-sys-title-medium);
      margin: 1.25rem 0 0.6rem;
    }
    app-schedule-session {
      padding: 0.85rem;
      border-radius: 0.8rem;
      background: var(--mat-sys-surface-container-low);
    }
    p {
      font: var(--mat-sys-body-medium);
    }
  `,
})
export class ScheduleSwitchDialog {
  readonly review = inject<ScheduleSwitchReview>(MAT_DIALOG_DATA);
  readonly sections = [
    { title: 'Você abre mão de', events: this.review.leaving },
    { title: 'Você garante vaga em', events: this.review.joining },
  ];
}

export function requiresSwitch(change: ScheduleChange): boolean {
  return (
    change.confirmed &&
    !change.restriction &&
    (change.kind === 'MOVED' ||
      change.kind === 'CANCELED' ||
      change.kind === 'UNAVAILABLE' ||
      change.conflicts.length > 0)
  );
}

@Service()
export class ScheduleSwitchService {
  private readonly injector = inject(Injector);

  refreshSchedule() {
    void this.injector.get(MyDayStore).refresh();
  }

  changes() {
    return this.query<ScheduleChange[]>(
      'currentUserScheduleChanges',
      `
      query CurrentUserScheduleChanges {
        currentUserScheduleChanges {
          revision reviewed kind previousName replacementId previousStart previousEnd previousLocation
          majorEventId eventGroupId ranked confirmed restriction event { ${fields} } conflicts { ${fields} }
        }
      }`,
      {},
    );
  }

  private deferredFor?: string;
  private readonly deferredRevisions = new Set<string>();
  private pauseUntil = 0;

  private syncOwner() {
    const owner = this.injector.get(AuthService).user()?.sub;
    if (owner === this.deferredFor) return;
    this.deferredFor = owner;
    this.deferredRevisions.clear();
    this.pauseUntil = 0;
  }

  defer(change?: ScheduleChange) {
    this.syncOwner();
    if (change) this.deferredRevisions.add(change.revision);
    else this.pauseUntil = Date.now() + 60_000;
  }

  interruptionsPaused(): boolean {
    this.syncOwner();
    return this.pauseUntil > Date.now();
  }

  needsSwitch(change: ScheduleChange): boolean {
    this.syncOwner();
    return requiresSwitch(change) && !this.deferredRevisions.has(change.revision);
  }

  acknowledge(change: ScheduleChange) {
    return this.query<boolean>(
      'acknowledgeScheduleChange',
      `mutation AcknowledgeScheduleChange($eventId: String!, $revision: String!) {
        acknowledgeScheduleChange(eventId: $eventId, revision: $revision)
      }`,
      { eventId: change.event.id, revision: change.revision },
    );
  }

  alternatives(change: ScheduleChange) {
    return this.query<ScheduleAlternative[]>(
      'scheduleAlternatives',
      `
      query ScheduleAlternatives($eventId: String!, $majorEventId: String) {
        scheduleAlternatives(eventId: $eventId, majorEventId: $majorEventId) {
          name events { ${fields} }
        }
      }`,
      { eventId: change.event.id, majorEventId: change.majorEventId },
    );
  }

  reviewStandalone(fromEventId: string, eventId: string) {
    return this.confirm(
      'reviewStandaloneSwitch',
      `
      query ReviewStandaloneSwitch($fromEventId: String!, $eventId: String!) {
        reviewStandaloneSwitch(fromEventId: $fromEventId, eventId: $eventId) { ${reviewFields} }
      }`,
      { fromEventId, eventId },
    );
  }

  reviewMajor(input: Record<string, unknown>) {
    return this.confirm(
      'reviewMajorSwitch',
      `
      query ReviewMajorSwitch($input: UpsertCurrentUserMajorEventSubscriptionInput!) {
        reviewMajorSwitch(input: $input) { ${reviewFields} }
      }`,
      { input },
    );
  }

  private confirm(key: string, query: string, variables: object) {
    return this.query<ScheduleSwitchReview>(key, query, variables).pipe(
      switchMap((review) =>
        this.injector
          .get(MatDialog)
          .open(ScheduleSwitchDialog, {
            data: review,
            width: '32rem',
            maxWidth: '95vw',
            autoFocus: 'first-tabbable',
          })
          .afterClosed()
          .pipe(
            filter((accepted) => accepted === true),
            map(() => review),
          ),
      ),
    );
  }

  private query<T>(key: string, query: string, variables: object) {
    return this.injector
      .get(HttpClient)
      .post<GraphqlResponse<Record<string, T>>>('/api/graphql', {
        query,
        variables,
      })
      .pipe(
        map((response) => {
          if (response.errors?.length) throw graphqlError(response.errors);
          if (!response.data?.[key]) throw new Error('Não foi possível verificar a programação.');
          return response.data[key];
        }),
      );
  }
}

export function recoveryParams(route: ActivatedRoute) {
  return toSignal(
    route.queryParamMap.pipe(
      map((params) => {
        const fromEventId = params.get('trocar');
        return fromEventId
          ? { fromEventId, sourceGroupId: params.get('grupoOrigem'), suggestion: params.get('alternativa') }
          : null;
      }),
    ),
    { initialValue: null },
  );
}

export function prepareRecoverySelection(
  selection: Set<string>,
  events: PublicEvent[],
  required: ReadonlySet<string>,
  recovery: { fromEventId: string; sourceGroupId?: string | null; suggestion: string | null } | null,
) {
  if (!recovery) return;
  const sourceGroupId =
    recovery.sourceGroupId ?? events.find((event) => event.id === recovery.fromEventId)?.eventGroupId;
  if (!required.has(recovery.fromEventId)) selection.delete(recovery.fromEventId);
  const destination = events.find((event) => event.id === recovery.suggestion);
  for (const event of events) {
    if (required.has(event.id)) continue;
    if (sourceGroupId && event.eventGroupId === sourceGroupId) {
      selection.delete(event.id);
    }
    if (
      event.id === destination?.id ||
      (destination?.eventGroupId && event.eventGroupId === destination.eventGroupId)
    ) {
      selection.add(event.id);
    }
  }
}
