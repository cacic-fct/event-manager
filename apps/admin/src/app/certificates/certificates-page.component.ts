import { ADMIN_SHELL_CONTEXT } from '../shared/admin-shell-context';
import { DatePipe, DecimalPipe, isPlatformBrowser } from '@angular/common';
import { Component, DestroyRef, PLATFORM_ID, computed, effect, inject, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ReactiveFormsModule } from '@angular/forms';
import { FormField } from '@angular/forms/signals';
import { ActivatedRoute } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatDialogModule } from '@angular/material/dialog';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatListModule } from '@angular/material/list';
import { MatSelectModule } from '@angular/material/select';
import { MatTooltipModule } from '@angular/material/tooltip';
import { Permission } from '@cacic-fct/shared-permissions';
import { TwemojiComponent } from '@cacic-fct/shared-angular';
import { Certificate, CertificateConfig } from '@cacic-fct/event-manager-admin-contracts';
import {
  isFrozenEvent,
  isFrozenEventGroup,
  isFrozenFromDates,
  isFrozenMajorEvent,
} from '../resource-state/frozen-resource';
import { CertificateIssuancePanelComponent } from './certificate-issuance-panel.component';
import { CertificatesService } from './certificates.service';
import { PermissionsService } from '../permissions/permissions.service';
import { PersonSearchComponent } from '../people/person-search/person-search.component';
import { WorkspaceRecordComponent } from '../shared/workspace-record.component';
import { WorkspaceScopeComponent } from '../shared/workspace-scope.component';
import { WorkspacePendingChangesService } from '../app-shell/workspace-pending-changes.service';

@Component({
  selector: 'app-workspace-certificates-tab',
  imports: [
    DatePipe,
    DecimalPipe,
    CertificateIssuancePanelComponent,
    FormField,
    ReactiveFormsModule,
    MatButtonModule,
    MatDialogModule,
    MatCheckboxModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatListModule,
    MatSelectModule,
    MatTooltipModule,
    TwemojiComponent,
    PersonSearchComponent,
    WorkspaceRecordComponent,
    WorkspaceScopeComponent,
  ],
  templateUrl: './certificates-page.component.html',
  styleUrls: [
    '../app-shell/layout/page-layout.shared.scss',
    '../app-shell/layout/lists-layout.shared.scss',
    '../app-shell/layout/entity-permissions.shared.scss',
    '../app-shell/layout/forms-feedback.shared.scss',
  ],
})
export class CertificatesPageComponent {
  protected readonly inWorkspaceShell = inject(ADMIN_SHELL_CONTEXT, { optional: true }) ?? false;
  readonly workspace = inject(CertificatesService);
  private readonly pendingChanges = inject(WorkspacePendingChangesService);
  private readonly pendingRegistration = this.pendingChanges.register();
  private readonly destroyRef = inject(DestroyRef);
  private readonly isBrowser = isPlatformBrowser(inject(PLATFORM_ID));
  private readonly route = inject(ActivatedRoute);
  protected readonly permissions = inject(PermissionsService);
  protected readonly Permission = Permission;
  protected readonly routeTargetType = signal<string | null>(null);
  protected readonly folderEditorMode = signal<'create' | 'edit' | null>(null);
  protected readonly isStandalonePage = computed(() => {
    const targetType = this.routeTargetType();
    return targetType === null || targetType === 'other' || targetType === 'folder';
  });
  protected readonly showGenericTargetPicker = computed(() => !this.inWorkspaceShell && !this.isStandalonePage());

  constructor() {
    if (this.workspace.certificateTemplatesLoadState() === 'idle') {
      void this.workspace.loadCertificateTemplates();
    }
    effect((onCleanup) => {
      const configId = this.workspace.selectedCertificateConfig()?.id;
      untracked(() => this.workspace.resetIssuanceState());
      if (!configId) return;
      untracked(() => {
        void this.workspace.loadIssuanceState(configId);
      });
      if (this.isBrowser) {
        const polling = setInterval(() => {
          if (this.workspace.activeIssuanceRun()) void this.workspace.loadIssuanceState(configId);
        }, 5000);
        onCleanup(() => clearInterval(polling));
      }
    });
    effect(() => this.pendingRegistration.set(this.workspace.unsavedChanges()));
    this.destroyRef.onDestroy(() => this.pendingRegistration.destroy());
    this.route.paramMap.pipe(takeUntilDestroyed()).subscribe((params) => {
      const targetType = params.get('targetType');
      this.routeTargetType.set(targetType);
      this.folderEditorMode.set(null);
      void this.workspace.selectTargetByRoute(targetType, params.get('targetId'), params.get('configId'));
    });
  }

