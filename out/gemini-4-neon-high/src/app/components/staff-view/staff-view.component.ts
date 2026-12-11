import { CommonModule } from '@angular/common';
import { Component, computed, effect, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
  ALL_TRACK_IDS,
  ActionResult,
  BulkCheckinResult,
  BulkCheckinRow,
  EventState,
  HandsonTrackId,
  LotteryPreview,
  NoShowPreviewSnapshot,
  OnlineOnlyImpactPreview,
  OnlineOnlyPreviewDiff,
  TrackId,
  buildOnlineOnlyImpactPreview,
  checkLotteryPreviewValidity,
  createNoShowPreview,
  exportOnsiteConfirmedCsv,
  formatMinuteTime,
  getEffectiveWalkinSeats,
  getLotteryApplicantRegistrations,
  getOrderedWaitlist,
  getParticipantLabel,
  getPhaseCapabilities,
  getTrackLabel,
  getTrackMetrics,
  hasActiveMainRegistration,
  previewBulkCheckin,
  previewVenueAnnouncement,
  searchOnsiteConfirmed,
  statusJa,
} from '../../domain/engine';
import { MeetupStore } from '../../state/meetup.store';

type StaffTab = 'tracks' | 'lottery' | 'changes' | 'checkin' | 'audit';

@Component({
  selector: 'app-staff-view',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './staff-view.component.html',
  styleUrl: './staff-view.component.css',
})
export class StaffViewComponent {
  readonly store = inject(MeetupStore);

  readonly viewState = input.required<EventState>();
  readonly staffId = input.required<string>();
  readonly actionCompleted = output<ActionResult<unknown>>();

  readonly activeTab = signal<StaffTab>('tracks');
  readonly allTrackIds = ALL_TRACK_IDS;
  readonly formatTime = formatMinuteTime;
  readonly statusLabel = statusJa;

  // --- Tracks tab local state ---
  readonly handsonCancelReason = signal<Record<HandsonTrackId, string>>({
    handson_x: '講師体調不良のため',
    handson_y: '会場機材トラブルのため',
  });

  // --- Lottery & Invitation tab local state ---
  readonly lotterySeedInput = signal<string>('angular-2026');
  readonly localLotteryPreview = signal<LotteryPreview | null>(null);
  readonly inviteParticipantId = signal<string>('P-F');
  readonly inviteDurationMin = signal<number>(20);

  // --- Event Change & Venue Announcement tab local state ---
  readonly venueNameInput = signal<string>('');
  readonly venueAddressInput = signal<string>('');
  readonly venueMessageInput = signal<string>('');
  readonly localOnlineOnlyPreview = signal<OnlineOnlyImpactPreview | null>(null);
  readonly onlineOnlyDiffWarning = signal<OnlineOnlyPreviewDiff | null>(null);
  readonly onlineOnlyReason = signal<string>('台風接近に伴う安全確保のため');

  // --- Check-in & No-Show tab local state ---
  readonly searchQuery = signal<string>('');
  readonly directCheckinCode = signal<string>('');
  readonly undoTargetRegId = signal<string | null>(null);
  readonly undoReason = signal<string>('誤操作による受付のため取消');
  readonly bulkInput = signal<string>('');
  readonly localBulkResult = signal<BulkCheckinResult | null>(null);
  readonly csvPreview = signal<string | null>(null);

  readonly localNoShowSnapshot = signal<NoShowPreviewSnapshot | null>(null);
  readonly noShowReason = signal<string>('19:30時点で未受付のため当日枠へ開放');
  readonly walkinParticipantId = signal<string>('P-G');

  // --- Computed views ---
  readonly caps = computed(() => getPhaseCapabilities(this.viewState()));
  readonly effectiveWalkinSeats = computed(() => getEffectiveWalkinSeats(this.viewState()));

  readonly metricsMap = computed(() => {
    const s = this.viewState();
    return {
      onsite_general: getTrackMetrics(s, 'onsite_general'),
      onsite_staff: getTrackMetrics(s, 'onsite_staff'),
      online: getTrackMetrics(s, 'online'),
      handson_x: getTrackMetrics(s, 'handson_x'),
      handson_y: getTrackMetrics(s, 'handson_y'),
    };
  });

  readonly pendingOffers = computed(() =>
    this.viewState().offers.filter((o) => o.status === 'pending'),
  );

  readonly allWaitlistRows = computed(() => {
    const s = this.viewState();
    const tracks: TrackId[] = ['onsite_general', 'online', 'handson_x', 'handson_y'];
    return tracks.map((trackId) => ({
      trackId,
      label: getTrackLabel(s, trackId),
      entries: getOrderedWaitlist(s, trackId),
    }));
  });

  readonly lotteryApplicants = computed(() => getLotteryApplicantRegistrations(this.viewState()));

  readonly effectiveLotteryPreview = computed<LotteryPreview | null>(
    () => this.localLotteryPreview() ?? this.viewState().lottery.lastPreview,
  );

