import { EventCancellationDialog } from './dialogs/event-cancellation-dialog';
import type { EventCancellationPreview } from '@cacic-fct/event-manager-admin-contracts';
import { isFrozenMajorEvent } from '../resource-state/frozen-resource';
import { EventWorkspaceContextService } from '../event-workspace/event-workspace-context.service';
import { DestroyRef, Service, computed, inject, signal } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { Router } from '@angular/router';
import { Permission } from '@cacic-fct/shared-permissions';
import { normalizeTwitchChannel, normalizeYoutubeCode } from '@cacic-fct/shared-livestream';
import { compareIsoDateDesc } from '@cacic-fct/shared-utils';
import { firstValueFrom } from 'rxjs';
import {
  AttendanceEligibility,
  EventAudience,
  resolveAttendanceEligibility,
} from '@cacic-fct/shared-event-participation';
import { EventApiService } from '../graphql/event-api.service';
import { EventGroupApiService } from '../graphql/event-group-api.service';
import { MajorEventApiService } from '../graphql/major-event-api.service';
import { PublicationApiService } from '../graphql/publishing-api.service';
import {
  Event,
  EventDraft,
  EventGroup,
  EventInput,
  MajorEvent,
  MajorEventPriceTier,
  Person,
  PlacePreset,
  PlacePresetInput,
} from '@cacic-fct/event-manager-admin-contracts';
import { ConfirmationDialogComponent } from '../app-shell/dialogs/confirmation-dialog.component';
import { CloneAssetDialogComponent, CloneAssetDialogResult } from './dialogs/clone-asset-dialog.component';
import {
  EventDraftSelectorDialogComponent,
  EventDraftSelectorResult,
} from './dialogs/event-draft-selector-dialog.component';
import { PersonCreateDialogComponent } from '../people/dialogs/person-create-dialog.component';
import { AdminFeedbackService } from '../feedback/admin-feedback.service';
import { buildEventListFilters, resetEventFiltersForm } from '../event-filters/event-list-filters';
import {
  DEFAULT_DRAFT_EVENT_EMOJI,
  DEFAULT_DRAFT_EVENT_NAME,
  calculateDurationMinutes,
  createOnlineAttendanceCode,
  eventFromDraft,
  fromIsoToLocalInput,
  parseEventDraftPayload,
  resolveEventDates,
  toOptionalIsoDateTime,
  toOptionalNumber,
} from './event-form.helpers';
import {
  applyPagedResult,
  createWorkspaceListPagination,
  loadNextPage,
  loadPreviousPage,
  pageVariables,
  resetPagination,
} from '../pagination/list-pagination';
import { bindLiveSearch } from '../search/live-search';
import { EventPeopleService } from '../attendances/event-people.service';
import { PeopleApiService } from '../graphql/people-api.service';
import { EventFormStateService } from './event-form-state.service';
import { MajorEventsService } from '../major-events/major-events.service';
import { PermissionsService } from '../permissions/permissions.service';
import { PlacePresetsService } from '../places/place-presets.service';
import { ShellUiService } from '../app-shell/ui.service';
import {
  CUSTOM_PLACE_PRESET_ID,
  EventGroupResolution,
  findMatchingPlacePreset,
  getEventGroupCertificatePermissions,
  MajorEventResolution,
  resolveEventGroupSelectionInput,
  resolveMajorEventSelection,
  resolveMajorEventSelectionInput,
  uniquePlacePresets,
} from './event-selection.helpers';
import { createEventCloneDialogData } from './event-clone-dialog-data';
import {
  normalizeAudienceCourseCodes,
  type AudienceInvitationPerson,
  type AudienceParentRestriction,
} from '../shared/audience-editor/audience-editor.models';

type CreationPublicationAction = 'DRAFT' | 'PUBLISH' | 'SCHEDULE';
type EventSelectionOptions = { draftId?: string; forceOriginal?: boolean; skipIfCurrent?: boolean };
type DraftSelectionResult = EventDraft | null | undefined;
const AUDIENCE_PERSON_LOOKUP_BATCH_SIZE = 50;
export class CreationParentError extends Error {}
export interface CreationParentSummary {
  kind: 'group' | 'major-event';
  id: string;
  name: string;
  emoji: string;
}

@Service()
export class EventsService {
  private readonly workspaceContext = inject(EventWorkspaceContextService);
  private selectionRequest = 0;
  private loadedSelectionId: string | null = null;
  private readonly api = inject(EventApiService);
  private readonly publicationApi = inject(PublicationApiService);
  private readonly eventGroupsApi = inject(EventGroupApiService);
  private readonly majorEventsApi = inject(MajorEventApiService);
  private readonly eventPeople = inject(EventPeopleService);
  private readonly peopleApi = inject(PeopleApiService);
  private readonly snackbar = inject(MatSnackBar);
  private readonly feedback = inject(AdminFeedbackService);
  private readonly formState = inject(EventFormStateService);
  private readonly dialog = inject(MatDialog);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private readonly majorEventsService = inject(MajorEventsService);
  private readonly permissions = inject(PermissionsService);
  readonly placePresetsService = inject(PlacePresetsService);
  private readonly ui = inject(ShellUiService);

  readonly majorEvents = this.majorEventsService.majorEvents;
  readonly loading = this.ui.loading;

  readonly events = signal<Event[]>([]);
  readonly eventDraftsByEventId = signal<Record<string, EventDraft[]>>({});
  readonly eventsPagination = createWorkspaceListPagination();
  readonly selectedEvent = signal<Event | null>(null);
  readonly selectedEventDraft = signal<EventDraft | null>(null);
  readonly selectedMajorEvent = signal<MajorEvent | null>(null);
  readonly selectedEventGroup = signal<EventGroup | null>(null);
  readonly eventLecturers = signal<{ personId: string; name: string }[]>([]);
  readonly eventAttendanceCollectors = signal<{ personId: string; name: string }[]>([]);
  readonly eventAudienceInvitations = signal<AudienceInvitationPerson[]>([]);
  readonly selectedEventGroupName = signal('');
  readonly selectedEventGroupAllowsCertificates = signal<boolean | null>(true);
  readonly selectedEventGroupAllowsNonPayingCertificates = signal<boolean | null>(true);
  readonly selectedEventGroupAllowsNonSubscribedCertificates = signal<boolean | null>(true);
  readonly selectedMajorEventName = signal('');
  readonly attendancePriceTiers = signal<MajorEventPriceTier[]>([]);
  readonly majorEventSearchResults = signal<MajorEvent[]>([]);
  readonly eventGroupSearchResults = signal<EventGroup[]>([]);
  readonly placePresetSuggestions = signal<PlacePreset[]>([]);
  readonly lecturerSearchResults = signal<Person[]>([]);
  readonly attendanceCollectorSearchResults = signal<Person[]>([]);
  readonly groupLecturerSuggestions = signal<Person[]>([]);
  readonly suggestedGroupLecturers = computed(() => {
    const linkedPersonIds = new Set(this.eventLecturers().map((lecturer) => lecturer.personId));
    return this.groupLecturerSuggestions().filter((person) => !linkedPersonIds.has(person.id));
  });

  readonly eventFiltersForm = this.formState.createEventFiltersForm();
  readonly eventForm = this.formState.createEventForm();
  readonly emptyGroupQuery = signal('');
  readonly emptyMajorQuery = signal('');
  readonly majorEventLookupForm = this.formState.createLookupForm();
  readonly eventGroupLookupForm = this.formState.createLookupForm();
  readonly lecturerLookupForm = this.formState.createLookupForm(true);
  readonly attendanceCollectorLookupForm = this.formState.createLookupForm(true);
  private readonly editorRevision = signal(0);
  private readonly editorBaseline = signal('');
  readonly unsavedChanges = computed(() => {
    this.editorRevision();
    return this.editorBaseline() !== this.editorSignature();
  });

