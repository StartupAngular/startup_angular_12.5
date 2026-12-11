import { getTrackLabel } from './capacity';
import {
  cloneState,
  commitSuccess,
  failResult,
  findRegistrationById,
  getParticipantLabel,
  pushAudit,
  pushNotification,
} from './helpers';
import { ActionResult, EventState, MinuteTime, SeatOffer } from './models';
import { promoteWaitlist, statusJa } from './promotion';
import { formatMinuteTime } from './time';

type ScheduledEvent =
  | { type: 'registration_close'; at: MinuteTime }
  | { type: 'offer_expire'; at: MinuteTime; offerId: string };

function findEarliestScheduledEvent(
  state: EventState,
  targetTime: MinuteTime,
): ScheduledEvent | null {
  let earliest: ScheduledEvent | null = null;

  if (!state.registrationClosed && state.schedule.registrationCloseAt <= targetTime) {
    earliest = {
      type: 'registration_close',
      at: state.schedule.registrationCloseAt,
    };
  }

  for (const offer of state.offers) {
    if (offer.status !== 'pending') continue;
    if (offer.expiresAt > targetTime) continue;

    // If an offer expires at the exact same timestamp as registrationCloseAt,
    // registration_close takes precedence so no 0-minute promotion is issued.
    if (earliest === null || offer.expiresAt < earliest.at) {
      earliest = {
        type: 'offer_expire',
        at: offer.expiresAt,
        offerId: offer.id,
      };
    }
  }

  return earliest;
}

function closeRegistrationAtDeadline(state: EventState, at: MinuteTime): void {
  state.registrationClosed = true;
  const effects: string[] = [
    `募集締切（${formatMinuteTime(at)}）到達: 新規申込・参加方法変更・繰り上げ・未回答案内の承諾を終了`,
  ];

  // Terminate all pending offers & invitations
  for (const offer of state.offers) {
    if (offer.status !== 'pending') continue;
    offer.status = 'closed_at_deadline';
    offer.respondedAt = at;
    const reg = findRegistrationById(state, offer.registrationId);
    if (reg) {
      reg.status = 'closed_at_deadline';
      reg.updatedAt = at;
    }
    const trackLabel = getTrackLabel(state, offer.trackId);
    const pLabel = getParticipantLabel(state, offer.participantId);
    pushNotification(state, {
      participantId: offer.participantId,
      type: 'expired',
      title: `【募集締切】${trackLabel}の案内が終了しました`,
      body: `募集締切（${formatMinuteTime(at)}）のため、未回答の案内（${offer.id}）は終了しました。`,
      at,
      offerId: offer.id,
      trackId: offer.trackId,
    });
    effects.push(`${trackLabel}: ${pLabel}の取り置き（${offer.id}）を締切終了`);
  }

  // Terminate remaining waitlists & unpublished lottery applications
  for (const reg of state.registrations) {
    if (reg.status === 'waitlisted' || reg.status === 'lottery_applied') {
      const prev = reg.status;
      reg.status = 'closed_at_deadline';
      reg.updatedAt = at;
      const trackLabel = getTrackLabel(state, reg.trackId);
      const pLabel = getParticipantLabel(state, reg.participantId);
      pushNotification(state, {
        participantId: reg.participantId,
        type: 'expired',
        title: `【募集締切】${trackLabel}の${statusJa(prev)}が終了しました`,
        body: `募集締切（${formatMinuteTime(at)}）により${trackLabel}の${statusJa(prev)}は終了しました。`,
        at,
        trackId: reg.trackId,
      });
      effects.push(`${trackLabel}: ${pLabel}の${statusJa(prev)}を締切終了`);
    }
  }

  pushAudit(state, {
    actorId: 'SYSTEM',
    actionType: 'REGISTRATION_CLOSE',
    summary: `募集締切（${formatMinuteTime(at)}）処理を実行`,
    effects,
    sourceRef: 'src/app/domain/clock.ts#closeRegistrationAtDeadline',
    at,
  });
}

