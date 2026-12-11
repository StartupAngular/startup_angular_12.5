import {
  getActiveHandsonForTrack,
  getActiveHandsonRegistrations,
  getNextWaitlistOrder,
  getTrackLabel,
  getTrackMetrics,
  isOnsiteConfirmed,
} from './capacity';
import {
  cloneState,
  commitSuccess,
  failResult,
  findOfferById,
  findRegistrationById,
  generateRegistrationCode,
  getParticipantLabel,
  markOfferNotificationsResponded,
  nextSeq,
  pushAudit,
  pushNotification,
} from './helpers';
import { ActionResult, EventState, HandsonTrackId, Registration } from './models';
import {
  promoteWaitlist,
  releaseOtherHandsonOnConfirm,
  statusJa,
} from './promotion';
import { formatMinuteTime } from './time';

/**
 * Onsite-confirmed participant applies to Hands-on X or Y.
 * Can waitlist or receive offers on BOTH X and Y, but can only confirm ONE.
 * If confirmed directly, automatically releases waitlist/offer on the other hands-on and promotes next.
 */
export function applyHandson(
  originalState: EventState,
  participantId: string,
  trackId: HandsonTrackId,
  actorId: string,
): ActionResult {
  const sourceRef = 'src/app/domain/handson.ts#applyHandson';
  const now = originalState.currentTime;

  if (now < originalState.schedule.registrationOpenAt || now >= originalState.schedule.registrationCloseAt || originalState.registrationClosed) {
    return failResult(
      originalState,
      '募集期間外のためハンズオンに申し込めません。',
      'OUTSIDE_REGISTRATION',
      sourceRef,
    );
  }
  if (originalState.eventFormat === 'online_only') {
    return failResult(
      originalState,
      'オンラインのみ開催のため現地ハンズオンには申し込めません。',
      'ONLINE_ONLY_EVENT',
      sourceRef,
    );
  }
  if (originalState.tracks[trackId].cancelled) {
    return failResult(
      originalState,
      `${getTrackLabel(originalState, trackId)}は中止されているため申し込めません。`,
      'HANDSON_CANCELLED',
      sourceRef,
    );
  }
  if (!isOnsiteConfirmed(originalState, participantId)) {
    return failResult(
      originalState,
      'ハンズオンに申し込めるのは現地確定者のみです。',
      'NOT_ONSITE_CONFIRMED',
      sourceRef,
    );
  }

  const alreadyOnTrack = getActiveHandsonForTrack(originalState, participantId, trackId);
  if (alreadyOnTrack) {
    return failResult(
      originalState,
      `すでに${getTrackLabel(originalState, trackId)}に申込済み（${statusJa(alreadyOnTrack.status)}）です。`,
      'ALREADY_APPLIED_HANDSON',
      sourceRef,
    );
  }

  const confirmedOther = getActiveHandsonRegistrations(originalState, participantId).find(
    (r) => r.status === 'confirmed' && r.trackId !== trackId,
  );
  if (confirmedOther) {
    return failResult(
      originalState,
      `同時刻の${getTrackLabel(originalState, confirmedOther.trackId)}がすでに確定しているため、${getTrackLabel(originalState, trackId)}には申し込めません。変更するには先に確定済みのハンズオンをキャンセルしてください。`,
      'OTHER_HANDSON_CONFIRMED',
      sourceRef,
    );
  }

  const state = cloneState(originalState);
  const metrics = getTrackMetrics(state, trackId);
  const canConfirmDirectly = metrics.availableSeats > 0 && metrics.waitlistCount === 0;
  const seq = nextSeq(state);
  const code = generateRegistrationCode(state, trackId, participantId);

  const reg: Registration = {
    id: `REG-${String(seq).padStart(4, '0')}`,
    code,
    participantId,
    trackId,
    status: canConfirmDirectly ? 'confirmed' : 'waitlisted',
    source: 'fcfs',
    createdAt: now,
    updatedAt: now,
    seq,
    waitlistOrder: canConfirmDirectly ? undefined : getNextWaitlistOrder(state, trackId),
    checkinStatus: 'not_checked_in',
  };
  state.registrations.push(reg);

  const trackLabel = getTrackLabel(state, trackId);
  const pLabel = getParticipantLabel(state, participantId);
  const effects: string[] = [];

  if (canConfirmDirectly) {
    effects.push(`${trackLabel}: ${pLabel}が確定（${code}）`);
    pushNotification(state, {
      participantId,
      type: 'confirmed',
      title: `【参加確定】${trackLabel}`,
      body: `${trackLabel}の参加が確定しました（${code}）。`,
      trackId,
    });
    // Release any waitlist/offer on the other simultaneous hands-on!
    releaseOtherHandsonOnConfirm(state, participantId, trackId, now, effects);
  } else {
    effects.push(`${trackLabel}: ${pLabel}をキャンセル待ち最後尾に登録（${code}）`);
  }

  pushAudit(state, {
    actorId,
    actionType: 'APPLY_HANDSON',
    summary: `${pLabel}が${trackLabel}に申込 → ${canConfirmDirectly ? '確定' : 'キャンセル待ち'}`,
    effects,
    sourceRef,
  });

  return commitSuccess(
    state,
    canConfirmDirectly
      ? `${trackLabel}が確定しました（${code}）。`
      : `${trackLabel}のキャンセル待ちに登録しました（${code}）。`,
    sourceRef,
  );
}