  constructor() {
    bindLiveSearch({
      control: this.eventFiltersForm,
      destroyRef: this.destroyRef,
      search: () => this.loadEvents(),
    });
    bindLiveSearch({
      control: this.majorEventLookupForm.controls.query,
      destroyRef: this.destroyRef,
      search: () => this.searchMajorEventsForEvent(),
    });
    bindLiveSearch({
      control: this.eventGroupLookupForm.controls.query,
      destroyRef: this.destroyRef,
      search: () => this.searchEventGroupsForEvent(),
    });
    bindLiveSearch({
      control: this.eventForm.controls.locationName,
      destroyRef: this.destroyRef,
      search: () => this.searchPlacePresetSuggestions(),
    });
    bindLiveSearch({
      control: this.lecturerLookupForm.controls.query,
      destroyRef: this.destroyRef,
      search: () => this.searchLecturerCandidates(),
    });
    bindLiveSearch({
      control: this.attendanceCollectorLookupForm.controls.query,
      destroyRef: this.destroyRef,
      search: () => this.searchAttendanceCollectorCandidates(),
    });
    this.syncOnlineAttendanceControls();
    this.syncLocationPresetControl();
    this.eventForm.controls.isOnlineAttendanceAllowed.valueChanges.subscribe(() => this.syncOnlineAttendanceControls());
    this.eventForm.controls.shouldIssueCertificate.valueChanges.subscribe(() => this.syncCertificateControl());
    this.eventForm.controls.latitude.valueChanges.subscribe(() => this.syncLocationPresetControl());
    this.eventForm.controls.longitude.valueChanges.subscribe(() => this.syncLocationPresetControl());
    this.eventForm.controls.locationDescription.valueChanges.subscribe(() => this.syncLocationPresetControl());
    this.eventForm.controls.locationName.valueChanges.subscribe(() => this.syncLocationPresetControl());
    this.eventForm.controls.isVirtual.valueChanges.subscribe(() => this.syncLocationPresetControl());
    this.eventForm.valueChanges.subscribe(() => this.editorRevision.update((revision) => revision + 1));
    this.captureEditorBaseline();
  }

  setEventAudienceInvitations(people: readonly AudienceInvitationPerson[]): void {
    this.eventAudienceInvitations.set([...people]);
  }

  shouldManageAttendanceInvitations(): boolean {
    return (
      this.eventForm.controls.audience.value === EventAudience.INVITATION_ONLY ||
      this.resolveEffectiveAttendanceEligibility() === AttendanceEligibility.INVITED_ONLY
    );
  }

  audiencePublicationError(): string | null {
    return this.shouldManageAttendanceInvitations() && this.eventAudienceInvitations().length === 0
      ? 'Para publicar ou agendar, adicione ao menos uma pessoa convidada. O rascunho privado pode ser salvo sem convites.'
      : null;
  }

  audiencePublicationBlocked(): boolean {
    return this.audiencePublicationError() !== null;
  }

  audienceParentRestrictions(): AudienceParentRestriction[] {
    const restrictions: AudienceParentRestriction[] = [];
    const event = this.selectedEvent();
    const eventGroupId = this.eventForm.controls.eventGroupId.value;
    const eventGroup =
      this.selectedEventGroup() ??
      (event?.eventGroup?.id === eventGroupId ? event.eventGroup : null) ??
      this.eventGroupSearchResults().find((item) => item.id === eventGroupId);
    const majorEventId = this.eventForm.controls.majorEventId.value || eventGroup?.majorEventId || '';
    const majorEvent =
      (this.selectedMajorEvent()?.id === majorEventId ? this.selectedMajorEvent() : null) ??
      (event?.majorEvent?.id === majorEventId ? event.majorEvent : null) ??
      this.majorEventSearchResults().find((item) => item.id === majorEventId) ??
      this.majorEvents().find((item) => item.id === majorEventId);

    if (majorEvent) {
      restrictions.push({
        label: `Grande evento “${majorEvent.name}”`,
        audience: majorEvent.audience,
        audienceCourseCodes: majorEvent.audienceCourseCodes,
        attendanceEligibility: majorEvent.attendanceEligibility,
      });
    }
    if (eventGroup) {
      restrictions.push({
        label: `Grupo “${eventGroup.name}”`,
        audience: eventGroup.audience,
        audienceCourseCodes: eventGroup.audienceCourseCodes,
        attendanceEligibility: eventGroup.attendanceEligibility,
      });
    }

    return restrictions;
  }

  private resolveEffectiveAttendanceEligibility(): AttendanceEligibility {
    const eventGroup = this.selectedEventGroup();
    const majorEventId = this.eventForm.controls.majorEventId.value || eventGroup?.majorEventId || null;
    const majorEvent =
      (this.selectedMajorEvent()?.id === majorEventId ? this.selectedMajorEvent() : null) ??
      this.majorEvents().find((item) => item.id === majorEventId) ??
      null;
    return resolveAttendanceEligibility({
      attendanceEligibility: this.eventForm.controls.attendanceEligibility.value,
      eventGroup: eventGroup ? { attendanceEligibility: eventGroup.attendanceEligibility } : null,
      majorEventId,
      majorEvent: majorEvent ? { attendanceEligibility: majorEvent.attendanceEligibility } : null,
    });
  }

  async loadEvents(): Promise<void> {
    const items = await firstValueFrom(
      this.api.listEvents({
        ...buildEventListFilters(this.eventFiltersForm.value),
        ...pageVariables(this.eventsPagination.pageIndex()),
      }),
    );
    const events = applyPagedResult(items, this.eventsPagination);
    this.events.set(events);
    await this.loadDraftsForEvents(events.map((eventItem) => eventItem.id));
  }

  async loadMajorEventsForEvent(): Promise<void> {
    if (!this.permissions.has(Permission.MajorEvent.Read)) {
      this.majorEventSearchResults.set([]);
      return;
    }

    await this.searchMajorEventsForEvent();
  }

  async applyEventFilters(): Promise<void> {
    resetPagination(this.eventsPagination);
    await this.loadEvents();
  }

  async resetEventFilters(): Promise<void> {
    resetEventFiltersForm(this.eventFiltersForm, { emitEvent: false });
    resetPagination(this.eventsPagination);
    await this.loadEvents();
  }

  async previousEventsPage(): Promise<void> {
    await loadPreviousPage(this.eventsPagination, () => this.loadEvents());
  }

  async nextEventsPage(): Promise<void> {
    await loadNextPage(this.eventsPagination, () => this.loadEvents());
  }

  async selectEvent(eventItem: Pick<Event, 'id'>): Promise<void> {
    if (await this.selectEventById(eventItem.id)) {
      void this.router.navigate(['/event-workspace', 'event', eventItem.id, 'settings']);
    }
  }

  async selectEventDraft(eventItem: Event, draft: EventDraft): Promise<void> {
    if (await this.selectEventById(eventItem.id, { draftId: draft.id })) {
      void this.router.navigate(['/event-workspace', 'event', eventItem.id, 'settings']);
    }
  }

  async selectEventById(eventId: string, options: EventSelectionOptions = {}): Promise<boolean> {
    const request = ++this.selectionRequest;
    this.emptyMajorQuery.set('');
    this.emptyGroupQuery.set('');
    if (
      options.skipIfCurrent &&
      this.loadedSelectionId === eventId &&
      this.selectedEvent()?.id === eventId &&
      !options.draftId &&
      !options.forceOriginal
    ) {
      return true;
    }

    this.loadedSelectionId = null;
    const eventDetails = await firstValueFrom(this.api.getEvent(eventId));
    if (request !== this.selectionRequest) {
      return false;
    }
    const canLoadDrafts = !eventDetails.canceledAt && this.permissions.canEdit(Permission.Event.Update);
    const drafts = canLoadDrafts ? await firstValueFrom(this.api.listEventDrafts({ sourceEventId: eventId })) : [];
    if (request !== this.selectionRequest) {
      return false;
    }
    this.mergeDraftsForEvent(eventId, drafts);

    const selectedDraft = await this.resolveDraftSelection(eventDetails, drafts, options);
    if (selectedDraft === undefined || request !== this.selectionRequest) {
      return false;
    }

    await this.populateEventForm(
      selectedDraft ? eventFromDraft(eventDetails, selectedDraft) : eventDetails,
      selectedDraft ? this.draftInvitationPersonIds(selectedDraft) : undefined,
      request,
    );
    if (request !== this.selectionRequest) {
      return false;
    }
    this.selectedEvent.set(eventDetails);
    this.selectedEventDraft.set(selectedDraft);
    this.eventGroupSearchResults.set([]);
    await Promise.all([this.loadEventLecturers(eventId), this.loadEventAttendanceCollectors(eventId)]);
    if (request !== this.selectionRequest) {
      return false;
    }
    await this.loadGroupLecturerSuggestions();
    if (request === this.selectionRequest) {
      this.loadedSelectionId = eventId;
      this.captureEditorBaseline();
    }
    return request === this.selectionRequest;
  }

  async discardChanges(
    creationParents: { majorEventId?: string | null; eventGroupId?: string | null } = {},
  ): Promise<void> {
    const eventId = this.selectedEvent()?.id;
    if (!eventId) {
      await this.initializeNewEvent(creationParents);
      return;
    }
    const draftId = this.selectedEventDraft()?.id;
    this.loadedSelectionId = null;
    await this.selectEventById(eventId, { draftId, forceOriginal: !draftId });
  }