function expireOfferAtTime(state: EventState, offer: SeatOffer, at: MinuteTime): void {
  offer.status = 'expired';
  offer.respondedAt = at;

  const reg = findRegistrationById(state, offer.registrationId);
  if (reg && (reg.status === 'offered' || reg.status === 'invited')) {
    reg.status = 'expired';
    reg.updatedAt = at;
  }

  const trackLabel = getTrackLabel(state, offer.trackId);
  const pLabel = getParticipantLabel(state, offer.participantId);
  const kindLabel = offer.kind === 'staff_invitation' ? '招待' : '繰り上げ案内';

  const effects: string[] = [
    `${trackLabel}: ${pLabel}の${kindLabel}（${offer.id}）が期限切れ（${formatMinuteTime(at)}）→ 取り置き解放`,
  ];

  pushNotification(state, {
    participantId: offer.participantId,
    type: 'expired',
    title: `【期限切れ】${trackLabel}の${kindLabel}（${offer.id}）`,
    body: `回答期限（${formatMinuteTime(at)}）を過ぎたため、${trackLabel}の取り置きを解放しました。再申込する場合は最後尾に並びます。`,
    at,
    offerId: offer.id,
    trackId: offer.trackId,
    expiresAt: at,
  });

  if (offer.kind === 'waitlist_promotion') {
    promoteWaitlist(state, offer.trackId, at, effects);
  }

  pushAudit(state, {
    actorId: 'SYSTEM',
    actionType: 'OFFER_EXPIRED',
    summary: `${pLabel}の${trackLabel}${kindLabel}（${offer.id}）期限切れ`,
    effects,
    sourceRef: 'src/app/domain/clock.ts#expireOfferAtTime',
    at,
  });
}

/**
 * Advances the demo clock by deltaMinutes (e.g. +1, +10, +30) using a discrete-event loop.
 * Intermediate expirations, cascading waitlist promotions, and recruitment deadline closure
 * are processed in exact chronological order of occurrence.
 */
export function advanceClock(
  originalState: EventState,
  deltaMinutes: number,
  actorId: string,
): ActionResult<{ processedEvents: number }> {
  const sourceRef = 'src/app/domain/clock.ts#advanceClock';
  if (deltaMinutes <= 0) {
    return failResult(
      originalState,
      '進める時間は1分以上を指定してください。',
      'INVALID_DELTA',
      sourceRef,
    );
  }

  const state = cloneState(originalState);
  const startTime = state.currentTime;
  const targetTime = startTime + deltaMinutes;
  let processedEvents = 0;

  while (true) {
    const nextEvent = findEarliestScheduledEvent(state, targetTime);
    if (!nextEvent) break;

    state.currentTime = nextEvent.at;
    processedEvents++;

    if (nextEvent.type === 'registration_close') {
      closeRegistrationAtDeadline(state, nextEvent.at);
    } else {
      const offer = state.offers.find((o) => o.id === nextEvent.offerId);
      if (offer && offer.status === 'pending') {
        expireOfferAtTime(state, offer, nextEvent.at);
      }
    }
  }

  state.currentTime = targetTime;

  const milestones: string[] = [];
  if (startTime < state.schedule.registrationOpenAt && targetTime >= state.schedule.registrationOpenAt) {
    milestones.push(`募集開始時刻（${formatMinuteTime(state.schedule.registrationOpenAt)}）に到達`);
  }
  if (startTime < state.schedule.checkinOpenAt && targetTime >= state.schedule.checkinOpenAt) {
    milestones.push(`当日受付開始時刻（${formatMinuteTime(state.schedule.checkinOpenAt)}）に到達`);
  }
  if (startTime < state.schedule.walkinOpenAt && targetTime >= state.schedule.walkinOpenAt) {
    milestones.push(`当日枠開放可能時刻（${formatMinuteTime(state.schedule.walkinOpenAt)}）に到達`);
  }

  if (milestones.length > 0 || processedEvents === 0) {
    pushAudit(state, {
      actorId,
      actionType: 'CLOCK_ADVANCE',
      summary: `デモ時刻を +${deltaMinutes}分 進めました（${formatMinuteTime(startTime)} → ${formatMinuteTime(targetTime)}）`,
      effects:
        milestones.length > 0
          ? milestones
          : ['この時間帯での期限切れ・繰り上げイベントはありませんでした'],
      sourceRef,
      at: targetTime,
    });
  }

  const detail =
    processedEvents > 0
      ? `（途中で ${processedEvents} 件の期限切れ・締切イベントを発生時刻順に処理）`
      : '';

  return commitSuccess(
    state,
    `デモ時刻を ${formatMinuteTime(startTime)} → ${formatMinuteTime(targetTime)} へ進めました${detail}`,
    sourceRef,
    { processedEvents },
  );
}