  protected startNewFolder(): void {
    this.workspace.startNewFolder();
    this.folderEditorMode.set('create');
  }

  protected startFolderEdit(): void {
    this.workspace.cancelFolderEdit();
    this.folderEditorMode.set('edit');
  }

  protected cancelFolderEdit(): void {
    this.workspace.cancelFolderEdit();
    this.folderEditorMode.set(null);
  }

  protected async saveFolder(): Promise<void> {
    if (await this.workspace.saveCertificateFolder()) {
      this.folderEditorMode.set(null);
    }
  }

  protected async allowCertificateIssuance(certificate: Certificate, heading: HTMLElement): Promise<void> {
    if (await this.workspace.allowCertificateIssuance(certificate)) {
      heading.focus();
    }
  }

  protected canEditSelectedTarget(): boolean {
    return (
      this.permissions.hasAny([
        Permission.Certificate.Issue,
        Permission.Certificate.Reissue,
        Permission.CertificateConfig.Create,
        Permission.CertificateConfig.Update,
      ]) &&
      (!this.selectedTargetFrozen() || this.permissions.has(Permission.Frozen.Update))
    );
  }

  protected canRemoveManualRecipient(): boolean {
    return (
      this.permissions.has(Permission.Certificate.Issue) &&
      this.permissions.canDelete(Permission.Certificate.Delete) &&
      (!this.selectedTargetFrozen() || this.permissions.has(Permission.Frozen.Delete))
    );
  }

  protected canDeleteConfig(config: CertificateConfig): boolean {
    return (
      this.permissions.canDelete(Permission.CertificateConfig.Delete) &&
      (!this.configTargetFrozen(config) || this.permissions.has(Permission.Frozen.Delete))
    );
  }

  protected canCloneConfig(config: CertificateConfig): boolean {
    return (
      this.permissions.hasAll([Permission.CertificateConfig.Read, Permission.CertificateConfig.Create]) &&
      (!this.configTargetFrozen(config) || this.permissions.has(Permission.Frozen.Update))
    );
  }

  protected canDeleteCertificate(certificate: Certificate): boolean {
    return (
      this.permissions.canDelete(Permission.Certificate.Delete) &&
      (!this.configTargetFrozen(certificate.config) || this.permissions.has(Permission.Frozen.Delete))
    );
  }

  private selectedTargetFrozen(): boolean {
    const target = this.workspace.selectedTarget();
    if (!target) {
      return false;
    }

    const scope = this.workspace.targetFiltersForm.controls.scope.value;
    if (scope === 'OTHER') {
      const config = this.workspace.selectedCertificateConfig();
      return config ? this.configTargetFrozen(config) : false;
    }

    if (scope === 'EVENT') {
      return isFrozenEvent(this.workspace.issuableEvents().find((eventItem) => eventItem.id === target.id));
    }

    if (scope === 'EVENT_GROUP') {
      const group = this.workspace.issuableEventGroups().find((eventGroup) => eventGroup.id === target.id);
      return isFrozenEventGroup(group, []);
    }

    return isFrozenMajorEvent(this.workspace.issuableMajorEvents().find((majorEvent) => majorEvent.id === target.id));
  }

  private configTargetFrozen(config: CertificateConfig): boolean {
    if (config.event) {
      return isFrozenEvent(config.event);
    }

    if (config.eventGroup) {
      return isFrozenEventGroup(config.eventGroup, []);
    }

    if (config.majorEvent) {
      return isFrozenMajorEvent(config.majorEvent);
    }

    if (config.scope === 'OTHER') {
      return isFrozenFromDates([config.createdAt]);
    }

    return this.selectedTargetFrozen();
  }
}
