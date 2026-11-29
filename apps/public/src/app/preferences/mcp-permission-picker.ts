import { httpResource } from '@angular/common/http';
import { Component, computed, ElementRef, input, linkedSignal, output, signal, viewChild } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatRadioModule } from '@angular/material/radio';
import type {
  UserMcpOperationSummary,
  UserMcpSettings,
  UserMcpSettingsUpdate,
} from '@cacic-fct/event-manager-mcp-contracts';

type Changes = Omit<UserMcpSettingsUpdate, 'expectedVersion'>;
type OperationMode = 'AUTHORIZED' | 'REVIEW';

@Component({
  selector: 'app-mcp-permission-picker',
  imports: [MatButtonModule, MatCheckboxModule, MatFormFieldModule, MatInputModule, MatRadioModule],
  templateUrl: './mcp-permission-picker.html',
  styleUrl: './mcp-permission-picker.css',
})
export class McpPermissionPicker {
  private readonly heading = viewChild<ElementRef<HTMLElement>>('permissionHeading');

  focusHeading(): void {
    this.heading()?.nativeElement.focus();
  }

  readonly saved = input.required<UserMcpSettings>();
  readonly busy = input(false);
  readonly save = output<Changes>();

  protected readonly draft = linkedSignal(() => this.saved().mode);
  protected readonly overrides = linkedSignal(() => this.saved().operationModes);
  protected readonly advancedOpen = signal(false);
  protected readonly search = signal('');
  protected readonly catalog = httpResource<{ items: UserMcpOperationSummary[] }>(() =>
    this.advancedOpen() ? { url: '/api/mcp/user/operations', transferCache: false } : undefined,
  );
  protected readonly filteredOperations = computed(() => {
    if (!this.catalog.hasValue()) return [];
    const query = normalizeSearch(this.search().trim());
    return this.catalog
      .value()
      .items.filter((item) => normalizeSearch(item.title + ' ' + item.description).includes(query));
  });
  private readonly effectiveOverrides = computed(() => (this.draft() === 'DISABLED' ? {} : this.overrides()));
  protected readonly dirty = computed(() => {
    const saved = this.saved();
    const changes = this.effectiveOverrides();
    return (
      this.draft() !== saved.mode ||
      Object.keys(changes).length !== Object.keys(saved.operationModes).length ||
      Object.entries(changes).some(([key, value]) => saved.operationModes[key] !== value)
    );
  });
  protected readonly needsAcknowledgement = computed(
    () => this.draft() === 'AUTHORIZED' || Object.values(this.effectiveOverrides()).includes('AUTHORIZED'),
  );
  protected readonly acknowledged = linkedSignal(() => {
    this.draft();
    this.overrides();
    return false;
  });
  protected readonly options = [
    { mode: 'DISABLED', title: 'Somente leitura', description: 'Permite consultar seus dados.' },
    {
      mode: 'REVIEW',
      title: 'Revisar antes de aplicar',
      description: 'Você aprova ou recusa as propostas de alteração.',
    },
    {
      mode: 'AUTHORIZED',
      title: 'Permitir alterações diretas',
      description: 'O assistente pode alterar seus dados sem aprovação prévia.',
    },
  ] as const;

  protected changeOverride(operation: string, value: string): void {
    const changes: Record<string, OperationMode> = { ...this.overrides() };
    if (value === 'REVIEW' || value === 'AUTHORIZED') changes[operation] = value;
    else delete changes[operation];
    this.overrides.set(changes);
  }

  protected submit(): void {
    if (!this.dirty() || this.busy() || (this.needsAcknowledgement() && !this.acknowledged())) return;
    this.save.emit({
      mode: this.draft(),
      operationModes: this.effectiveOverrides(),
      responsibilityAcknowledged: this.acknowledged(),
    });
  }
}

function normalizeSearch(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('pt-BR');
}