  readonly lotteryValidity = computed(() =>
    checkLotteryPreviewValidity(
      this.viewState(),
      this.effectiveLotteryPreview(),
      this.lotterySeedInput(),
    ),
  );

  readonly unregisteredParticipants = computed(() => {
    const s = this.viewState();
    return s.participants.filter((p) => !hasActiveMainRegistration(s, p.id));
  });

  readonly walkinEligibleParticipants = computed(() => {
    const s = this.viewState();
    return s.participants.filter(
      (p) =>
        !hasActiveMainRegistration(s, p.id) &&
        !s.registrations.some((r) => r.participantId === p.id && r.status === 'noshow'),
    );
  });

  readonly staffInvitations = computed(() =>
    this.viewState()
      .offers.filter((o) => o.kind === 'staff_invitation')
      .slice()
      .reverse(),
  );

  readonly venuePreview = computed(() => previewVenueAnnouncement(this.viewState()));

  readonly searchResult = computed(() =>
    searchOnsiteConfirmed(this.viewState(), this.searchQuery()),
  );

  readonly bulkPreviewRows = computed<BulkCheckinRow[]>(() =>
    previewBulkCheckin(this.viewState(), this.bulkInput()),
  );

  readonly noshowRegistrations = computed(() =>
    this.viewState().registrations.filter((r) => r.status === 'noshow'),
  );

  private lastSyncedDraftRevision = -1;
  private lastSyncedPresetKey = '';

  constructor() {
    effect(() => {
      const s = this.viewState();
      // Sync venue draft form when draft revision changes or preset resets
      const presetKey = `${s.presetId}:${s.venueDraft.revision}`;
      if (this.lastSyncedPresetKey !== presetKey) {
        this.lastSyncedPresetKey = presetKey;
        this.venueNameInput.set(s.venueDraft.venueName);
        this.venueAddressInput.set(s.venueDraft.venueAddress);
        this.venueMessageInput.set(s.venueDraft.message);
      }
      if (this.lastSyncedDraftRevision === -1) {
        this.lastSyncedDraftRevision = s.venueDraft.revision;
        this.lotterySeedInput.set(s.lottery.seed);
      }

      const walkinList = this.walkinEligibleParticipants();
      if (walkinList.length > 0 && !walkinList.some((p) => p.id === this.walkinParticipantId())) {
        this.walkinParticipantId.set(walkinList[0].id);
      }
      const unregList = this.unregisteredParticipants();
      if (unregList.length > 0 && !unregList.some((p) => p.id === this.inviteParticipantId())) {
        this.inviteParticipantId.set(unregList[0].id);
      }
    });
  }

  formatIdList(ids: string[]): string {
    return ids.map((id) => this.participantLabel(id)).join('、') || 'なし';
  }

  participantLabel(participantId: string): string {
    return getParticipantLabel(this.viewState(), participantId);
  }

  trackLabel(trackId: TrackId): string {
    return getTrackLabel(this.viewState(), trackId);
  }

  // --- Track actions ---
  onChangeMode(mode: 'fcfs' | 'lottery'): void {
    const res = this.store.setMode(mode, this.staffId());
    this.actionCompleted.emit(res);
  }

  onAdjustCapacity(trackId: TrackId, delta: number): void {
    const current = this.viewState().tracks[trackId].capacity;
    const next = Math.max(0, current + delta);
    const res = this.store.changeCapacity(trackId, next, this.staffId());
    this.actionCompleted.emit(res);
  }

  onTransferStaffQuota(): void {
    const res = this.store.transferStaffToGeneral(1, this.staffId());
    this.actionCompleted.emit(res);
  }

  onCancelHandson(trackId: HandsonTrackId): void {
    const reason = this.handsonCancelReason()[trackId];
    const res = this.store.cancelHandsonByStaff(trackId, reason, this.staffId());
    this.actionCompleted.emit(res);
  }

  setHandsonReason(trackId: HandsonTrackId, value: string): void {
    this.handsonCancelReason.update((prev) => ({ ...prev, [trackId]: value }));
  }

  // --- Lottery & Invitation actions ---
  onGenerateLotteryPreview(): void {
    const res = this.store.runLotteryPreview(this.lotterySeedInput(), this.staffId());
    if (res.ok && res.data) {
      this.localLotteryPreview.set(res.data);
    }
    this.actionCompleted.emit(res);
  }

  onPublishLottery(): void {
    const preview = this.effectiveLotteryPreview();
    const res = this.store.runLotteryPublish(preview, this.staffId());
    this.actionCompleted.emit(res);
  }

  onSendInvitation(): void {
    const res = this.store.issueStaffInvitation(
      this.inviteParticipantId(),
      Number(this.inviteDurationMin()),
      this.staffId(),
    );
    this.actionCompleted.emit(res);
  }

  // --- Event Change & Venue Announcement actions ---
  onSaveVenueDraft(): void {
    const res = this.store.saveVenueDraft(
      this.venueNameInput(),
      this.venueAddressInput(),
      this.venueMessageInput(),
    );
    this.actionCompleted.emit(res);
  }

