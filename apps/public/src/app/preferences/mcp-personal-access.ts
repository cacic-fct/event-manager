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
class SettingsSaveError extends Error {}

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
  private readonly permissionPicker = viewChild(McpPermissionPicker);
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
      let saved: UserMcpSettings;
      try {
        saved = await firstValueFrom(
          this.http.patch<UserMcpSettings>(base + '/settings', { ...change, expectedVersion }, { headers }),
        );
      } catch (error) {
        try {
          const current = await firstValueFrom(this.http.get<UserMcpSettings>(base + '/settings'));
          if (!this.destroyRef.destroyed) this.settings.set(current);
        } catch {
          if (!this.destroyRef.destroyed) this.settings.reload();
          throw new SettingsSaveError(
            'Não foi possível confirmar o salvamento nem consultar as permissões atuais. Recarregue a página.',
          );
        }
        this.refresh();
        if (error instanceof HttpErrorResponse && [401, 403, 409, 410, 412].includes(error.status)) throw error;
        throw new SettingsSaveError(
          'Não foi possível confirmar o salvamento. As permissões foram consultadas novamente. Confira o estado atual antes de tentar outra alteração.',
        );
      }
      if (this.destroyRef.destroyed) return;
      this.settings.set(saved);
      afterNextRender(() => this.permissionPicker()?.focusHeading(), { injector: this.injector });
      this.refresh();
      this.result.set('Permissão salva.');
    });
  }

  protected async prepare(proposal: UserMcpProposal, record: HTMLDetailsElement): Promise<void> {
    await this.act(
      async () => {
        const preview = await firstValueFrom(
          this.http.post<UserMcpCommandPreview>(
            this.proposalUrl(proposal) + '/review',
            { expectedFingerprint: proposal.fingerprint },
            { headers },
          ),
        );
        if (this.destroyRef.destroyed) return;
        this.review.set(preview);
      },
      () => record.querySelector<HTMLButtonElement>('[data-confirm-button]')?.focus(),
    );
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

  protected cancelReview(record: HTMLDetailsElement): void {
    this.review.set(null);
    afterNextRender(() => record.querySelector<HTMLButtonElement>('[data-review-button]')?.focus(), {
      injector: this.injector,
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

  private async act(action: () => Promise<void>, onSuccess?: () => void): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.result.set('');
    this.error.set('');
    let completed = false;
    try {
      await action();
      completed = true;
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
        this.error.set(
          error instanceof SettingsSaveError
            ? error.message
            : 'Não foi possível confirmar a ação. Atualize a fila para conferir o resultado.',
        );
      }
    } finally {
      this.busy.set(false);
      if (completed && onSuccess && !this.destroyRef.destroyed) {
        afterNextRender(onSuccess, { injector: this.injector });
      }
    }
  }
}
