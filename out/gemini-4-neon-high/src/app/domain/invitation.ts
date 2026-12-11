import {
  getActiveMainRegistration,
  getTrackLabel,
  getTrackMetrics,
} from './capacity';
import {
  cloneState,
  commitSuccess,
  failResult,
  generateRegistrationCode,
  getParticipantLabel,
  nextSeq,
  pushAudit,
  pushNotification,
} from './helpers';
import { ActionResult, EventState, Registration, SeatOffer } from './models';
import { promoteWaitlist, statusJa } from './promotion';
import { formatMinuteTime } from './time';

/**
 * Staff sends a time-limited invitation from onsite_staff reserved quota.
 * Holds 1 seat in onsite_staff until accepted, declined, or expired.
 * Enforces single active main-event registration invariant.
 */
export function sendStaffInvitation(
  originalState: EventState,
  participantId: string,
  durationMinutes: number,
  actorId: string,
): ActionResult<SeatOffer> {
  const sourceRef = 'src/app/domain/invitation.ts#sendStaffInvitation';
  const now = originalState.currentTime;

  if (originalState.eventFormat === 'online_only') {
    return failResult(
      originalState,
      'オンラインのみ開催のため現地登壇者・スタッフ招待は発行できません。',
      'ONLINE_ONLY_EVENT',
      sourceRef,
    );
  }
  if (now >= originalState.schedule.registrationCloseAt || originalState.registrationClosed) {
    return failResult(
      originalState,
      `募集締切（${formatMinuteTime(originalState.schedule.registrationCloseAt)}）を過ぎているため招待を発行できません。`,
      'AFTER_CLOSE',
      sourceRef,
    );
  }
  if (!Number.isInteger(durationMinutes) || durationMinutes < 1) {
    return failResult(
      originalState,
      '招待の有効期限は1分以上の整数で指定してください。',
      'INVALID_DURATION',
      sourceRef,
    );
  }

  const staffMetrics = getTrackMetrics(originalState, 'onsite_staff');
  if (staffMetrics.availableSeats <= 0) {
    return failResult(
      originalState,
      '登壇者・スタッフ確保枠に未使用の空席がありません。',
      'NO_STAFF_QUOTA',
      sourceRef,
    );
  }

  const existing = getActiveMainRegistration(originalState, participantId);
  if (existing) {
    return failResult(
      originalState,
      `${getParticipantLabel(originalState, participantId)}はすでに${getTrackLabel(originalState, existing.trackId)}で有効な申込（${statusJa(existing.status)}）を持っているため招待できません。`,
      'ALREADY_HAS_ACTIVE_MAIN',
      sourceRef,
    );
  }

  const state = cloneState(originalState);
  const expiresAt = Math.min(now + durationMinutes, state.schedule.registrationCloseAt);
  const regSeq = nextSeq(state);
  const offerSeq = nextSeq(state);
  const code = generateRegistrationCode(state, 'onsite_staff', participantId);
  const offerId = `INV-${String(offerSeq).padStart(3, '0')}`;

  const reg: Registration = {
    id: `REG-${String(regSeq).padStart(4, '0')}`,
    code,
    participantId,
    trackId: 'onsite_staff',
    status: 'invited',
    source: 'invitation',
    createdAt: now,
    updatedAt: now,
    seq: regSeq,
    offerId,
    checkinStatus: 'not_checked_in',
  };

  const offer: SeatOffer = {
    id: offerId,
    kind: 'staff_invitation',
    registrationId: reg.id,
    participantId,
    trackId: 'onsite_staff',
    createdAt: now,
    expiresAt,
    status: 'pending',
    issuedBy: actorId,
  };

  state.registrations.push(reg);
  state.offers.push(offer);

  const pLabel = getParticipantLabel(state, participantId);
  pushNotification(state, {
    participantId,
    type: 'invitation',
    title: `【登壇者・スタッフ招待】現地確保枠（${offerId}）`,
    body: `登壇者・スタッフ確保枠への招待が届きました。期限 ${formatMinuteTime(expiresAt)} 未満までに承諾すると確定します。辞退または期限切れで枠は解放されます。`,
    offerId,
    trackId: 'onsite_staff',
    expiresAt,
  });

  pushAudit(state, {
    actorId,
    actionType: 'SEND_STAFF_INVITATION',
    summary: `${pLabel}へ登壇者・スタッフ招待（${offerId}）を送信`,
    effects: [
      `登壇者・スタッフ枠: 1席を取り置き（${code} / 期限 ${formatMinuteTime(expiresAt)}）`,
      `${pLabel}へ招待通知を送信`,
    ],
    sourceRef,
  });

  return commitSuccess(
    state,
    `${pLabel}へ登壇者・スタッフ招待（${offerId} / 期限 ${formatMinuteTime(expiresAt)}）を送信しました。`,
    sourceRef,
    offer,
  );
}

/**
 * Staff transfers unused onsite_staff quota seats to onsite_general.
 * Freed general seats immediately trigger promotion in FCFS order or published lottery waitlist order.
 */
export function transferStaffQuotaToGeneral(
  originalState: EventState,
  count: number,
  actorId: string,
): ActionResult {
  const sourceRef = 'src/app/domain/invitation.ts#transferStaffQuotaToGeneral';
  if (originalState.eventFormat === 'online_only') {
    return failResult(
      originalState,
      'オンラインのみ開催のため確保枠を移管できません。',
      'ONLINE_ONLY_EVENT',
      sourceRef,
    );
  }
  if (!Number.isInteger(count) || count < 1) {
    return failResult(
      originalState,
      '移管数は1以上の整数を指定してください。',
      'INVALID_TRANSFER_COUNT',
      sourceRef,
    );
  }

  const staffMetrics = getTrackMetrics(originalState, 'onsite_staff');
  if (count > staffMetrics.availableSeats) {
    return failResult(
      originalState,
      `未使用の登壇者・スタッフ確保枠は ${staffMetrics.availableSeats}席 のみのため、${count}席 は移管できません。`,
      'INSUFFICIENT_UNUSED_STAFF_QUOTA',
      sourceRef,
    );
  }

  const state = cloneState(originalState);
  const prevStaffCap = state.tracks.onsite_staff.capacity;
  const prevGeneralCap = state.tracks.onsite_general.capacity;
  state.tracks.onsite_staff.capacity -= count;
  state.tracks.onsite_general.capacity += count;

  const effects: string[] = [
    `登壇者・スタッフ枠: 定員 ${prevStaffCap} → ${state.tracks.onsite_staff.capacity}`,
    `現地一般枠: 定員 ${prevGeneralCap} → ${state.tracks.onsite_general.capacity}（+${count}席移管）`,
  ];

  // Promote general waitlist according to FCFS or published lottery order
  promoteWaitlist(state, 'onsite_general', state.currentTime, effects);

  pushAudit(state, {
    actorId,
    actionType: 'TRANSFER_STAFF_QUOTA',
    summary: `未使用の登壇者・スタッフ枠 ${count}席 を現地一般枠へ移管`,
    effects,
    sourceRef,
  });

  return commitSuccess(
    state,
    `未使用の登壇者・スタッフ確保枠 ${count}席 を現地一般枠へ移管しました。`,
    sourceRef,
  );
}
