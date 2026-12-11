import {
  getActiveHandsonRegistrations,
  getOrderedWaitlist,
  getTrackLabel,
  getTrackMetrics,
} from './capacity';
import {
  findOfferById,
  getParticipantLabel,
  nextSeq,
  pushNotification,
} from './helpers';
import {
  EventState,
  HandsonTrackId,
  MinuteTime,
  OfferStatus,
  RegistrationStatus,
  SeatOffer,
  TrackId,
} from './models';
import { formatMinuteTime } from './time';

export const OFFER_WINDOW_MINUTES = 10;

export function canPromoteTrack(
  state: EventState,
  trackId: TrackId,
  at: MinuteTime,
): boolean {
  if (state.registrationClosed) return false;
  if (at < state.schedule.registrationOpenAt || at >= state.schedule.registrationCloseAt) {
    return false;
  }
  const track = state.tracks[trackId];
  if (!track || track.cancelled) return false;
  if (trackId === 'onsite_staff') return false;
  if (state.eventFormat === 'online_only' && trackId !== 'online') return false;
  if (
    trackId === 'onsite_general' &&
    track.mode === 'lottery' &&
    state.lottery.status !== 'published'
  ) {
    return false;
  }
  return true;
}

/**
 * Promotes waitlisted registrations for a track while capacity is available.
 * Each promotion creates a unique SeatOffer holding 1 seat until min(at + 10m, registrationCloseAt).
 */
export function promoteWaitlist(
  state: EventState,
  trackId: TrackId,
  at: MinuteTime,
  effects: string[],
): SeatOffer[] {
  const createdOffers: SeatOffer[] = [];

  while (canPromoteTrack(state, trackId, at)) {
    const metrics = getTrackMetrics(state, trackId);
    if (metrics.availableSeats <= 0) break;

    const waitlist = getOrderedWaitlist(state, trackId);
    if (waitlist.length === 0) break;

    const nextReg = waitlist[0];
    const expiresAt = Math.min(at + OFFER_WINDOW_MINUTES, state.schedule.registrationCloseAt);
    if (expiresAt <= at) break;

    const offerSeq = nextSeq(state);
    const offer: SeatOffer = {
      id: `OFF-${String(offerSeq).padStart(3, '0')}`,
      kind: 'waitlist_promotion',
      registrationId: nextReg.id,
      participantId: nextReg.participantId,
      trackId,
      createdAt: at,
      expiresAt,
      status: 'pending',
    };

    state.offers.push(offer);
    nextReg.status = 'offered';
    nextReg.offerId = offer.id;
    nextReg.updatedAt = at;

    const trackLabel = getTrackLabel(state, trackId);
    const pLabel = getParticipantLabel(state, nextReg.participantId);
    pushNotification(state, {
      participantId: nextReg.participantId,
      type: 'promotion',
      title: `【繰り上げ案内】${trackLabel}（${offer.id}）`,
      body: `${trackLabel}に空席が出ました。期限 ${formatMinuteTime(expiresAt)} 未満までに承諾すると確定します（期限ちょうどの承諾は不可）。`,
      at,
      offerId: offer.id,
      trackId,
      expiresAt,
    });

    effects.push(
      `${trackLabel}: ${pLabel}へ繰り上げ案内を発行（${offer.id} / 期限 ${formatMinuteTime(expiresAt)}）`,
    );
    createdOffers.push(offer);
  }

  return createdOffers;
}

/**
 * Releases all active hands-on registrations/offers when a participant leaves onsite
 * (via cancellation or switching to online), and triggers promotions in affected hands-on tracks.
 */
export function releaseParticipantHandsonOnOnsiteLeave(
  state: EventState,
  participantId: string,
  at: MinuteTime,
  effects: string[],
): void {
  const activeHandson = getActiveHandsonRegistrations(state, participantId);
  const pLabel = getParticipantLabel(state, participantId);

  for (const reg of activeHandson) {
    const prevStatus = reg.status;
    const heldSeat = prevStatus === 'confirmed' || prevStatus === 'offered';
    reg.status = 'cancelled';
    reg.updatedAt = at;

    if (prevStatus === 'offered' && reg.offerId) {
      const offer = findOfferById(state, reg.offerId);
      if (offer && offer.status === 'pending') {
        offer.status = 'released_by_onsite_leave';
        offer.respondedAt = at;
      }
    }

    const trackLabel = getTrackLabel(state, reg.trackId);
    effects.push(
      `${trackLabel}: 現地離脱に伴い${pLabel}の${statusJa(prevStatus)}を解放`,
    );

    if (heldSeat) {
      promoteWaitlist(state, reg.trackId, at, effects);
    }
  }
}

/**
 * Releases the OTHER simultaneous hands-on track when one hands-on is confirmed,
 * immediately promoting the next waitlisted person on that other hands-on track.
 */
export function releaseOtherHandsonOnConfirm(
  state: EventState,
  participantId: string,
  confirmedTrackId: HandsonTrackId,
  at: MinuteTime,
  effects: string[],
): void {
  const otherTrackId: HandsonTrackId =
    confirmedTrackId === 'handson_x' ? 'handson_y' : 'handson_x';
  const otherReg = state.registrations.find(
    (r) =>
      r.participantId === participantId &&
      r.trackId === otherTrackId &&
      (r.status === 'waitlisted' || r.status === 'offered'),
  );
  if (!otherReg) return;

  const prevStatus = otherReg.status;
  const heldSeat = prevStatus === 'offered';
  otherReg.status = 'released_by_other_handson';
  otherReg.updatedAt = at;

  if (heldSeat && otherReg.offerId) {
    const offer = findOfferById(state, otherReg.offerId);
    if (offer && offer.status === 'pending') {
      offer.status = 'released_by_other_handson';
      offer.respondedAt = at;
    }
  }

  const otherLabel = getTrackLabel(state, otherTrackId);
  const pLabel = getParticipantLabel(state, participantId);
  effects.push(
    `${otherLabel}: 片方のハンズオン確定により${pLabel}の${statusJa(prevStatus)}を自動解放`,
  );

  if (heldSeat) {
    promoteWaitlist(state, otherTrackId, at, effects);
  }
}

export function terminatePendingOffer(
  state: EventState,
  offer: SeatOffer,
  offerStatus: OfferStatus,
  regStatus: RegistrationStatus,
  at: MinuteTime,
): void {
  offer.status = offerStatus;
  offer.respondedAt = at;
  const reg = state.registrations.find((r) => r.id === offer.registrationId);
  if (reg) {
    reg.status = regStatus;
    reg.updatedAt = at;
  }
}

export function statusJa(status: RegistrationStatus): string {
  switch (status) {
    case 'confirmed':
      return '確定';
    case 'waitlisted':
      return 'キャンセル待ち';
    case 'offered':
      return '繰り上げ回答待ち（取り置き）';
    case 'lottery_applied':
      return '抽選応募中';
    case 'invited':
      return '招待回答待ち（取り置き）';
    case 'cancelled':
      return 'キャンセル済み';
    case 'declined':
      return '辞退';
    case 'expired':
      return '期限切れ';
    case 'closed_at_deadline':
      return '募集締切で終了';
    case 'session_cancelled':
      return 'セッション中止で終了';
    case 'event_changed_ended':
      return '開催変更により終了';
    case 'released_by_other_handson':
      return '別ハンズオン確定により解放';
    case 'noshow':
      return '欠席扱い';
  }
}
