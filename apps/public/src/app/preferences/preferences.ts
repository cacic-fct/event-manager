import { Component, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatListModule } from '@angular/material/list';
import { MatToolbarModule } from '@angular/material/toolbar';
import { AuthService, ServiceWorkerService } from '@cacic-fct/shared-angular';

@Component({
  selector: 'app-preferences',
  imports: [RouterLink, MatButtonModule, MatIconModule, MatListModule, MatToolbarModule],
  template: `
    <mat-toolbar>
      <a matIconButton routerLink="/menu" aria-label="Voltar para o menu">
        <mat-icon>arrow_back</mat-icon>
      </a>
      <h1 class="global-toolbar-title">Preferências</h1>
    </mat-toolbar>

    <main class="global-container">
      <mat-nav-list>
        <h2 matSubheader>Aplicativo</h2>

        <a mat-list-item routerLink="/preferences/calendar">
          <mat-icon matListItemIcon>calendar_month</mat-icon>
          <span matListItemTitle>Calendário</span>
        </a>

        <a mat-list-item routerLink="/preferences/service-worker">
          <mat-icon matListItemIcon>handyman</mat-icon>
          <span matListItemTitle>Service Worker</span>
          <div matListItemLine>{{ serviceWorkerService.hasServiceWorker() ? 'Operacional' : 'Indisponível' }}</div>
        </a>

        <a mat-list-item routerLink="/preferences/mcp">
          <mat-icon matListItemIcon>extension</mat-icon>
          <span matListItemTitle>Conectar assistente via MCP</span>
        </a>

        @if (authService.isAuthenticated()) {
          <h2 matSubheader>Conta</h2>

          <a mat-list-item href="https://account.cacic.com.br/app/">
            <mat-icon matListItemIcon>person_edit</mat-icon>
            <span matListItemTitle>Editar informações da conta</span>
            <div matListItemMeta>
              <mat-icon>arrow_outward</mat-icon>
            </div>
          </a>

          <mat-list-item
            role="button"
            tabindex="0"
            (click)="logout()"
            (keydown.enter)="logout()"
            (keydown.space)="logout(); $event.preventDefault()">
            <mat-icon matListItemIcon>logout</mat-icon>
            <span matListItemTitle>Sair da conta</span>
          </mat-list-item>
        }

        @if (logoutError()) {
          <p role="alert">Não foi possível sair da conta. Tente novamente.</p>
        }
      </mat-nav-list>
    </main>
  `,
})
export class Preferences {
  readonly authService = inject(AuthService);
  readonly serviceWorkerService = inject(ServiceWorkerService);
  readonly logoutError = signal(false);

  async logout(): Promise<void> {
    this.logoutError.set(false);
    try {
      await this.authService.logout();
    } catch {
      this.logoutError.set(true);
    }
  }
}
