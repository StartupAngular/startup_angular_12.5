import { Injectable, computed, signal } from '@angular/core';
import {
  ActionResult,
  Actor,
  EventState,
  HandsonTrackId,
  LotteryPreview,
  NoShowPreviewSnapshot,
  OnlineOnlyImpactPreview,
  PresetId,
  RecruitmentMode,
  TrackId,
  acceptOffer,
  advanceClock,
  applyHandson,
  applyMainTrack,
  assignWalkinParticipant,
  cancelHandsonRegistration,
  cancelHandsonSession,
  cancelMainRegistration,
  checkinByCode,
  confirmSwitchToOnlineOnly,
  createBeforeOpenState,
  createDemo90State,
  createPresetState,
  declineOffer,
  executeBulkCheckin,
  getEffectiveWalkinSeats,
  getPhaseCapabilities,
  getTrackMetrics,
  markNoShow,
  markNotificationRead,
  previewLottery,
  publishLottery,
  publishVenueAnnouncement,
  reviveNoShowParticipant,
  sendStaffInvitation,
  setOnsiteGeneralMode,
  switchParticipationTrack,
  transferStaffQuotaToGeneral,
  undoCheckin,
  updateTrackCapacity,
  updateVenueDraft,
} from '../domain/engine';

export const STORAGE_KEY = 'meetup_manager_angular_state_v1';

export interface ActionFeedback {
  ok: boolean;
  message: string;
  sourceRef: string;
  errorCode?: string;
  timestamp: number;
}

@Injectable({ providedIn: 'root' })
export class MeetupStore {
  private readonly _state = signal<EventState>(this.loadInitialState());

  readonly state = this._state.asReadonly();
  readonly dualPanelMode = signal<boolean>(false);
  readonly showCodeRefs = signal<boolean>(true);
  readonly globalFeedback = signal<ActionFeedback | null>(null);

  readonly capabilities = computed(() => getPhaseCapabilities(this._state()));
  readonly effectiveWalkinSeats = computed(() => getEffectiveWalkinSeats(this._state()));

  readonly actors = computed<Actor[]>(() => {
    const s = this._state();
    const staffActors: Actor[] = s.staff.map((st) => ({
      id: st.id,
      role: 'staff',
      displayName: `${st.displayName}（${st.roleLabel}）`,
      shortLabel: st.roleLabel,
    }));
    const participantActors: Actor[] = s.participants.map((p) => ({
      id: p.id,
      role: 'participant',
      displayName: `参加者${p.code} ${p.displayName}`,
      shortLabel: `参加者${p.code}`,
    }));
    return [...staffActors, ...participantActors];
  });

  readonly trackMetrics = computed(() => {
    const s = this._state();
    return {
      onsite_general: getTrackMetrics(s, 'onsite_general'),
      onsite_staff: getTrackMetrics(s, 'onsite_staff'),
      online: getTrackMetrics(s, 'online'),
      handson_x: getTrackMetrics(s, 'handson_x'),
      handson_y: getTrackMetrics(s, 'handson_y'),
    };
  });

  constructor() {
    if (typeof window !== 'undefined') {
      window.addEventListener('storage', (event) => {
        if (event.key === STORAGE_KEY && event.newValue) {
          try {
            const parsed = JSON.parse(event.newValue) as EventState;
            if (parsed && typeof parsed.version === 'number') {
              this._state.set(parsed);
            }
          } catch {
            // ignore corrupted storage payloads
          }
        }
      });
    }
  }

