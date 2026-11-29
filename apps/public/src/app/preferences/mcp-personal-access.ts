import { DatePipe } from '@angular/common';
import { HttpClient, HttpErrorResponse, httpResource } from '@angular/common/http';
import { Component, DestroyRef, ElementRef, Injector, afterNextRender, inject, signal, viewChild } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { firstValueFrom } from 'rxjs';
import type {
  UserMcpCommandPreview,
  UserMcpProposal,
  UserMcpProposalPage,
  UserMcpSettings,
  UserMcpSettingsUpdate,
} from '@cacic-fct/event-manager-mcp-contracts';
import { ReviewTextComparisonComponent } from '@cacic-fct/shared-angular';
import { McpPermissionPicker } from './mcp-permission-picker';
import { reviewValue } from './mcp-review-value';

const base = '/api/mcp/user';
const headers = { 'x-mcp-review': '1' };

@Component({
  selector: 'app-mcp-personal-access',
  imports: [DatePipe, MatButtonModule, MatIconModule, McpPermissionPicker, ReviewTextComparisonComponent],
  templateUrl: './mcp-personal-access.html',
  styleUrl: './mcp-personal-access.css',
})
export class McpPersonalAccess {
  private readonly http = inject(HttpClient);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly confirmButton = viewChild<ElementRef<HTMLButtonElement>>('confirmButton');
  private readonly queueHeading = viewChild<ElementRef<HTMLElement>>('queueHeading');
  private readonly alert = viewChild<ElementRef<HTMLElement>>('alert');
  protected readonly page = signal(0);
  protected readonly settings = httpResource<UserMcpSettings>(() => ({
    url: base + '/settings',
    transferCache: false,
  }));
  protected readonly queue = httpResource<UserMcpProposalPage>(() => ({
    url: base + '/proposals',
    params: { page: this.page() },
    transferCache: false,
  }));
  protected readonly busy = signal(false);
  protected readonly review = signal<UserMcpCommandPreview | null>(null);
  protected readonly result = signal('');
  protected readonly error = signal('');
  protected readonly value = reviewValue;
  protected readonly labels = {
    PENDING: 'Aguardando revisão',
    APPLYING: 'Em aplicação',
    APPLIED: 'Aplicada',
    REJECTED: 'Recusada',
    UNCERTAIN: 'Resultado incerto',
  };

  protected async save(change: Omit<UserMcpSettingsUpdate, 'expectedVersion'>): Promise<void> {
    if (!this.settings.hasValue()) return;
    const expectedVersion = this.settings.value().version;
    await this.act(async () => {
      const saved = await firstValueFrom(
        this.http.patch<UserMcpSettings>(base + '/settings', { ...change, expectedVersion }, { headers }),
      );
      if (this.destroyRef.destroyed) return;
      this.settings.set(saved);
      this.refresh();
      this.result.set('Permissão salva.');
    });
  }

  protected async prepare(proposal: UserMcpProposal): Promise<void> {
    await this.act(async () => {
      const preview = await firstValueFrom(
        this.http.post<UserMcpCommandPreview>(
          this.proposalUrl(proposal) + '/review',
          { expectedFingerprint: proposal.fingerprint },
          { headers },
        ),
      );
      if (this.destroyRef.destroyed) return;
      this.review.set(preview);
      afterNextRender(() => this.confirmButton()?.nativeElement.focus(), { injector: this.injector });
    });
  }

  protected async decide(proposal: UserMcpProposal, decision: 'APPROVE' | 'REJECT'): Promise<void> {
    const review = this.review();
    if (
      decision === 'APPROVE' &&
      (review?.proposalId !== proposal.id || review.expectedFingerprint !== proposal.fingerprint)
    )
      return;
    await this.act(async () => {
      const response = await firstValueFrom(
        this.http.post<{ state: UserMcpProposal['state'] }>(
          this.proposalUrl(proposal) + '/decision',
          {
            decision,
            expectedFingerprint: proposal.fingerprint,
            ...(decision === 'APPROVE' ? { review } : {}),
          },
          { headers },
        ),
      );
      if (this.destroyRef.destroyed) return;
      this.refresh();
      afterNextRender(() => this.queueHeading()?.nativeElement.focus(), { injector: this.injector });
      if (response.state === 'UNCERTAIN') {
        this.error.set('O resultado é incerto. Confira os dados na sua conta antes de tentar a operação novamente.');
      } else {
        this.result.set(this.labels[response.state] + '.');
      }
    });
  }

  protected refresh(): void {
    this.review.set(null);
    this.queue.reload();
  }

  protected changePage(page: number): void {
    this.review.set(null);
    this.page.set(page);
  }

  protected proposalUrl(proposal: UserMcpProposal): string {
    return base + '/proposals/' + encodeURIComponent(proposal.id);
  }

  private async act(action: () => Promise<void>): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.result.set('');
    this.error.set('');
    try {
      await action();
    } catch (error) {
      if (this.destroyRef.destroyed) return;
      afterNextRender(() => this.alert()?.nativeElement.focus(), { injector: this.injector });
      this.review.set(null);
      if (error instanceof HttpErrorResponse && [409, 410, 412].includes(error.status)) {
        this.settings.reload();
        this.refresh();
        this.error.set('Os dados mudaram ou a proposta expirou. Confira a versão atual antes de continuar.');
      } else if (error instanceof HttpErrorResponse && [401, 403].includes(error.status)) {
        this.error.set('Sua conta não tem autorização para concluir esta ação.');
      } else {
        this.error.set('Não foi possível confirmar a ação. Atualize a fila para conferir o resultado.');
      }
    } finally {
      this.busy.set(false);
    }
  }
}