  resetEventForm(navigate = true): void {
    this.selectionRequest++;
    this.loadedSelectionId = null;
    if (navigate) {
      void this.router.navigate(['/event-workspace/new/event']);
    }
    this.selectedEvent.set(null);
    this.selectedEventDraft.set(null);
    this.selectedMajorEvent.set(null);
    this.selectedEventGroup.set(null);
    this.eventLecturers.set([]);
    this.eventAttendanceCollectors.set([]);
    this.eventAudienceInvitations.set([]);
    this.selectedMajorEventName.set('');
    this.attendancePriceTiers.set([]);
    this.eventGroupSearchResults.set([]);
    this.groupLecturerSuggestions.set([]);
    this.attendanceCollectorSearchResults.set([]);
    this.placePresetSuggestions.set([]);
    this.eventGroupLookupForm.reset(
      {
        query: '',
      },
      { emitEvent: false },
    );
    this.majorEventLookupForm.reset(
      {
        query: '',
      },
      { emitEvent: false },
    );
    void this.loadMajorEventsForEvent();
    this.selectedEventGroupName.set('');
    this.selectedEventGroupAllowsCertificates.set(true);
    this.selectedEventGroupAllowsNonPayingCertificates.set(true);
    this.selectedEventGroupAllowsNonSubscribedCertificates.set(true);
    this.eventForm.reset({
      id: '',
      name: '',
      creditDisplayMode: 'hours',
      creditValue: null,
      startDate: '',
      endDate: '',
      emoji: '',
      type: 'OTHER',
      description: '',
      shortDescription: '',
      latitude: '',
      longitude: '',
      locationDescription: '',
      locationName: '',
      locationInternalNotes: '',
      isVirtual: false,
      locationPresetId: CUSTOM_PLACE_PRESET_ID,
      majorEventId: '',
      eventGroupId: '',
      audience: EventAudience.PUBLIC,
      audienceCourseCodes: [],
      allowSubscription: false,
      interestEnabled: false,
      attendanceEligibility: null,
      requiresImageLicenseAgreement: false,
      subscriptionStartDate: '',
      subscriptionEndDate: '',
      slots: '',
      autoSubscribe: false,
      shouldIssueCertificate: false,
      shouldIssueCertificateForNonPayingAttendees: false,
      shouldIssueCertificateForNonSubscribedAttendees: false,
      regularAttendancePriceTierIds: [],
      shouldCollectAttendance: false,
      shouldAllowOralAttendance: false,
      isOnlineAttendanceAllowed: false,
      shouldProvideSubscriberListToLecturer: false,
      onlineAttendanceCode: '',
      onlineAttendanceStartDate: '',
      onlineAttendanceEndDate: '',
      isPubliclyListed: true,
      displayLecturerProfile: true,
      youtubeCode: '',
      twitchChannel: '',
      buttonText: '',
      buttonLink: '',
    });
    this.syncOnlineAttendanceControls();
    this.syncCertificateControl();
    this.captureEditorBaseline();
  }

  async initializeNewEvent(
    parents: { majorEventId?: string | null; eventGroupId?: string | null } = {},
  ): Promise<CreationParentSummary[]> {
    this.resetEventForm(false);
    const request = this.selectionRequest;
    const group = parents.eventGroupId
      ? await firstValueFrom(this.eventGroupsApi.getEventGroup(parents.eventGroupId))
      : null;
    if (group?.majorEventId && parents.majorEventId && group.majorEventId !== parents.majorEventId) {
      throw new CreationParentError('O grupo pertence a outro grande evento.');
    }
    const majorEventId = group?.majorEventId ?? parents.majorEventId;
    const major = majorEventId ? await firstValueFrom(this.majorEventsApi.getMajorEvent(majorEventId)) : null;
    if (request !== this.selectionRequest) {
      return [];
    }
    if (major && isFrozenMajorEvent(major) && !this.permissions.has(Permission.Frozen.Update)) {
      throw new CreationParentError(
        'Este grande evento está congelado. É necessária permissão para alterar recursos antigos.',
      );
    }
    const summary: CreationParentSummary[] = [];
    if (major) {
      this.assignMajorEventToEvent(major);
      this.majorEventSearchResults.set([major]);
      summary.push({ kind: 'major-event', id: major.id, name: major.name, emoji: major.emoji });
    }
    if (group) {
      this.assignEventGroupToEvent(group);
      this.eventGroupSearchResults.set([group]);
      summary.push({ kind: 'group', id: group.id, name: group.name, emoji: group.emoji });
    }
    this.captureEditorBaseline();
    return summary;
  }

  randomizeOnlineAttendanceCode(): void {
    this.eventForm.controls.onlineAttendanceCode.setValue(createOnlineAttendanceCode());
  }

  async saveEvent(action: CreationPublicationAction = 'DRAFT'): Promise<void> {
    const saveRequest = this.selectionRequest;
    this.normalizeYoutubeCodeInput();
    this.normalizeTwitchChannelInput();
    if (this.hasInvalidLivestreamIdentifiers()) {
      return;
    }

    if (this.hasInvalidDateRange()) {
      this.eventForm.markAllAsTouched();
      return;
    }

    if ((action === 'PUBLISH' || action === 'SCHEDULE') && this.audiencePublicationBlocked()) {
      return;
    }

    if (action === 'PUBLISH' && this.eventForm.invalid) {
      this.eventForm.markAllAsTouched();
      return;
    }

    const eventId = this.eventForm.controls.id.value;
    const payload = this.buildEventPayload(!eventId, { allowIncompleteDraft: action !== 'PUBLISH' });
    const manualPlace = this.buildManualPlacePresetPayload();
    const selectedEvent = this.selectedEvent();
    const selectedDraft = this.selectedEventDraft();

    this.ui.loading.set(true);
    try {
      if (eventId && selectedEvent?.canceledAt) {
        await firstValueFrom(this.api.updateEvent(eventId, payload));
        if (saveRequest === this.selectionRequest && (await this.selectEventById(eventId, { forceOriginal: true }))) {
          this.syncWorkspaceContext(this.selectedEvent());
          this.snackbar.open('Alterações salvas. O evento continua cancelado.', 'Fechar', { duration: 3000 });
        }
        return;
      }
      if (eventId && selectedEvent && (selectedDraft || this.shouldSaveSeparateDraft(selectedEvent, action))) {
        const savedDraft = await firstValueFrom(
          this.api.saveEventDraft({
            sourceEventId: selectedEvent.id,
            draftId: selectedDraft?.id,
            input: payload,
          }),
        );
        if (saveRequest === this.selectionRequest) {
          this.selectedEventDraft.set(savedDraft);
        }
        this.mergeDraftsForEvent(selectedEvent.id, [
          savedDraft,
          ...this.draftsForEvent(selectedEvent.id).filter((draft) => draft.id !== savedDraft.id),
        ]);

        if (manualPlace) {
          await this.placePresetsService.ensurePresetForManualLocation(manualPlace);
        }

        if (action === 'PUBLISH') {
          await firstValueFrom(this.api.applyEventDraft(savedDraft.id));
          this.snackbar.open('Rascunho aplicado à publicação.', 'Fechar', { duration: 2500 });
          await this.loadEvents();
          if (
            saveRequest === this.selectionRequest &&
            (await this.selectEventById(selectedEvent.id, { forceOriginal: true }))
          ) {
            this.syncWorkspaceContext(this.selectedEvent());
          }
          return;
        }

        this.snackbar.open('Rascunho salvo sem alterar a publicação.', 'Fechar', { duration: 3500 });
        await this.loadEvents();
        if (saveRequest === this.selectionRequest) {
          this.captureEditorBaseline();
        }
        if (action === 'SCHEDULE' && saveRequest === this.selectionRequest) {
          void this.router.navigate(this.eventPublicationRoute(selectedEvent.id));
        }
        return;
      }

      let savedEventId;
      const publishesExistingEvent = Boolean(eventId && action === 'PUBLISH');
      if (eventId) {
        const updated = await firstValueFrom(
          this.api.updateEvent(eventId, publishesExistingEvent ? { ...payload, publishAfterUpdate: true } : payload),
        );
        savedEventId = updated.id;
      } else {
        const created = await firstValueFrom(this.api.createEvent(payload));
        savedEventId = created.id;
      }

      if (saveRequest === this.selectionRequest) {
        this.eventForm.controls.id.setValue(savedEventId, { emitEvent: false });
      }
      if (manualPlace) {
        await this.placePresetsService.ensurePresetForManualLocation(manualPlace);
      }

      if (action === 'PUBLISH') {
        if (!publishesExistingEvent) {
          await firstValueFrom(
            this.publicationApi.setPublicationState({
              targetType: 'EVENT',
              targetId: savedEventId,
              state: 'PUBLISHED',
            }),
          );
        }
        this.snackbar.open('Evento publicado.', 'Fechar', { duration: 2500 });
      } else {
        await firstValueFrom(
          this.publicationApi.setPublicationState({
            targetType: 'EVENT',
            targetId: savedEventId,
            state: 'DRAFT',
          }),
        );
        this.snackbar.open(action === 'SCHEDULE' ? 'Evento salvo como rascunho.' : 'Rascunho salvo.', 'Fechar', {
          duration: 2500,
        });
      }

      await this.loadEvents();
      if (saveRequest !== this.selectionRequest) {
        return;
      }
      if (action === 'SCHEDULE') {
        this.captureEditorBaseline();
        void this.router.navigate(this.eventPublicationRoute(savedEventId));
        return;
      }
      if (saveRequest !== this.selectionRequest) {
        return;
      }
      if (!(await this.selectEventById(savedEventId, { forceOriginal: true }))) {
        return;
      }
      this.syncWorkspaceContext(this.selectedEvent());
      void this.router.navigate(['/event-workspace', 'event', savedEventId, 'settings']);
    } catch (error) {
      this.feedback.error(error, 'Não foi possível salvar o evento.');
    } finally {
      this.ui.loading.set(false);
    }
  }

