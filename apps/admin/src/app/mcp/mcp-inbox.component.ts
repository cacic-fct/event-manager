import { DatePipe } from '@angular/common';
import { Component, computed, DestroyRef, effect, inject, signal, untracked } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { auditTime } from 'rxjs';
import type { McpAdminSettings } from '@cacic-fct/event-manager-mcp-contracts';
import { RealtimeApiService } from '../graphql/realtime-api.service';
import { ReviewQueuePaginationComponent } from '../shared/review-queue/review-queue-pagination.component';
import { AdminOperationsApi } from './admin-operations/admin-operations-api.service';
import { McpApi, mcpErrorMessage } from './mcp-api.service';
import { firstPosition, inboxStatusLabels, mergeInboxPage, type InboxPosition } from './mcp-inbox';
import { McpWorkspaceComponent } from './mcp-workspace.component';
import { McpPageComponent } from './mcp-page.component';
import { AdminOperationsPageComponent } from './admin-operations/admin-operations-page.component';

@Component({
  selector: 'app-mcp-inbox',
  imports: [
    DatePipe,
    MatButtonModule,
    MatIconModule,
    MatProgressBarModule,
    RouterLink,
    McpWorkspaceComponent,
    McpPageComponent,
    AdminOperationsPageComponent,
    ReviewQueuePaginationComponent,
  ],
  templateUrl: './mcp-inbox.component.html',
  styleUrl: './mcp-inbox.component.scss',
})
export class McpInboxComponent {
  private readonly api = inject(McpApi);
  private readonly operations = inject(AdminOperationsApi);
  private readonly destroy = inject(DestroyRef);
  private readonly route = inject(ActivatedRoute);
  private readonly params = toSignal(this.route.queryParamMap, { initialValue: this.route.snapshot.queryParamMap });
  readonly view = computed(() => {
    const params = this.params();
    if (params.get('access') === 'operations') return 'operations-access';
    if (params.get('access') === 'events') return 'event-access';
    if (params.has('proposal') || params.has('batch')) return 'operation';
    return params.has('id') ? 'event' : 'inbox';
  });
  readonly detailKey = computed(() => this.params().get('proposal') ?? this.params().get('id') ?? this.view());
  readonly labels = inboxStatusLabels;
  readonly settings = signal<McpAdminSettings | null>(null);
  readonly result = signal<ReturnType<typeof mergeInboxPage> | null>(null);
  readonly loading = signal(true);
  readonly error = signal('');
  readonly page = signal(0);
  private positions: InboxPosition[] = [firstPosition];
  private request = 0;
  private refreshPending = false;

  constructor() {
    effect(() => {
      if (this.view() === 'inbox') untracked(() => void this.load(0));
    });
    inject(RealtimeApiService)
      .watchMcpReviews()
      .pipe(auditTime(250), takeUntilDestroyed())
      .subscribe(() => {
        if (this.view() !== 'inbox') return;
        if (this.loading()) this.refreshPending = true;
        else void this.load();
      });
  }

  clientName(id: string): string {
    return this.settings()?.clients.find((client) => client.id === id)?.name ?? id;
  }

  async load(page = this.page()): Promise<void> {
    const position = page === this.page() + 1 ? this.result()?.next : this.positions[page];
    if (!position) return;
    this.refreshPending = false;
    const request = ++this.request;
    this.loading.set(true);
    this.error.set('');
    try {
      const [settings, events, commands] = await Promise.all([
        this.api.settings(),
        this.api.proposals(0, null, position.events),
        this.operations.proposals(0, null, position.operations),
      ]);
      if (request !== this.request || this.destroy.destroyed) return;
      this.settings.set(settings);
      this.result.set(mergeInboxPage(events, commands, position));
      this.positions = [...this.positions.slice(0, page), position];
      this.page.set(page);
    } catch (error) {
      if (request === this.request) this.error.set(mcpErrorMessage(error, 'Não foi possível carregar as propostas.'));
    } finally {
      if (request === this.request && !this.destroy.destroyed) {
        this.loading.set(false);
        if (this.refreshPending && this.view() === 'inbox') void this.load();
      }
    }
  }
}