/**
 * Participant cancels only their Hands-on X or Y registration while preserving main onsite registration.
 */
export function cancelHandsonRegistration(
  originalState: EventState,
  participantId: string,
  trackId: HandsonTrackId,
  actorId: string,
): ActionResult {
  const sourceRef = 'src/app/domain/handson.ts#cancelHandsonRegistration';
  const active = getActiveHandsonForTrack(originalState, participantId, trackId);
  if (!active) {
    return failResult(
      originalState,
      `キャンセルできる${getTrackLabel(originalState, trackId)}の申込がありません。`,
      'NO_ACTIVE_HANDSON',
      sourceRef,
    );
  }

  const state = cloneState(originalState);
  const now = state.currentTime;
  const reg = findRegistrationById(state, active.id)!;
  const prevStatus = reg.status;
  const heldSeat = prevStatus === 'confirmed' || prevStatus === 'offered';

  reg.status = 'cancelled';
  reg.updatedAt = now;

  if (prevStatus === 'offered' && reg.offerId) {
    const offer = findOfferById(state, reg.offerId);
    if (offer && offer.status === 'pending') {
      offer.status = 'declined';
      offer.respondedAt = now;
      markOfferNotificationsResponded(state, offer.id, now);
    }
  }

  const trackLabel = getTrackLabel(state, trackId);
  const pLabel = getParticipantLabel(state, participantId);
  const effects: string[] = [
    `${trackLabel}: ${pLabel}がハンズオンのみキャンセル（${statusJa(prevStatus)} → キャンセル / 本体申込は維持）`,
  ];

  if (heldSeat) {
    promoteWaitlist(state, trackId, now, effects);
  }

  pushAudit(state, {
    actorId,
    actionType: 'CANCEL_HANDSON',
    summary: `${pLabel}が${trackLabel}のみをキャンセル`,
    effects,
    sourceRef,
  });

  return commitSuccess(
    state,
    `${trackLabel}をキャンセルしました（イベント本体の申込は維持されます）。`,
    sourceRef,
  );
}

/**
 * Staff cancels a Hands-on session (X or Y).
 * Notifies confirmed / waitlisted / offered participants, ends operations on that track,
 * and leaves main event registrations untouched.
 */
export function cancelHandsonSession(
  originalState: EventState,
  trackId: HandsonTrackId,
  reason: string,
  actorId: string,
): ActionResult {
  const sourceRef = 'src/app/domain/handson.ts#cancelHandsonSession';
  if (originalState.tracks[trackId].cancelled) {
    return failResult(
      originalState,
      `${getTrackLabel(originalState, trackId)}はすでに中止済みです。`,
      'ALREADY_CANCELLED',
      sourceRef,
    );
  }

  const trimmedReason = reason.trim() || '運営都合により開催中止';
  const state = cloneState(originalState);
  const now = state.currentTime;
  const track = state.tracks[trackId];
  track.cancelled = true;
  track.cancelledReason = trimmedReason;

  const trackLabel = track.label;
  const effects: string[] = [
    `${trackLabel}: セッション中止を確定（理由: ${trimmedReason} / イベント本体の申込は維持）`,
  ];

  const notifiedIds = new Set<string>();

  for (const reg of state.registrations) {
    if (
      reg.trackId === trackId &&
      (reg.status === 'confirmed' || reg.status === 'waitlisted' || reg.status === 'offered')
    ) {
      const prevStatus = reg.status;
      reg.status = 'session_cancelled';
      reg.updatedAt = now;

      if (prevStatus === 'offered' && reg.offerId) {
        const offer = findOfferById(state, reg.offerId);
        if (offer && offer.status === 'pending') {
          offer.status = 'cancelled_by_session_cancel';
          offer.respondedAt = now;
        }
      }

      if (!notifiedIds.has(reg.participantId)) {
        notifiedIds.add(reg.participantId);
        pushNotification(state, {
          participantId: reg.participantId,
          type: 'cancellation',
          title: `【開催中止】${trackLabel}は中止となりました`,
          body: `${formatMinuteTime(now)} に${trackLabel}の開催中止が決定しました（理由: ${trimmedReason}）。イベント本体の申込はそのまま維持されます。`,
          trackId,
        });
      }

      effects.push(
        `${trackLabel}: ${getParticipantLabel(state, reg.participantId)}（${statusJa(prevStatus)}）を終了・通知`,
      );
    }
  }

  pushAudit(state, {
    actorId,
    actionType: 'CANCEL_HANDSON_SESSION',
    summary: `${trackLabel}を中止（影響 ${notifiedIds.size}名）`,
    reason: trimmedReason,
    effects,
    sourceRef,
  });

  return commitSuccess(
    state,
    `${trackLabel}を中止し、対象者 ${notifiedIds.size}名 に通知しました。`,
    sourceRef,
  );
}
