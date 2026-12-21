import { MatProgressBarModule } from '@angular/material/progress-bar';
import { TwemojiComponent } from '@cacic-fct/shared-angular';
import { fromIsoToLocalInput } from './event-form.helpers';
import { DatePipe } from '@angular/common';
import { Component, ElementRef, Injector, computed, effect, inject, input, signal, viewChild } from '@angular/core';
import { AbstractControl } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import type {
  EventGroupInput,
  EventInput,
  ImpactScenario,
  ScheduleImpact,
} from '@cacic-fct/event-manager-admin-contracts';
import { firstValueFrom } from 'rxjs';
import { GraphqlHttpService } from '../graphql/graphql-http.service';

@Component({
  selector: 'app-schedule-impact',
  imports: [DatePipe, MatButtonModule, MatIconModule, MatProgressBarModule, TwemojiComponent],
  templateUrl: './schedule-impact.component.html',
  styleUrl: './schedule-impact.component.css',
})
export class ScheduleImpactComponent {
  private readonly injector = inject(Injector);
  private version = 0;
  private readonly trigger = viewChild<unknown, ElementRef<HTMLButtonElement>>('previewTrigger', { read: ElementRef });
  readonly relations = input<readonly unknown[]>();
  readonly targetId = input.required<string>();
  readonly group = input(false);
  readonly name = input('');
  readonly emoji = input<string | null>();
  readonly previous = signal<ImpactScenario | null>(null);
  readonly peak = computed(() => Math.max(1, ...(this.result()?.scenarios.map((row) => row.conflicts) ?? [])));
  readonly ordered = computed(() =>
    [...(this.result()?.scenarios ?? [])].sort(
      (a, b) =>
        a.conflicts - b.conflicts ||
        a.rooms.length + a.speakers.length - (b.rooms.length + b.speakers.length) ||
        a.newConflicts - b.newConflicts,
    ),
  );
  readonly best = computed(() => {
    const [proposed, ...options] = this.result()?.scenarios ?? [];
    return options
      .filter((row) => !row.rooms.length && !row.speakers.length && row.conflicts < proposed.conflicts)
      .sort((a, b) => a.conflicts - b.conflicts)[0];
  });

  apply(original: ImpactScenario, alternative: ImpactScenario) {
    this.restore(alternative);
    this.previous.set(original);
  }

  restore(row: ImpactScenario) {
    this.editor().patchValue({
      startDate: fromIsoToLocalInput(row.startDate),
      endDate: fromIsoToLocalInput(row.endDate),
    });
    this.editor().markAsDirty();
    this.trigger()?.nativeElement.focus();
  }

  readonly editor = input.required<AbstractControl>();
  readonly payload = input.required<() => EventInput | EventGroupInput>();
  readonly loading = signal(false);
  readonly result = signal<ScheduleImpact | null>(null);
  readonly error = signal('');

  constructor() {
    effect((cleanup) => {
      this.targetId();
      this.relations();
      this.clear();
      const subscription = this.editor().valueChanges.subscribe(() => this.clear());
      cleanup(() => subscription.unsubscribe());
    });
  }

  clear() {
    this.version++;
    this.previous.set(null);
    this.result.set(null);
    this.loading.set(false);
    this.error.set('');
  }

  async preview() {
    this.clear();
    const request = this.version;
    const operation = this.group() ? 'previewGroupImpact' : 'previewEventImpact';
    const type = this.group() ? 'EventGroupUpdateInput' : 'EventUpdateInput';
    this.loading.set(true);
    try {
      const response = await firstValueFrom(
        this.injector.get(GraphqlHttpService).request<{ impact: ScheduleImpact }>(
          `query PreviewImpact($id: String!, $input: ${type}!) {
          impact: ${operation}(id: $id, input: $input) {
            participants pending sessions scoped warnings
            scenarios { startDate endDate conflicts newConflicts resolved rooms speakers }
          }
        }`,
          { id: this.targetId(), input: this.payload()() },
        ),
      );
      if (this.version === request) this.result.set(response.impact);
    } catch {
      if (this.version === request) {
        this.error.set('Não foi possível simular. Confira as datas e o acesso às inscrições e tente novamente.');
      }
    } finally {
      if (this.version === request) this.loading.set(false);
    }
  }
}