  openEventPublication(): void {
    const selectedEvent = this.selectedEvent();
    if (!selectedEvent) {
      return;
    }

    void this.router.navigate(this.eventPublicationRoute(selectedEvent.id));
  }

  openEventForms(): void {
    const selectedEvent = this.selectedEvent();
    if (!selectedEvent) {
      return;
    }

    void this.router.navigate(['/forms', 'event', selectedEvent.id]);
  }

  async cancelEvent(event: Event): Promise<void> {
    if (this.unsavedChanges()) {
      this.snackbar.open('Salve ou descarte as alterações antes de cancelar a atividade.', 'Fechar');
      return;
    }
    const result = await firstValueFrom(
      this.dialog
        .open<EventCancellationDialog, unknown, EventCancellationPreview>(EventCancellationDialog, {
          width: '38rem',
          maxWidth: '95vw',
          data: {
            id: event.id,
            name: event.name,
            emoji: event.emoji,
            startDate: event.startDate,
            canMove: this.permissions.hasAll([Permission.Subscription.Update, Permission.Subscription.Create]),
          },
        })
        .afterClosed(),
    );
    if (!result) return;
    this.snackbar.open('Atividade cancelada. Inscrições transferidas: ' + result.moving + '.', 'Fechar');
    if (this.selectedEvent()?.id === event.id) {
      this.resetEventForm(false);
      void this.router.navigate(['/event-workspace']);
    }
    await this.loadEvents();
  }

  async deleteEventFromList(eventItem: Event): Promise<void> {
    await this.deleteEventById(eventItem.id);
  }

  async chooseSelectedEventVersion(): Promise<void> {
    const selectedEvent = this.selectedEvent();
    if (!selectedEvent) {
      return;
    }

    const drafts = await firstValueFrom(this.api.listEventDrafts({ sourceEventId: selectedEvent.id }));
    this.mergeDraftsForEvent(selectedEvent.id, drafts);
    const selection = await this.openDraftSelector(selectedEvent, drafts);
    if (!selection) {
      return;
    }

    this.selectedEventDraft.set(selection.kind === 'draft' ? selection.draft : null);
    await this.populateEventForm(
      selection.kind === 'draft' ? eventFromDraft(selectedEvent, selection.draft) : selectedEvent,
      selection.kind === 'draft' ? this.draftInvitationPersonIds(selection.draft) : undefined,
    );
    this.captureEditorBaseline();
  }

  async deleteDraftsForSelectedEvent(): Promise<void> {
    const selectedEvent = this.selectedEvent();
    if (!selectedEvent || this.draftsForEvent(selectedEvent.id).length === 0) {
      return;
    }

    const confirmed = await this.confirm({
      title: 'Excluir rascunhos?',
      message: 'Todos os rascunhos deste evento serão excluídos permanentemente. A publicação atual não será alterada.',
      confirmLabel: 'Excluir rascunhos',
    });
    if (!confirmed) {
      return;
    }

    this.ui.loading.set(true);
    try {
      await firstValueFrom(this.api.deleteEventDraftsForEvent(selectedEvent.id));
      this.mergeDraftsForEvent(selectedEvent.id, []);
      this.selectedEventDraft.set(null);
      await this.populateEventForm(selectedEvent);
      this.snackbar.open('Rascunhos excluídos.', 'Fechar', { duration: 2500 });
      await this.loadEvents();
    } catch (error) {
      this.feedback.error(error, 'Não foi possível excluir os rascunhos.');
    } finally {
      this.ui.loading.set(false);
    }
  }

  draftsForEvent(eventId: string | null | undefined): EventDraft[] {
    return eventId ? (this.eventDraftsByEventId()[eventId] ?? []) : [];
  }

  async cloneEvent(eventItem: Event): Promise<void> {
    const result = await this.openCloneDialog(eventItem);
    if (!result) {
      return;
    }

    this.ui.loading.set(true);
    try {
      const created = await firstValueFrom(
        this.api.cloneEvent(eventItem.id, {
          name: result.name,
          parts: {
            lecturers: Boolean(result.parts.lecturers),
            certificateConfig: Boolean(result.parts.certificateConfig),
            subscriptionSettings: Boolean(result.parts.subscriptionSettings),
            attendanceSettings: Boolean(result.parts.attendanceSettings),
            attendances: Boolean(result.parts.attendances),
            place: Boolean(result.parts.place),
            visibility: Boolean(result.parts.visibility),
          },
        }),
      );
      this.snackbar.open('Evento duplicado.', 'Fechar', { duration: 2500 });
      await this.loadEvents();
      if (await this.selectEventById(created.id)) {
        void this.router.navigate(['/event-workspace', 'event', created.id, 'settings']);
      }
    } catch (error) {
      this.feedback.error(error, 'Não foi possível duplicar o evento.');
    } finally {
      this.ui.loading.set(false);
    }
  }

  async searchEventGroupsForEvent(): Promise<void> {
    const request = this.selectionRequest;
    this.emptyGroupQuery.set('');
    const query = this.eventGroupLookupForm.controls.query.value.trim();
    if (!query) {
      this.eventGroupSearchResults.set([]);
      return;
    }

    const results = await firstValueFrom(this.eventGroupsApi.listEventGroups({ query, take: 20 }));
    if (request === this.selectionRequest && this.eventGroupLookupForm.controls.query.value.trim() === query) {
      this.eventGroupSearchResults.set(results);
      this.emptyGroupQuery.set(results.length ? '' : query);
    }
  }

  async searchMajorEventsForEvent(): Promise<void> {
    this.emptyMajorQuery.set('');
    const request = this.selectionRequest;
    if (!this.permissions.has(Permission.MajorEvent.Read)) {
      this.majorEventSearchResults.set([]);
      return;
    }

    const query = this.majorEventLookupForm.controls.query.value.trim();
    const filters = query
      ? { query, take: 50 }
      : {
          endDateFrom: new Date().toISOString(),
          take: 50,
        };
    const results = await firstValueFrom(this.majorEventsApi.listMajorEvents(filters));
    if (request === this.selectionRequest && this.majorEventLookupForm.controls.query.value.trim() === query) {
      this.majorEventSearchResults.set(results);
      this.emptyMajorQuery.set(results.length ? '' : query);
    }
  }

  assignMajorEventToEvent(majorEvent: MajorEvent): void {
    if (this.eventForm.controls.majorEventId.value !== majorEvent.id) {
      this.eventForm.controls.regularAttendancePriceTierIds.setValue([]);
    }
    this.eventForm.controls.majorEventId.setValue(majorEvent.id);
    this.applySelectedMajorEvent(majorEvent, { hasMajorEvent: true });
    this.majorEventLookupForm.controls.query.setValue(majorEvent.name, { emitEvent: false });
  }

  clearMajorEventFromEvent(): void {
    this.eventForm.controls.regularAttendancePriceTierIds.setValue([]);
    this.eventForm.controls.majorEventId.setValue('');
    this.applySelectedMajorEvent(null, { hasMajorEvent: false });
    this.majorEventLookupForm.controls.query.setValue('', { emitEvent: false });
    void this.loadMajorEventsForEvent();
  }