  private loadInitialState(): EventState {
    if (typeof window !== 'undefined' && window.localStorage) {
      try {
        const raw = window.localStorage.getItem(STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw) as EventState;
          if (parsed && parsed.tracks && parsed.schedule && Array.isArray(parsed.registrations)) {
            return parsed;
          }
        }
      } catch {
        // fallback to default seed
      }
    }
    return createDemo90State();
  }

  private readLatestPersistedState(): EventState {
    const inMemory = this._state();
    if (typeof window !== 'undefined' && window.localStorage) {
      try {
        const raw = window.localStorage.getItem(STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw) as EventState;
          if (parsed && typeof parsed.version === 'number' && parsed.version > inMemory.version) {
            return parsed;
          }
        }
      } catch {
        // ignore
      }
    }
    return inMemory;
  }

  private persist(state: EventState): void {
    if (typeof window !== 'undefined' && window.localStorage) {
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      } catch {
        // ignore quota errors
      }
    }
  }

  /**
   * Executes a pure domain operation against the LATEST state (checking localStorage for cross-tab changes),
   * persists on success, and updates signals.
   */
  private execute<T>(fn: (latestState: EventState) => ActionResult<T>): ActionResult<T> {
    const latest = this.readLatestPersistedState();
    const result = fn(latest);

    if (result.ok) {
      this._state.set(result.state);
      this.persist(result.state);
    } else if (latest.version !== this._state().version) {
      // Sync stale tab to latest state even when action failed due to conflict
      this._state.set(latest);
    }

    this.globalFeedback.set({
      ok: result.ok,
      message: result.message,
      sourceRef: result.sourceRef,
      errorCode: result.errorCode,
      timestamp: Date.now(),
    });

    return result;
  }

  resetToPreset(presetId: PresetId): void {
    const next = createPresetState(presetId);
    this._state.set(next);
    this.persist(next);
    const labelMap: Record<PresetId, string> = {
      demo90: '90秒デモ初期状態（18:00）',
      lottery: '抽選プレビュー用データ（18:00）',
      checkin: '受付開始後データ（19:10・スタッフ2人用）',
    };
    this.globalFeedback.set({
      ok: true,
      message: `${labelMap[presetId]}にリセットしました。`,
      sourceRef: 'src/app/domain/seed.ts#createPresetState',
      timestamp: Date.now(),
    });
  }

  resetToBeforeOpen(): void {
    const next = createBeforeOpenState();
    this._state.set(next);
    this.persist(next);
    this.globalFeedback.set({
      ok: true,
      message: '募集開始前（17:20）状態にリセットしました（先着/抽選方式の切替を試せます）。',
      sourceRef: 'src/app/domain/seed.ts#createBeforeOpenState',
      timestamp: Date.now(),
    });
  }

  // --- Clock ---
  advanceTime(deltaMinutes: number, actorId: string) {
    return this.execute((s) => advanceClock(s, deltaMinutes, actorId));
  }

  // --- Main Registration & Offers ---
  setMode(mode: RecruitmentMode, actorId: string) {
    return this.execute((s) => setOnsiteGeneralMode(s, mode, actorId));
  }

  applyMain(participantId: string, trackId: 'onsite_general' | 'online', actorId: string) {
    return this.execute((s) => applyMainTrack(s, participantId, trackId, actorId));
  }

  cancelMain(participantId: string, actorId: string) {
    return this.execute((s) => cancelMainRegistration(s, participantId, actorId));
  }

  acceptOfferById(offerId: string, participantId: string, actorId: string) {
    return this.execute((s) => acceptOffer(s, offerId, participantId, actorId));
  }

  declineOfferById(offerId: string, participantId: string, actorId: string) {
    return this.execute((s) => declineOffer(s, offerId, participantId, actorId));
  }

  switchTrack(participantId: string, targetTrackId: 'onsite_general' | 'online', actorId: string) {
    return this.execute((s) => switchParticipationTrack(s, participantId, targetTrackId, actorId));
  }

  changeCapacity(trackId: TrackId, newCapacity: number, actorId: string) {
    return this.execute((s) => updateTrackCapacity(s, trackId, newCapacity, actorId));
  }

  markRead(notificationId: string) {
    return this.execute((s) => markNotificationRead(s, notificationId));
  }

  // --- Hands-on ---
  applyHandsonTrack(participantId: string, trackId: HandsonTrackId, actorId: string) {
    return this.execute((s) => applyHandson(s, participantId, trackId, actorId));
  }

  cancelHandsonTrack(participantId: string, trackId: HandsonTrackId, actorId: string) {
    return this.execute((s) => cancelHandsonRegistration(s, participantId, trackId, actorId));
  }

  cancelHandsonByStaff(trackId: HandsonTrackId, reason: string, actorId: string) {
    return this.execute((s) => cancelHandsonSession(s, trackId, reason, actorId));
  }

  // --- Lottery & Invitations ---
  runLotteryPreview(seed: string, actorId: string) {
    return this.execute((s) => previewLottery(s, seed, actorId));
  }

  runLotteryPublish(preview: LotteryPreview | null, actorId: string) {
    return this.execute((s) => publishLottery(s, preview, actorId));
  }

  issueStaffInvitation(participantId: string, durationMinutes: number, actorId: string) {
    return this.execute((s) => sendStaffInvitation(s, participantId, durationMinutes, actorId));
  }

  transferStaffToGeneral(count: number, actorId: string) {
    return this.execute((s) => transferStaffQuotaToGeneral(s, count, actorId));
  }

  // --- Event Change & Venue Announcements ---
  saveVenueDraft(venueName: string, venueAddress: string, message: string) {
    return this.execute((s) => updateVenueDraft(s, venueName, venueAddress, message));
  }

  publishVenueNotice(expectedContentHash: string, actorId: string) {
    return this.execute((s) => publishVenueAnnouncement(s, expectedContentHash, actorId));
  }

  confirmOnlineOnly(preview: OnlineOnlyImpactPreview | null, reason: string, actorId: string) {
    return this.execute((s) => confirmSwitchToOnlineOnly(s, preview, reason, actorId));
  }

  // --- Check-in, Bulk Check-in, No-Show & Walk-in ---
  checkin(codeOrId: string, actorId: string) {
    return this.execute((s) => checkinByCode(s, codeOrId, actorId));
  }

  revertCheckin(registrationId: string, reason: string, actorId: string) {
    return this.execute((s) => undoCheckin(s, registrationId, reason, actorId));
  }

  runBulkCheckin(rawText: string, actorId: string) {
    return this.execute((s) => executeBulkCheckin(s, rawText, actorId));
  }

  confirmNoShow(snapshot: NoShowPreviewSnapshot, reason: string, actorId: string) {
    return this.execute((s) => markNoShow(s, snapshot, reason, actorId));
  }

  assignWalkin(participantId: string, actorId: string) {
    return this.execute((s) => assignWalkinParticipant(s, participantId, actorId));
  }

  reviveNoShow(registrationId: string, actorId: string) {
    return this.execute((s) => reviveNoShowParticipant(s, registrationId, actorId));
  }
}
