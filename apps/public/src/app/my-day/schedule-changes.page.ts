import { afterRenderEffect, Component, computed, ElementRef, inject, signal, viewChild } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { MatButtonModule } from '@angular/material/button';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { AuthService } from '@cacic-fct/shared-angular/auth';
import { NetworkStatusService } from '../shared/network-status.service';
import { ScheduleChangeComponent } from './schedule-change.component';
import type { ScheduleChange } from '@cacic-fct/event-manager-public-contracts';
import { requiresSwitch, ScheduleSwitchService } from './schedule-switch';

@Component({
  selector: 'app-schedule-changes',
  imports: [MatButtonModule, MatProgressBarModule, RouterLink, ScheduleChangeComponent],
  template: `
    <main>
      <h1 [class.visually-hidden]="pending()">Mudanças na programação</h1>
      @if (staleReview()) {
        <p role="status">A programação mudou. Confira o aviso atualizado antes de confirmar a leitura.</p>
      }
      @if (remaining() > 1) {
        <p class="count">{{ remaining() }} mudanças para conferir</p>
      }
      @if (!network.isOnline()) {
        <p>Conecte-se para conferir as mudanças.</p>
        <a #afterReview mat-button routerLink="/menu">Voltar ao menu</a>
      } @else if (changes.isLoading()) {
        <mat-progress-bar mode="indeterminate" aria-label="Conferindo inscrições" />
      } @else if (changes.error()) {
        <p role="alert">Não foi possível carregar as mudanças.</p>
        <button #afterReview mat-button (click)="reloadChanges(staleReview())">Tentar novamente</button>
        <a mat-button routerLink="/menu" (click)="defer()">Voltar ao menu</a>
      } @else if (pending(); as change) {
        @if (requiresSwitch(change)) {
          <app-schedule-change [change]="change" />
        } @else {
          @for (notice of unreviewed(); track notice.revision) {
            <app-schedule-change
              [change]="notice"
              (reviewed)="reloadChanges(false)"
              (staleReview)="reloadChanges(true)" />
          }
        }
        @if (!requiresSwitch(change)) {
          <a class="continue" matButton="tonal" routerLink="/menu">Voltar ao menu</a>
        } @else if (canDefer()) {
          <a class="continue" matButton="tonal" routerLink="/menu" (click)="defer(change)">Rever mais tarde</a>
        }
      } @else {
        <p>Tudo em dia.</p>
        @for (item of history(); track item.event.id) {
          <app-schedule-change [change]="item" />
        }
        <a #afterReview mat-flat-button routerLink="/menu">Continuar</a>
      }
    </main>
  `,
  styles: `
    :host {
      display: block;
      min-height: 100dvh;
      color: var(--mat-sys-on-surface);
      background: var(--mat-sys-surface);
    }
    main {
      max-width: 31rem;
      margin-inline: auto;
      padding: clamp(1.25rem, 7vh, 5rem) 1.25rem 5rem;
    }
    h1 {
      margin: 0 0 2rem;
      font: var(--mat-sys-title-medium);
      color: var(--mat-sys-on-surface-variant);
    }
    .visually-hidden {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
    }
    .count {
      margin-top: 0;
      margin-bottom: 1.5rem;
    }
    .continue {
      margin-top: 0.5rem;
      width: 100%;
      min-height: 46px;
    }
    app-schedule-change + app-schedule-change {
      margin-top: 2rem;
      padding-top: 2rem;
      border-top: 1px solid var(--mat-sys-outline-variant);
    }
    p {
      font: var(--mat-sys-body-large);
    }
  `,
})
export class ScheduleChangesPage {
  private readonly api = inject(ScheduleSwitchService);
  private readonly auth = inject(AuthService);
  readonly requiresSwitch = requiresSwitch;
  private readonly current = viewChild(ScheduleChangeComponent);
  private readonly afterReview = viewChild<unknown, ElementRef<HTMLElement>>('afterReview', { read: ElementRef });
  private readonly focusAfterReload = signal(false);
  readonly staleReview = signal(false);
  readonly canDefer = computed(() => {
    const options = this.current()?.options;
    return Boolean(options?.error()) || (options?.status() === 'resolved' && !options.value()?.length);
  });

  defer(change?: ScheduleChange) {
    this.api.defer(this.current()?.options.error() ? undefined : change);
  }
  private readonly focusId = inject(ActivatedRoute).snapshot.queryParamMap.get('atividade');
  readonly history = computed(() =>
    [...(this.changes.value() ?? [])].sort(
      (a, b) => Number(b.event.id === this.focusId) - Number(a.event.id === this.focusId),
    ),
  );
  readonly network = inject(NetworkStatusService);
  readonly changes = rxResource({
    params: () => (this.network.isOnline() ? this.auth.user()?.sub : undefined),
    stream: () => this.api.changes(),
  });
  readonly unreviewed = computed(() =>
    this.changes.error() ? [] : this.history().filter((item) => requiresSwitch(item) || !item.reviewed),
  );
  readonly remaining = computed(() => this.unreviewed().length);
  readonly pending = computed(
    () => this.unreviewed().find((item) => this.api.needsSwitch(item)) ?? this.unreviewed()[0],
  );

  constructor() {
    afterRenderEffect({
      write: () => {
        if (!this.focusAfterReload() || (this.network.isOnline() && this.changes.isLoading())) return;
        const target = this.afterReview()?.nativeElement ?? this.current()?.heading().nativeElement;
        if (target) {
          target.focus();
          this.focusAfterReload.set(false);
        }
      },
    });
  }

  reloadChanges(stale: boolean) {
    this.staleReview.set(stale);
    this.focusAfterReload.set(true);
    this.changes.reload();
  }
}