  assignEventGroupToEvent(group: EventGroup): void {
    const currentMajorEventId = this.eventForm.controls.majorEventId.value;
    if (group.majorEventId && currentMajorEventId && currentMajorEventId !== group.majorEventId) {
      this.feedback.error(
        new Error('Um grupo vinculado a um grande evento não pode ser associado a um evento de outro grande evento.'),
        'Não foi possível vincular o grupo ao evento.',
      );
      return;
    }

    if (group.majorEventId && !currentMajorEventId) {
      this.eventForm.controls.majorEventId.setValue(group.majorEventId);
      const majorEvent = this.majorEvents().find((item) => item.id === group.majorEventId) ?? null;
      this.applySelectedMajorEvent(majorEvent, { hasMajorEvent: true });
      this.majorEventLookupForm.controls.query.setValue(majorEvent?.name ?? '', { emitEvent: false });
    }

    this.eventForm.controls.eventGroupId.setValue(group.id);
    this.selectedEventGroup.set(group);
    this.applySelectedEventGroup(group, { hasEventGroup: true });
    this.syncCertificateControl();
    this.eventGroupSearchResults.set([]);
    void this.loadGroupLecturerSuggestions();
  }

  clearEventGroupFromEvent(): void {
    this.eventForm.controls.eventGroupId.setValue('');
    this.selectedEventGroup.set(null);
    this.applySelectedEventGroup(null, { hasEventGroup: false });
    this.syncCertificateControl();
    this.eventGroupSearchResults.set([]);
    this.groupLecturerSuggestions.set([]);
  }

  async searchPlacePresetSuggestions(): Promise<void> {
    if (!this.permissions.has(Permission.PlacePreset.Read)) {
      this.placePresetSuggestions.set([]);
      return;
    }

    const query = this.eventForm.controls.locationName.value.trim();
    if (!query) {
      this.placePresetSuggestions.set([]);
      this.syncLocationPresetControl();
      return;
    }

    this.placePresetSuggestions.set(await this.placePresetsService.searchPlacePresets(query, 8));
    this.syncLocationPresetControl();
  }

  applyPlacePreset(placeId: string): void {
    this.eventForm.controls.locationPresetId.setValue(placeId);
    if (placeId === CUSTOM_PLACE_PRESET_ID) {
      return;
    }

    const place = this.allKnownPlacePresets().find((preset) => preset.id === placeId);
    if (!place) {
      return;
    }

    this.eventForm.controls.latitude.setValue(place.latitude?.toString() ?? '', { emitEvent: false });
    this.eventForm.controls.longitude.setValue(place.longitude?.toString() ?? '', { emitEvent: false });
    this.eventForm.patchValue(
      {
        locationName: place.name,
        locationDescription: place.locationDescription ?? '',
        locationInternalNotes: place.internalNotes ?? '',
        isVirtual: false,
      },
      { emitEvent: false },
    );
    this.placePresetSuggestions.set([place]);
    this.syncLocationPresetControl();
  }

  displayPlacePresetSuggestion(placeId: string): string {
    if (!placeId || placeId === CUSTOM_PLACE_PRESET_ID) {
      return '';
    }

    const place = [...this.placePresetsService.placePresets(), ...this.placePresetSuggestions()].find(
      (preset) => preset.id === placeId,
    );
    return place?.name || placeId;
  }

  eventGroupNameById(groupId: string): string {
    if (!groupId) {
      return 'Nenhum grupo selecionado';
    }

    return (
      (this.selectedEventGroupName() || this.eventGroupSearchResults().find((group) => group.id === groupId)?.name) ??
      this.selectedEvent()?.eventGroup?.name ??
      groupId
    );
  }

  majorEventNameById(majorEventId: string): string {
    if (!majorEventId) {
      return 'Nenhum grande evento selecionado';
    }

    return (
      (this.selectedMajorEventName() ||
        this.majorEventSearchResults().find((majorEvent) => majorEvent.id === majorEventId)?.name) ??
      this.selectedEvent()?.majorEvent?.name ??
      this.majorEvents().find((majorEvent) => majorEvent.id === majorEventId)?.name ??
      majorEventId
    );
  }

  async searchLecturerCandidates(): Promise<void> {
    const query = this.lecturerLookupForm.controls.query.value.trim();
    if (!query) {
      this.lecturerSearchResults.set([]);
      return;
    }
    this.lecturerSearchResults.set(await this.searchPeopleCandidates(query, 10));
  }

  async createAndAddLecturer(): Promise<void> {
    const selectedEvent = this.selectedEvent();
    if (this.isEditingSelectedDraft()) {
      this.showDraftRelationWarning();
      return;
    }

    const dialogRef = this.dialog.open(PersonCreateDialogComponent, {
      width: '48rem',
      maxWidth: '95vw',
    });
    const person = await firstValueFrom(dialogRef.afterClosed());
    if (!person) {
      return;
    }

    if (!selectedEvent) {
      this.addPendingLecturer(person);
      return;
    }

    await this.eventPeople.addLecturer(selectedEvent.id, person.id);
    await this.loadEventLecturers(selectedEvent.id);
  }

  async addLecturer(person: Person): Promise<void> {
    const selectedEvent = this.selectedEvent();
    if (this.isEditingSelectedDraft()) {
      this.showDraftRelationWarning();
      return;
    }

    if (!selectedEvent) {
      this.addPendingLecturer(person);
      return;
    }
    await this.eventPeople.addLecturer(selectedEvent.id, person.id);
    await this.loadEventLecturers(selectedEvent.id);
  }

  async removeLecturer(personId: string): Promise<void> {
    const selectedEvent = this.selectedEvent();
    if (this.isEditingSelectedDraft()) {
      this.showDraftRelationWarning();
      return;
    }

    if (!selectedEvent) {
      this.eventLecturers.update((lecturers) => lecturers.filter((lecturer) => lecturer.personId !== personId));
      return;
    }
    await this.eventPeople.removeLecturer(selectedEvent.id, personId);
    await this.loadEventLecturers(selectedEvent.id);
  }

  async searchAttendanceCollectorCandidates(): Promise<void> {
    const query = this.attendanceCollectorLookupForm.controls.query.value.trim();
    if (!query) {
      this.attendanceCollectorSearchResults.set([]);
      return;
    }
    this.attendanceCollectorSearchResults.set(await this.searchPeopleCandidates(query, 10));
  }

  async addAttendanceCollector(person: Person): Promise<void> {
    const selectedEvent = this.selectedEvent();
    if (this.isEditingSelectedDraft()) {
      this.showDraftRelationWarning();
      return;
    }

    if (!selectedEvent) {
      this.addPendingAttendanceCollector(person);
      return;
    }
    await this.eventPeople.addAttendanceCollector(selectedEvent.id, person.id);
    await this.loadEventAttendanceCollectors(selectedEvent.id);
  }

  async removeAttendanceCollector(personId: string): Promise<void> {
    const selectedEvent = this.selectedEvent();
    if (this.isEditingSelectedDraft()) {
      this.showDraftRelationWarning();
      return;
    }

    if (!selectedEvent) {
      this.eventAttendanceCollectors.update((collectors) =>
        collectors.filter((collector) => collector.personId !== personId),
      );
      return;
    }
    await this.eventPeople.removeAttendanceCollector(selectedEvent.id, personId);
    await this.loadEventAttendanceCollectors(selectedEvent.id);
  }

  private async loadEventLecturers(eventId: string): Promise<void> {
    const request = this.selectionRequest;
    const people = await this.eventPeople.listLecturers(eventId);
    if (request === this.selectionRequest && this.selectedEvent()?.id === eventId) {
      this.eventLecturers.set(people);
    }
  }

  private async openCloneDialog(eventItem: Event): Promise<CloneAssetDialogResult | null | undefined> {
    const canCopyLecturers = this.permissions.hasAll([Permission.EventLecturer.Read, Permission.EventLecturer.Create]);
    const canCopyCertificateConfig = this.permissions.hasAll([
      Permission.CertificateConfig.Read,
      Permission.CertificateConfig.Create,
    ]);
    const canCopyAttendances = this.permissions.hasAll([
      Permission.EventAttendance.Read,
      Permission.EventAttendance.Collect,
    ]);

    const dialogRef = this.dialog.open(CloneAssetDialogComponent, {
      width: '52rem',
      maxWidth: '95vw',
      data: createEventCloneDialogData(eventItem.name, {
        canCopyLecturers,
        canCopyCertificateConfig,
        canCopyAttendances,
      }),
    });

    return firstValueFrom(dialogRef.afterClosed());
  }