  onPublishVenueAnnouncement(): void {
    const preview = this.venuePreview();
    const res = this.store.publishVenueNotice(preview.contentHash, this.staffId());
    this.actionCompleted.emit(res);
  }

  onPreviewOnlineOnly(): void {
    const preview = buildOnlineOnlyImpactPreview(this.viewState());
    this.localOnlineOnlyPreview.set(preview);
    this.onlineOnlyDiffWarning.set(null);
  }

  onConfirmOnlineOnly(): void {
    const res = this.store.confirmOnlineOnly(
      this.localOnlineOnlyPreview(),
      this.onlineOnlyReason(),
      this.staffId(),
    );
    if (!res.ok && res.errorCode === 'STALE_EVENT_CHANGE_PREVIEW' && res.data?.latestPreview) {
      this.localOnlineOnlyPreview.set(res.data.latestPreview);
      this.onlineOnlyDiffWarning.set(res.data.diff ?? null);
    } else if (res.ok) {
      this.onlineOnlyDiffWarning.set(null);
    }
    this.actionCompleted.emit(res);
  }

  // --- Check-in, Bulk Check-in, CSV, No-Show & Walk-in ---
  onCheckinCode(code: string): void {
    const res = this.store.checkin(code, this.staffId());
    this.actionCompleted.emit(res);
  }

  onDirectCheckin(): void {
    if (!this.directCheckinCode().trim()) return;
    const res = this.store.checkin(this.directCheckinCode(), this.staffId());
    this.actionCompleted.emit(res);
  }

  openUndoCheckin(registrationId: string): void {
    this.undoTargetRegId.set(registrationId);
  }

  confirmUndoCheckin(registrationId: string): void {
    const res = this.store.revertCheckin(registrationId, this.undoReason(), this.staffId());
    if (res.ok) {
      this.undoTargetRegId.set(null);
    }
    this.actionCompleted.emit(res);
  }

  fillSampleBulkInput(): void {
    const s = this.viewState();
    const onsiteCodes = s.registrations
      .filter((r) => (r.trackId === 'onsite_general' || r.trackId === 'onsite_staff') && r.status === 'confirmed')
      .map((r) => r.code);
    const onlineCode = s.registrations.find((r) => r.trackId === 'online')?.code ?? 'ONL-E05';
    const sample = [
      onsiteCodes[0] ?? 'ONS-A01',
      onsiteCodes[1] ?? 'ONS-B02',
      onsiteCodes[0] ?? 'ONS-A01', // duplicate in input
      onlineCode, // ineligible (online)
      'ONS-ZZ99', // unknown
    ].join('\n');
    this.bulkInput.set(sample);
    this.localBulkResult.set(null);
  }

  onExecuteBulkCheckin(): void {
    const res = this.store.runBulkCheckin(this.bulkInput(), this.staffId());
    if (res.data) {
      this.localBulkResult.set(res.data);
    }
    this.actionCompleted.emit(res);
  }

  onExportCsv(): void {
    // Always export from latest live state (ignoring searchQuery!)
    const csv = exportOnsiteConfirmedCsv(this.store.state());
    this.csvPreview.set(csv);

    if (typeof window !== 'undefined' && typeof Blob !== 'undefined') {
      const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `onsite-roster-${formatMinuteTime(this.store.state().currentTime).replace(':', '')}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    }
  }

  onOpenNoShowConfirm(registrationId: string): void {
    const res = createNoShowPreview(this.viewState(), registrationId);
    if (res.ok && res.data) {
      this.localNoShowSnapshot.set(res.data);
    }
    this.actionCompleted.emit(res);
  }

  onConfirmNoShow(): void {
    const snap = this.localNoShowSnapshot();
    if (!snap) return;
    const res = this.store.confirmNoShow(snap, this.noShowReason(), this.staffId());
    if (res.ok) {
      this.localNoShowSnapshot.set(null);
    }
    this.actionCompleted.emit(res);
  }

  onAssignWalkin(): void {
    const pid = this.walkinParticipantId();
    const res = this.store.assignWalkin(pid, this.staffId());
    this.actionCompleted.emit(res);
  }

  onReviveNoShow(registrationId: string): void {
    const res = this.store.reviveNoShow(registrationId, this.staffId());
    this.actionCompleted.emit(res);
  }

  bulkStatusLabel(status: BulkCheckinRow['status']): string {
    switch (status) {
      case 'eligible':
        return '受付可能';
      case 'already_checked_in':
        return '受付済み';
      case 'ineligible':
        return '対象外';
      case 'unknown':
        return '不明';
      case 'duplicate_in_input':
        return '入力内で重複';
    }
  }

  bulkStatusBadge(status: BulkCheckinRow['status']): string {
    switch (status) {
      case 'eligible':
        return 'badge-success';
      case 'already_checked_in':
        return 'badge-info';
      case 'ineligible':
        return 'badge-danger';
      case 'unknown':
        return 'badge-neutral';
      case 'duplicate_in_input':
        return 'badge-warn';
    }
  }
}
