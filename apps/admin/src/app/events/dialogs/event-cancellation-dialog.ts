import { TwemojiComponent } from '@cacic-fct/shared-angular';
import { MatIconModule } from '@angular/material/icon';
import { DatePipe } from '@angular/common';
import { afterNextRender, Component, ElementRef, Injector, inject, signal, viewChild } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialogModule, MatDialogRef, MAT_DIALOG_DATA } from '@angular/material/dialog';
import { MatCheckboxModule } from '@angular/material/checkbox';
import type { EventCancellationPreview } from '@cacic-fct/event-manager-admin-contracts';
import { firstValueFrom } from 'rxjs';
import { GraphqlHttpService } from '../../graphql/graphql-http.service';
import { EventTargetPickerComponent, type EventTargetSelection } from '../../shared/event-target-picker.component';

const fields = 'revision name replacementName replacementStart total moving blocked { reason count }';

@Component({
  selector: 'app-event-cancellation-dialog',
  imports: [
    TwemojiComponent,
    MatIconModule,
    MatButtonModule,
    MatDialogModule,
    MatCheckboxModule,
    EventTargetPickerComponent,
    DatePipe,
  ],
  templateUrl: './event-cancellation-dialog.html',
  styles: `
    .identity,
    .line {
      display: flex;
      align-items: center;
      gap: 0.85rem;
    }
    .identity {
      margin-block: 0.5rem 1rem;
      color: var(--mat-sys-on-surface);
    }
    lib-twemoji {
      --twemoji-size: 2.2rem;
    }
    .identity span {
      display: grid;
      gap: 0.15rem;
    }
    strong,
    h3,
    p,
    span {
      overflow-wrap: anywhere;
    }
    h3 {
      font: var(--mat-sys-title-medium);
      margin-block: 1rem 0.5rem;
    }
    small {
      display: block;
      font: var(--mat-sys-body-medium);
      color: var(--mat-sys-on-surface-variant);
    }
    .line {
      padding-block: 0.65rem;
      justify-content: space-between;
      font-variant-numeric: tabular-nums;
    }
    .line + .line {
      border-top: 1px solid var(--mat-sys-outline-variant);
    }
    .transfer {
      color: var(--mat-sys-primary);
    }
    .reason {
      font: var(--mat-sys-body-small);
    }
    section {
      margin-top: 1rem;
      background: var(--mat-sys-surface-container-low);
      padding: 0.25rem 1rem;
      border-radius: 8px;
    }
    .cancel {
      --mat-button-filled-container-color: var(--mat-sys-error);
      --mat-button-filled-label-text-color: var(--mat-sys-on-error);
    }
    [role='alert'] {
      color: var(--mat-sys-error);
    }
  `,
})
export class EventCancellationDialog {
  readonly data = inject<{ id: string; name: string; emoji?: string; startDate?: string; canMove: boolean }>(
    MAT_DIALOG_DATA,
  );
  private readonly dialog = inject(MatDialogRef<EventCancellationDialog>);
  private readonly api = inject(GraphqlHttpService);
  private readonly injector = inject(Injector);
  private readonly primaryAction = viewChild<unknown, ElementRef<HTMLButtonElement>>('primaryAction', {
    read: ElementRef,
  });

  showPreview(preview: EventCancellationPreview | null) {
    this.preview.set(preview);
    afterNextRender(() => this.primaryAction()?.nativeElement.focus(), { injector: this.injector });
  }

  readonly forceSlots = signal(false);
  readonly move = signal(false);
  readonly target = signal<EventTargetSelection | null>(null);
  readonly preview = signal<EventCancellationPreview | null>(null);
  readonly busy = signal(false);
  readonly error = signal('');

  toggle(move: boolean) {
    this.move.set(move);
    this.select(null);
  }

  select(target: EventTargetSelection | null) {
    this.forceSlots.set(false);
    this.target.set(target);
    this.preview.set(null);
    this.error.set('');
  }

  async run(plan?: EventCancellationPreview) {
    if (this.busy() || (this.move() && !this.target())) return;
    this.busy.set(true);
    this.dialog.disableClose = true;
    this.error.set('');
    try {
      const query = plan
        ? `mutation CancelEvent($id: String!, $replacementId: String, $forceSlots: Boolean, $revision: String!) {
            result: cancelEvent(id: $id, replacementId: $replacementId, forceSlots: $forceSlots, revision: $revision) { ${fields} }
          }`
        : `query PreviewEventCancellation($id: String!, $replacementId: String, $forceSlots: Boolean) {
            result: previewEventCancellation(id: $id, replacementId: $replacementId, forceSlots: $forceSlots) { ${fields} }
          }`;
      const { result } = await firstValueFrom(
        this.api.request<{ result: EventCancellationPreview }>(query, {
          id: this.data.id,
          replacementId: this.target()?.id,
          revision: plan?.revision,
          forceSlots: this.forceSlots(),
        }),
      );
      if (plan) this.dialog.close(result);
      else this.showPreview(result);
    } catch (error) {
      this.showPreview(null);
      this.error.set(error instanceof Error ? error.message : 'Confira os dados e as permissões e tente novamente.');
    } finally {
      this.dialog.disableClose = false;
      this.busy.set(false);
    }
  }
}