  private async loadEventAttendanceCollectors(eventId: string): Promise<void> {
    const request = this.selectionRequest;
    const people = await this.eventPeople.listAttendanceCollectors(eventId);
    if (request === this.selectionRequest && this.selectedEvent()?.id === eventId) {
      this.eventAttendanceCollectors.set(people);
    }
  }

  private async loadGroupLecturerSuggestions(): Promise<void> {
    const request = this.selectionRequest;
    const eventId = this.eventForm.controls.id.value;
    const eventGroupId = this.eventForm.controls.eventGroupId.value;
    if (!eventGroupId) {
      this.groupLecturerSuggestions.set([]);
      return;
    }

    const suggestions = await this.eventPeople.listGroupLecturerSuggestions(
      eventGroupId,
      this.eventForm.controls.id.value,
    );

    if (
      request !== this.selectionRequest ||
      this.eventForm.controls.id.value !== eventId ||
      this.eventForm.controls.eventGroupId.value !== eventGroupId
    ) {
      return;
    }

    this.groupLecturerSuggestions.set(suggestions);
  }

  private async searchPeopleCandidates(query: string, take: number): Promise<Person[]> {
    return this.eventPeople.searchCandidates(query, take);
  }

  private async deleteEventById(eventId: string): Promise<void> {
    try {
      await firstValueFrom(this.api.deleteEvent(eventId));
      this.snackbar.open('Evento excluído.', 'Fechar', { duration: 2500 });
      if (this.selectedEvent()?.id === eventId) {
        this.resetEventForm();
      }
      await this.loadEvents();
    } catch (error) {
      this.feedback.error(error, 'Não foi possível excluir o evento.');
    }
  }

  private async loadDraftsForEvents(eventIds: string[]): Promise<void> {
    if (eventIds.length === 0 || !this.permissions.canEdit(Permission.Event.Update)) {
      this.eventDraftsByEventId.set({});
      return;
    }

    const drafts = await firstValueFrom(this.api.listEventDrafts({ sourceEventIds: eventIds }));
    const grouped = Object.fromEntries(eventIds.map((eventId) => [eventId, [] as EventDraft[]]));
    for (const draft of drafts) {
      grouped[draft.sourceEventId] = [...(grouped[draft.sourceEventId] ?? []), draft];
    }
    for (const eventId of eventIds) {
      grouped[eventId] = this.sortDrafts(grouped[eventId]);
    }
    this.eventDraftsByEventId.set(grouped);
  }

  private mergeDraftsForEvent(eventId: string, drafts: EventDraft[]): void {
    this.eventDraftsByEventId.update((current) => ({
      ...current,
      [eventId]: this.sortDrafts(drafts),
    }));
  }

  private sortDrafts(drafts: EventDraft[]): EventDraft[] {
    return [...drafts].sort((left, right) => compareIsoDateDesc(left.updatedAt, right.updatedAt));
  }

  private async resolveDraftSelection(
    eventItem: Event,
    drafts: EventDraft[],
    options: EventSelectionOptions,
  ): Promise<DraftSelectionResult> {
    if (options.forceOriginal) {
      return null;
    }

    if (options.draftId) {
      return drafts.find((draft) => draft.id === options.draftId) ?? null;
    }

    if (
      drafts.length === 0 ||
      (eventItem.publicationState !== 'PUBLISHED' && eventItem.publicationState !== 'SCHEDULED')
    ) {
      return null;
    }

    if (drafts.length === 1) {
      return drafts[0];
    }

    const selection = await this.openDraftSelector(eventItem, drafts);
    if (selection === undefined) {
      return undefined;
    }

    return selection.kind === 'draft' ? selection.draft : null;
  }

  private isEditingSelectedDraft(): boolean {
    return this.selectedEventDraft() !== null;
  }

  private showDraftRelationWarning(): void {
    this.snackbar.open('Rascunhos salvam apenas os campos do evento. Edite vínculos na versão publicada.', 'Fechar', {
      duration: 4000,
    });
  }

  private openDraftSelector(eventItem: Event, drafts: EventDraft[]): Promise<EventDraftSelectorResult | undefined> {
    return firstValueFrom(
      this.dialog
        .open<EventDraftSelectorDialogComponent, { event: Event; drafts: EventDraft[] }, EventDraftSelectorResult>(
          EventDraftSelectorDialogComponent,
          {
            data: { event: eventItem, drafts },
            width: '640px',
          },
        )
        .afterClosed(),
    );
  }

  private shouldSaveSeparateDraft(eventItem: Event, action: CreationPublicationAction): boolean {
    return (
      action === 'DRAFT' && (eventItem.publicationState === 'PUBLISHED' || eventItem.publicationState === 'SCHEDULED')
    );
  }

  private async confirm(data: { title: string; message: string; confirmLabel?: string }): Promise<boolean> {
    const result = await firstValueFrom(
      this.dialog
        .open(ConfirmationDialogComponent, {
          data,
          width: '420px',
        })
        .afterClosed(),
    );

    return result === true;
  }

  readonly impactPayload = () => this.buildEventPayload(false);

  private buildEventPayload(includePeople: boolean, options: { allowIncompleteDraft?: boolean } = {}): EventInput {
    const raw = this.eventForm.getRawValue();
    const creditValue = toOptionalNumber(raw.creditValue);
    const dates = resolveEventDates(raw.startDate, raw.endDate, options.allowIncompleteDraft === true);
    const creditMinutes =
      creditValue == null
        ? raw.startDate && raw.endDate
          ? calculateDurationMinutes(raw.startDate, raw.endDate)
          : null
        : raw.creditDisplayMode === 'hours'
          ? Math.round(creditValue * 60)
          : Math.round(creditValue);
    const isOnlineAttendanceAllowed = raw.isOnlineAttendanceAllowed;

    const payload: EventInput = {
      name: raw.name.trim() || (options.allowIncompleteDraft ? DEFAULT_DRAFT_EVENT_NAME : ''),
      creditMinutes,
      startDate: dates.startDate,
      endDate: dates.endDate,
      emoji: raw.emoji.trim() || (options.allowIncompleteDraft ? DEFAULT_DRAFT_EVENT_EMOJI : ''),
      type: raw.type as EventInput['type'],
      description: raw.description.trim() || null,
      shortDescription: raw.shortDescription.trim() || null,
      latitude: !raw.isVirtual && raw.latitude ? Number(raw.latitude) : null,
      longitude: !raw.isVirtual && raw.longitude ? Number(raw.longitude) : null,
      locationDescription: raw.isVirtual ? null : raw.locationDescription.trim() || null,
      locationName: raw.isVirtual ? null : raw.locationName.trim() || null,
      locationInternalNotes: raw.locationInternalNotes.trim() || null,
      isVirtual: raw.isVirtual,
      majorEventId: raw.majorEventId || null,
      eventGroupId: raw.eventGroupId || null,
      audience: raw.audience,
      audienceCourseCodes: normalizeAudienceCourseCodes(raw.audience),
      invitationPersonIds: this.eventAudienceInvitations().map((person) => person.id),
      allowSubscription: raw.allowSubscription,
      interestEnabled: raw.interestEnabled,
      attendanceEligibility: raw.attendanceEligibility,
      requiresImageLicenseAgreement: raw.requiresImageLicenseAgreement,
      subscriptionStartDate: toOptionalIsoDateTime(raw.subscriptionStartDate),
      subscriptionEndDate: toOptionalIsoDateTime(raw.subscriptionEndDate),
      slots: toOptionalNumber(raw.slots),
      autoSubscribe: raw.autoSubscribe,
      shouldIssueCertificate: raw.shouldIssueCertificate,
      shouldIssueCertificateForNonPayingAttendees:
        raw.shouldIssueCertificate &&
        this.selectedEventGroupAllowsNonPayingCertificates() !== false &&
        raw.shouldIssueCertificateForNonPayingAttendees,
      shouldIssueCertificateForNonSubscribedAttendees:
        raw.shouldIssueCertificate &&
        this.selectedEventGroupAllowsNonSubscribedCertificates() !== false &&
        raw.shouldIssueCertificateForNonSubscribedAttendees,
      regularAttendancePriceTierIds: raw.regularAttendancePriceTierIds,
      shouldCollectAttendance: raw.shouldCollectAttendance,
      shouldAllowOralAttendance: raw.shouldAllowOralAttendance,
      isOnlineAttendanceAllowed,
      shouldProvideSubscriberListToLecturer: raw.shouldProvideSubscriberListToLecturer,
      onlineAttendanceCode: isOnlineAttendanceAllowed ? raw.onlineAttendanceCode.trim() || null : null,
      onlineAttendanceStartDate: isOnlineAttendanceAllowed
        ? toOptionalIsoDateTime(raw.onlineAttendanceStartDate)
        : null,
      onlineAttendanceEndDate: isOnlineAttendanceAllowed ? toOptionalIsoDateTime(raw.onlineAttendanceEndDate) : null,
      isPubliclyListed: raw.isPubliclyListed,
      displayLecturerProfile: raw.displayLecturerProfile,
      youtubeCode: normalizeYoutubeCode(raw.youtubeCode),
      twitchChannel: normalizeTwitchChannel(raw.twitchChannel),
      buttonText: raw.buttonText.trim() || null,
      buttonLink: raw.buttonLink.trim() || null,
    };

    if (includePeople) {
      payload.lecturerPersonIds = this.eventLecturers().map((lecturer) => lecturer.personId);
      payload.attendanceCollectorPersonIds = this.eventAttendanceCollectors().map((collector) => collector.personId);
    }

    return payload;
  }

