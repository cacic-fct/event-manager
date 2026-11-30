import { DatePipe, isPlatformBrowser } from '@angular/common';
import { HttpClient, HttpErrorResponse, httpResource } from '@angular/common/http';
import { ClipboardModule } from '@angular/cdk/clipboard';
import {
  Component,
  ElementRef,
  Injector,
  PLATFORM_ID,
  afterNextRender,
  computed,
  effect,
  inject,
  linkedSignal,
  signal,
  viewChild,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatToolbarModule } from '@angular/material/toolbar';
import { RouterLink } from '@angular/router';
import { AuthService } from '@cacic-fct/shared-angular';
import { firstValueFrom } from 'rxjs';

import { McpPersonalAccess } from './mcp-personal-access';

interface McpSetup {
  url: string;
  oauth: { automatic: boolean; clientId: string | null; scope: string } | null;
}

interface McpConnection {
  expiresAt: number | null;
}

const CONNECTION_PATH = '/api/mcp/user/connection';

@Component({
  selector: 'app-mcp-connection',
  imports: [
    McpPersonalAccess,
    ClipboardModule,
    DatePipe,
    MatButtonModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatToolbarModule,
    RouterLink,
  ],
  templateUrl: './mcp-connection.html',
  styleUrl: './mcp-connection.css',
})
export class McpConnectionPreferences {
  private readonly http = inject(HttpClient);
  private readonly injector = inject(Injector);
  private readonly keyInput = viewChild<ElementRef<HTMLInputElement>>('keyInput');
  private readonly createButton = viewChild<ElementRef<HTMLButtonElement>>('createButton');
  private readonly browser = isPlatformBrowser(inject(PLATFORM_ID));
  readonly auth = inject(AuthService);
  protected readonly account = computed(() => this.auth.user()?.sub ?? null);

  protected readonly setup = httpResource<McpSetup>(() =>
    this.browser ? { url: '/api/mcp/user/setup', transferCache: false } : undefined,
  );
  protected readonly status = httpResource<McpConnection>(() =>
    this.setup.hasValue() && this.account() ? { url: CONNECTION_PATH, transferCache: false } : undefined,
  );
  protected readonly unavailable = computed(() => {
    const error = this.setup.error();
    return error instanceof HttpErrorResponse && error.status === 404;
  });

  protected readonly key = linkedSignal<string | null>(() => {
    this.account();
    return null;
  });
  protected readonly fallbackOpen = signal(false);
  protected readonly busy = signal(false);
  protected readonly message = linkedSignal(() => {
    this.account();
    return '';
  });
  protected readonly error = signal('');

  constructor() {
    effect((onCleanup) => {
      const expiresAt = this.status.hasValue() ? this.status.value().expiresAt : null;
      if (!expiresAt) return;
      const timeout = setTimeout(
        () => {
          this.key.set(null);
          this.status.reload();
          this.message.set('A chave expirou. Você pode criar outra.');
        },
        Math.max(0, expiresAt - Date.now()),
      );
      onCleanup(() => clearTimeout(timeout));
    });
  }

  protected async createKey(): Promise<void> {
    const account = this.account();
    if (!account || this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    this.message.set('');
    try {
      const result = await firstValueFrom(this.http.post<{ key: string; expiresAt: number }>(CONNECTION_PATH, {}));
      if (this.account() !== account) return;
      this.key.set(result.key);
      this.status.set({ expiresAt: result.expiresAt });
      this.message.set('Chave criada. Copie agora para configurar seu assistente.');
      afterNextRender(() => this.keyInput()?.nativeElement.focus(), { injector: this.injector });
    } catch (error) {
      if (this.account() !== account) return;
      if (error instanceof HttpErrorResponse && error.status === 409) {
        this.status.reload();
        this.error.set('Já existe uma chave ativa nesta sessão.');
      } else if (error instanceof HttpErrorResponse && error.status === 403) {
        this.error.set('Sua conta ainda não pode criar uma chave de acesso.');
      } else if (error instanceof HttpErrorResponse && error.status === 429) {
        this.error.set('Você já fez várias tentativas. Aguarde alguns minutos.');
      } else {
        this.error.set('Não foi possível criar a chave. Tente novamente.');
      }
    } finally {
      this.busy.set(false);
    }
  }

  protected async revokeKey(): Promise<void> {
    const account = this.account();
    if (!account || this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    this.message.set('');
    try {
      await firstValueFrom(this.http.delete<void>(CONNECTION_PATH));
      if (this.account() !== account) return;
      this.key.set(null);
      this.status.set({ expiresAt: null });
      this.message.set('Chave desativada.');
      afterNextRender(() => this.createButton()?.nativeElement.focus(), { injector: this.injector });
    } catch {
      if (this.account() === account) this.error.set('Não foi possível desativar a chave. Tente novamente.');
    } finally {
      this.busy.set(false);
    }
  }

  protected copied(success: boolean, subject: string): void {
    this.message.set(success ? `${subject} copiado.` : 'Selecione o texto e copie manualmente.');
  }
}
