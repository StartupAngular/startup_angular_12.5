import {
  ActionResult,
  AppNotification,
  AuditEntry,
  EventState,
  MinuteTime,
  NotificationType,
  Participant,
  Registration,
  SeatOffer,
  TrackId,
} from './models';

export function cloneState(state: EventState): EventState {
  return structuredClone(state);
}

export function nextSeq(state: EventState): number {
  const seq = state.nextSeq;
  state.nextSeq += 1;
  return seq;
}

export function generateRegistrationCode(
  state: EventState,
  trackId: TrackId,
  participantId: string,
  prefixOverride?: string,
): string {
  const pCode = participantId.replace('P-', '');
  const prefixMap: Record<TrackId, string> = {
    onsite_general: 'ONS',
    onsite_staff: 'STF',
    online: 'ONL',
    handson_x: 'HSX',
    handson_y: 'HSY',
  };
  const prefix = prefixOverride ?? prefixMap[trackId];
  const num = String(state.nextCodeSeq).padStart(2, '0');
  state.nextCodeSeq += 1;
  return `${prefix}-${pCode}${num}`;
}

export function findParticipant(state: EventState, participantId: string): Participant | undefined {
  return state.participants.find((p) => p.id === participantId);
}

export function getActorDisplayName(state: EventState, actorId: string): string {
  if (actorId === 'SYSTEM') return 'システム（時計・自動処理）';
  const staff = state.staff.find((s) => s.id === actorId);
  if (staff) return `${staff.displayName}（${staff.roleLabel}）`;
  const p = state.participants.find((x) => x.id === actorId);
  if (p) return `参加者${p.code} ${p.displayName}`;
  return actorId;
}

export function getParticipantLabel(state: EventState, participantId: string): string {
  const p = findParticipant(state, participantId);
  return p ? `参加者${p.code}（${p.displayName}）` : participantId;
}

export function pushNotification(
  state: EventState,
  params: {
    participantId: string;
    type: NotificationType;
    title: string;
    body: string;
    at?: MinuteTime;
    offerId?: string;
    trackId?: TrackId;
    expiresAt?: MinuteTime;
  },
): AppNotification {
  const seq = nextSeq(state);
  const notif: AppNotification = {
    id: `NTF-${String(seq).padStart(4, '0')}`,
    participantId: params.participantId,
    type: params.type,
    title: params.title,
    body: params.body,
    createdAt: params.at ?? state.currentTime,
    seq,
    readAt: null,
    respondedAt: null,
    offerId: params.offerId,
    trackId: params.trackId,
    expiresAt: params.expiresAt,
  };
  state.notifications.unshift(notif);
  return notif;
}

export function markOfferNotificationsResponded(
  state: EventState,
  offerId: string,
  at: MinuteTime,
): void {
  for (const n of state.notifications) {
    if (n.offerId === offerId && n.respondedAt === null) {
      n.respondedAt = at;
    }
  }
}

export function pushAudit(
  state: EventState,
  params: {
    actorId: string;
    actionType: string;
    summary: string;
    effects: string[];
    sourceRef: string;
    reason?: string;
    at?: MinuteTime;
  },
): AuditEntry {
  const seq = nextSeq(state);
  const entry: AuditEntry = {
    id: `AUD-${String(seq).padStart(4, '0')}`,
    timestamp: params.at ?? state.currentTime,
    seq,
    actorId: params.actorId,
    actorName: getActorDisplayName(state, params.actorId),
    actionType: params.actionType,
    summary: params.summary,
    reason: params.reason,
    effects: params.effects,
    sourceRef: params.sourceRef,
  };
  state.auditLog.unshift(entry);
  return entry;
}

export function commitSuccess<T = undefined>(
  state: EventState,
  message: string,
  sourceRef: string,
  data?: T,
): ActionResult<T> {
  state.version += 1;
  return {
    ok: true,
    state,
    message,
    sourceRef,
    data,
  };
}

export function failResult<T = undefined>(
  originalState: EventState,
  message: string,
  errorCode: string,
  sourceRef: string,
  data?: T,
): ActionResult<T> {
  return {
    ok: false,
    state: originalState,
    message,
    errorCode,
    sourceRef,
    data,
  };
}

export function findRegistrationById(
  state: EventState,
  registrationId: string,
): Registration | undefined {
  return state.registrations.find((r) => r.id === registrationId);
}

export function findOfferById(state: EventState, offerId: string): SeatOffer | undefined {
  return state.offers.find((o) => o.id === offerId);
}