  private hasInvalidDateRange(): boolean {
    return (
      this.eventForm.hasError('eventDateRange') ||
      this.eventForm.hasError('subscriptionDateRange') ||
      this.eventForm.hasError('onlineAttendanceDateRange')
    );
  }

  normalizeYoutubeCodeInput(): void {
    const control = this.eventForm.controls.youtubeCode;
    const normalized = normalizeYoutubeCode(control.value);
    if (normalized !== null) {
      control.setValue(normalized);
    }
  }

  normalizeTwitchChannelInput(): void {
    const control = this.eventForm.controls.twitchChannel;
    const normalized = normalizeTwitchChannel(control.value);
    if (normalized !== null) {
      control.setValue(normalized);
    }
  }

  private hasInvalidLivestreamIdentifiers(): boolean {
    const controls = [this.eventForm.controls.youtubeCode, this.eventForm.controls.twitchChannel];
    const invalidControls = controls.filter((control) => control.invalid);
    invalidControls.forEach((control) => control.markAsTouched());
    return invalidControls.length > 0;
  }

  private syncWorkspaceContext(event: Event | null): void {
    if (!event) {
      return;
    }
    this.workspaceContext.context.update((context) =>
      context?.kind === 'event' && context.id === event.id
        ? { ...context, name: event.name, emoji: event.emoji, startDate: event.startDate, endDate: event.endDate }
        : context,
    );
  }

  private buildManualPlacePresetPayload(): PlacePresetInput | null {
    const raw = this.eventForm.getRawValue();
    if (raw.isVirtual || raw.locationPresetId !== CUSTOM_PLACE_PRESET_ID) {
      return null;
    }

    const name = raw.locationName.trim();
    if (!name) {
      return null;
    }

    return {
      name,
      latitude: !raw.isVirtual && raw.latitude ? Number(raw.latitude) : null,
      longitude: !raw.isVirtual && raw.longitude ? Number(raw.longitude) : null,
      locationDescription: raw.locationDescription.trim() || null,
      internalNotes: raw.locationInternalNotes.trim() || null,
    };
  }

  private eventPublicationRoute(eventId: string): string[] {
    return ['/publication', 'event', eventId];
  }

  private addPendingLecturer(person: Person): void {
    this.eventLecturers.update((lecturers) =>
      lecturers.some((lecturer) => lecturer.personId === person.id)
        ? lecturers
        : [
            ...lecturers,
            {
              personId: person.id,
              name: person.name,
            },
          ],
    );
  }

  private addPendingAttendanceCollector(person: Person): void {
    this.eventAttendanceCollectors.update((collectors) =>
      collectors.some((collector) => collector.personId === person.id)
        ? collectors
        : [
            ...collectors,
            {
              personId: person.id,
              name: person.name,
            },
          ],
    );
  }

  private async populateEventForm(
    eventItem: Event,
    invitationPersonIds?: readonly string[],
    request = ++this.selectionRequest,
  ): Promise<void> {
    const asHours = (eventItem.creditMinutes ?? 0) / 60;
    const selectedMajorEvent = this.resolveSelectedMajorEvent(eventItem);
    const selectedEventGroup = await this.resolveSelectedEventGroup(eventItem);
    const selectedPlacePreset = await this.resolvePlacePresetForEvent(eventItem, request);
    const audienceInvitations = await this.resolveAudienceInvitationPeople(eventItem, invitationPersonIds);
    if (request !== this.selectionRequest) {
      return;
    }
    this.eventForm.reset({
      id: eventItem.id,
      name: eventItem.name,
      creditDisplayMode: 'hours',
      creditValue: eventItem.creditMinutes == null ? null : Number.isFinite(asHours) ? asHours : null,
      startDate: fromIsoToLocalInput(eventItem.startDate),
      endDate: fromIsoToLocalInput(eventItem.endDate),
      emoji: eventItem.emoji,
      type: eventItem.type,
      description: eventItem.description ?? '',
      shortDescription: eventItem.shortDescription ?? '',
      latitude: eventItem.latitude?.toString() ?? '',
      longitude: eventItem.longitude?.toString() ?? '',
      locationDescription: eventItem.locationDescription ?? '',
      locationName: eventItem.locationName ?? '',
      locationInternalNotes: eventItem.locationInternalNotes ?? '',
      isVirtual: eventItem.isVirtual ?? false,
      locationPresetId: selectedPlacePreset?.id ?? CUSTOM_PLACE_PRESET_ID,
      majorEventId: eventItem.majorEventId ?? '',
      eventGroupId: eventItem.eventGroupId ?? '',
      audience: eventItem.audience ?? EventAudience.PUBLIC,
      audienceCourseCodes: normalizeAudienceCourseCodes(eventItem.audience),
      allowSubscription: eventItem.allowSubscription,
      interestEnabled: eventItem.interestEnabled ?? false,
      attendanceEligibility: eventItem.attendanceEligibility ?? null,
      requiresImageLicenseAgreement: eventItem.requiresImageLicenseAgreement ?? false,
      subscriptionStartDate:
        eventItem.subscriptionStartDate != null ? fromIsoToLocalInput(eventItem.subscriptionStartDate) : '',
      subscriptionEndDate:
        eventItem.subscriptionEndDate != null ? fromIsoToLocalInput(eventItem.subscriptionEndDate) : '',
      slots: eventItem.slots?.toString() ?? '',
      autoSubscribe: eventItem.autoSubscribe,
      shouldIssueCertificate: eventItem.shouldIssueCertificate,
      shouldIssueCertificateForNonPayingAttendees: eventItem.shouldIssueCertificateForNonPayingAttendees,
      shouldIssueCertificateForNonSubscribedAttendees: eventItem.shouldIssueCertificateForNonSubscribedAttendees,
      regularAttendancePriceTierIds: eventItem.regularAttendancePriceTierIds ?? [],
      shouldCollectAttendance: eventItem.shouldCollectAttendance,
      shouldAllowOralAttendance: eventItem.shouldAllowOralAttendance,
      isOnlineAttendanceAllowed: eventItem.isOnlineAttendanceAllowed,
      shouldProvideSubscriberListToLecturer: eventItem.shouldProvideSubscriberListToLecturer ?? false,
      onlineAttendanceCode: eventItem.onlineAttendanceCode ?? '',
      onlineAttendanceStartDate:
        eventItem.onlineAttendanceStartDate != null ? fromIsoToLocalInput(eventItem.onlineAttendanceStartDate) : '',
      onlineAttendanceEndDate:
        eventItem.onlineAttendanceEndDate != null ? fromIsoToLocalInput(eventItem.onlineAttendanceEndDate) : '',
      isPubliclyListed: eventItem.isPubliclyListed,
      displayLecturerProfile: eventItem.displayLecturerProfile ?? true,
      youtubeCode: eventItem.youtubeCode ?? '',
      twitchChannel: eventItem.twitchChannel ?? '',
      buttonText: eventItem.buttonText ?? '',
      buttonLink: eventItem.buttonLink ?? '',
    });
    this.eventAudienceInvitations.set(audienceInvitations);
    this.syncOnlineAttendanceControls();
    this.majorEventLookupForm.controls.query.setValue(
      selectedMajorEvent.status === 'found' ? selectedMajorEvent.majorEvent.name : '',
      { emitEvent: false },
    );
    this.applySelectedMajorEvent(selectedMajorEvent);
    this.eventGroupLookupForm.controls.query.setValue(
      selectedEventGroup.status === 'found' ? selectedEventGroup.group.name : '',
      { emitEvent: false },
    );
    this.applySelectedEventGroup(selectedEventGroup);
    this.eventGroupSearchResults.set([]);
    this.syncCertificateControl();
    this.syncLocationPresetControl();
  }

