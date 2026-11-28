import { Component, input, output } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { RouterLink } from '@angular/router';

@Component({
  selector: 'app-mcp-workspace',
  imports: [MatButtonModule, MatIconModule, RouterLink],
  template: `
    <header>
      <div class="heading">
        <ng-content select="h1" />
        <button
          mat-icon-button
          type="button"
          aria-label="Atualizar fila"
          title="Atualizar fila"
          [disabled]="locked()"
          (click)="refresh.emit()">
          <mat-icon>refresh</mat-icon>
        </button>
      </div>
      <p>{{ description() }}</p>
      <div class="navigation">
        <nav aria-label="Aplicativos e propostas MCP">
          <a routerLink="/mcp" [attr.aria-current]="access() ? null : 'page'"> <mat-icon>inbox</mat-icon>Propostas </a>
          <a
            routerLink="/mcp"
            [queryParams]="{ access: area() === 'operations' ? 'operations' : 'events' }"
            [attr.aria-current]="access() ? 'page' : null">
            <mat-icon>key</mat-icon>Autorizações
          </a>
        </nav>
        <ng-content select="[queueAction]" />
      </div>
      @if (access()) {
        <nav class="scopes" aria-label="Tipo de autorização">
          <a
            routerLink="/mcp"
            [queryParams]="{ access: 'events' }"
            [attr.aria-current]="area() === 'events' ? 'page' : null"
            >Acesso a eventos</a
          >
          <a
            routerLink="/mcp"
            [queryParams]="{ access: 'operations' }"
            [attr.aria-current]="area() === 'operations' ? 'page' : null"
            >Operações administrativas</a
          >
        </nav>
      }
    </header>
  `,
  styles: `
    header {
      margin-block-end: 1.5rem;
    }
    .heading,
    .navigation,
    nav,
    a {
      display: flex;
      align-items: center;
    }
    .heading,
    .navigation {
      justify-content: space-between;
      gap: 0.75rem;
    }
    p {
      margin: 0.4rem 0 1.4rem;
      color: var(--mat-sys-on-surface-variant);
    }
    .navigation {
      flex-wrap: wrap;
      border-bottom: 1px solid var(--mat-sys-outline-variant);
      padding-bottom: 1rem;
    }
    nav {
      padding: 0.25rem;
      background: var(--mat-sys-surface-container);
      border-radius: 0.8rem;
    }
    a {
      justify-content: center;
      gap: 0.45rem;
      min-height: 2.5rem;
      padding-inline: 0.9rem;
      color: var(--mat-sys-on-surface-variant);
      text-decoration: none;
      font: var(--mat-sys-label-large);
      border-radius: 0.6rem;
    }
    a[aria-current] {
      background: var(--mat-sys-surface-container-lowest);
      color: var(--mat-sys-primary);
      box-shadow: 0 1px 4px color-mix(in srgb, var(--mat-sys-shadow) 16%, transparent);
    }
    .scopes {
      flex-wrap: wrap;
      background: transparent;
      padding: 0;
      margin-top: 0.8rem;
    }
    .scopes a[aria-current] {
      box-shadow: none;
      background: var(--mat-sys-secondary-container);
    }
    a:hover {
      color: var(--mat-sys-primary);
    }
    a:focus-visible {
      outline: 2px solid var(--mat-sys-primary);
      outline-offset: 1px;
    }
    a mat-icon {
      font-size: 1.15rem;
      width: 1.15rem;
      height: 1.15rem;
      flex-shrink: 0;
    }
    @media (max-width: 540px) {
      .navigation {
        gap: 0.4rem;
      }
      nav {
        width: 100%;
      }
      nav a {
        flex-grow: 1;
        padding-inline: 0.45rem;
      }
    }
  `,
})
export class McpWorkspaceComponent {
  readonly area = input.required<'events' | 'operations' | 'inbox'>();
  readonly description = input.required<string>();
  readonly access = input(false);
  readonly locked = input(false);
  readonly refresh = output<void>();
}