  private editorSignature(): string {
    return JSON.stringify({
      form: this.eventForm.getRawValue(),
      lecturers: this.eventLecturers().map((lecturer) => lecturer.personId),
      attendanceCollectors: this.eventAttendanceCollectors().map((collector) => collector.personId),
      audienceInvitations: this.eventAudienceInvitations().map((person) => person.id),
    });
  }

  private captureEditorBaseline(): void {
    this.editorBaseline.set(this.editorSignature());
  }

  private draftInvitationPersonIds(draft: EventDraft): string[] | undefined {
    const value = parseEventDraftPayload(draft).invitationPersonIds;
    return Array.isArray(value)
      ? [...new Set(value.filter((id): id is string => typeof id === 'string' && id.trim().length > 0))]
      : undefined;
  }

  private async resolveAudienceInvitationPeople(
    eventItem: Event,
    invitationPersonIds?: readonly string[],
  ): Promise<AudienceInvitationPerson[]> {
    const existingPeople = new Map(
      (eventItem.audienceInvitations ?? []).map((invitation) => [invitation.personId, invitation.person]),
    );
    const ids = invitationPersonIds ?? [...existingPeople.keys()];
    const uniqueIds = [...new Set(ids.filter((id) => id.trim()))];
    const canReadPeople = this.permissions.has(Permission.Person.Read);
    const resolvedPeople: AudienceInvitationPerson[] = [];
    for (let index = 0; index < uniqueIds.length; index += AUDIENCE_PERSON_LOOKUP_BATCH_SIZE) {
      const batch = uniqueIds.slice(index, index + AUDIENCE_PERSON_LOOKUP_BATCH_SIZE);
      resolvedPeople.push(
        ...(await Promise.all(
          batch.map(async (personId) => {
            const existingPerson = existingPeople.get(personId);
            if (existingPerson?.id === personId) {
              return { id: existingPerson.id, name: existingPerson.name, email: existingPerson.email };
            }
            if (!canReadPeople) {
              return this.unresolvedInvitationPerson(personId);
            }

            try {
              const person = await firstValueFrom(this.peopleApi.getPerson(personId));
              if (person.id !== personId) {
                return this.unresolvedInvitationPerson(personId);
              }
              return { id: person.id, name: person.name, email: person.email } satisfies AudienceInvitationPerson;
            } catch {
              return this.unresolvedInvitationPerson(personId);
            }
          }),
        )),
      );
    }

    return resolvedPeople;
  }

  private unresolvedInvitationPerson(personId: string): AudienceInvitationPerson {
    return {
      id: personId,
      name: 'Pessoa convidada (dados indisponíveis)',
      email: null,
      unresolved: true,
    };
  }

  private syncLocationPresetControl(): void {
    const nextPresetId = this.matchCurrentPlacePresetId() ?? CUSTOM_PLACE_PRESET_ID;

    if (this.eventForm.controls.locationPresetId.value !== nextPresetId) {
      this.eventForm.controls.locationPresetId.setValue(nextPresetId, { emitEvent: false });
    }
  }

  private matchCurrentPlacePresetId(): string | null {
    const raw = this.eventForm.getRawValue();
    if (raw.isVirtual) return null;
    return (
      this.matchPlacePreset({
        latitude: !raw.isVirtual && raw.latitude ? Number(raw.latitude) : null,
        longitude: !raw.isVirtual && raw.longitude ? Number(raw.longitude) : null,
        locationDescription: raw.locationDescription,
        locationName: raw.locationName,
      })?.id ?? null
    );
  }

  private matchPlacePreset(input: {
    latitude?: number | null;
    longitude?: number | null;
    locationDescription?: string | null;
    locationName?: string | null;
  }): PlacePreset | null {
    return findMatchingPlacePreset(input, this.allKnownPlacePresets());
  }

  private async resolvePlacePresetForEvent(
    eventItem: Pick<Event, 'latitude' | 'longitude' | 'locationDescription' | 'locationName'>,
    request = this.selectionRequest,
  ): Promise<PlacePreset | null> {
    const localMatch = this.matchPlacePreset(eventItem);
    const query = eventItem.locationName?.trim() || eventItem.locationDescription?.trim();
    if (localMatch || !query || !this.permissions.has(Permission.PlacePreset.Read)) {
      return localMatch;
    }

    const suggestions = await this.placePresetsService.searchPlacePresets(query, 8);
    if (request !== this.selectionRequest) {
      return null;
    }
    this.placePresetSuggestions.set(suggestions);
    return this.matchPlacePreset(eventItem);
  }

  private allKnownPlacePresets(): PlacePreset[] {
    return uniquePlacePresets(this.placePresetsService.placePresets(), this.placePresetSuggestions());
  }

  private resolveSelectedMajorEvent(eventItem: Event): MajorEventResolution {
    return resolveMajorEventSelection(eventItem, this.majorEventSearchResults(), this.majorEvents());
  }

  private applySelectedMajorEvent(majorEvent: MajorEvent | null, options: { hasMajorEvent: boolean }): void;
  private applySelectedMajorEvent(resolution: MajorEventResolution): void;
  private applySelectedMajorEvent(
    value: MajorEvent | MajorEventResolution | null,
    options?: { hasMajorEvent: boolean },
  ): void {
    const resolution =
      options != null
        ? resolveMajorEventSelectionInput(value as MajorEvent | null, options.hasMajorEvent)
        : (value as MajorEventResolution);

    this.selectedMajorEvent.set(resolution.status === 'found' ? resolution.majorEvent : null);
    this.selectedMajorEventName.set(resolution.status === 'found' ? resolution.majorEvent.name : '');
    this.attendancePriceTiers.set([]);
    if (resolution.status === 'found') {
      void this.loadAttendancePriceTiers(resolution.majorEvent.id);
    }
  }

  private async loadAttendancePriceTiers(majorEventId: string): Promise<void> {
    try {
      const majorEvent = await firstValueFrom(this.majorEventsApi.getMajorEvent(majorEventId));
      if (this.eventForm.controls.majorEventId.value === majorEventId) {
        this.attendancePriceTiers.set(majorEvent.majorEventPrices?.flatMap((price) => price.tiers) ?? []);
      }
    } catch {
      if (this.eventForm.controls.majorEventId.value === majorEventId) {
        this.snackbar.open(
          'Não foi possível carregar as faixas de preço. Selecione o grande evento novamente para tentar de novo.',
          'Fechar',
        );
      }
    }
  }

  private async resolveSelectedEventGroup(eventItem: Event): Promise<EventGroupResolution> {
    if (!eventItem.eventGroupId) {
      return { status: 'none' };
    }

    if (eventItem.eventGroup?.id === eventItem.eventGroupId) {
      return { status: 'found', group: eventItem.eventGroup };
    }

    try {
      return {
        status: 'found',
        group: await firstValueFrom(this.eventGroupsApi.getEventGroup(eventItem.eventGroupId)),
      };
    } catch {
      return { status: 'unresolved' };
    }
  }

  private applySelectedEventGroup(group: EventGroup | null, options: { hasEventGroup: boolean }): void;
  private applySelectedEventGroup(resolution: EventGroupResolution): void;
  private applySelectedEventGroup(
    value: EventGroup | EventGroupResolution | null,
    options?: { hasEventGroup: boolean },
  ): void {
    const resolution =
      options != null
        ? resolveEventGroupSelectionInput(value as EventGroup | null, options.hasEventGroup)
        : (value as EventGroupResolution);
    const permissions = getEventGroupCertificatePermissions(resolution);
    this.selectedEventGroup.set(resolution.status === 'found' ? resolution.group : null);
    this.selectedEventGroupName.set(resolution.status === 'found' ? resolution.group.name : '');
    this.selectedEventGroupAllowsCertificates.set(permissions.allowsCertificates);
    this.selectedEventGroupAllowsNonPayingCertificates.set(permissions.allowsNonPayingCertificates);
    this.selectedEventGroupAllowsNonSubscribedCertificates.set(permissions.allowsNonSubscribedCertificates);
  }

  private syncOnlineAttendanceControls(): void {
    this.formState.syncOnlineAttendanceControls(this.eventForm);
  }

  private syncCertificateControl(): void {
    this.formState.syncCertificateControls(
      this.eventForm,
      this.selectedEventGroupAllowsCertificates(),
      this.selectedEventGroupAllowsNonPayingCertificates(),
      this.selectedEventGroupAllowsNonSubscribedCertificates(),
    );
  }
}
