import {
  getActiveMainRegistration,
  getNextWaitlistOrder,
  getTrackLabel,
  getTrackMetrics,
  hasActiveMainRegistration,
  isOnsiteMainTrack,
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
import {
  ActionResult,
  EventState,
  MainTrackId,
  RecruitmentMode,
  Registration,
  TrackId,
} from './models';
import {
  promoteWaitlist,
  releaseOtherHandsonOnConfirm,
  releaseParticipantHandsonOnOnsiteLeave,
  statusJa,
} from './promotion';
import { formatMinuteTime } from './time';

/**
 * Staff switches onsite_general recruitment mode (FCFS <-> Lottery) before registrationOpenAt.
 */
export function setOnsiteGeneralMode(
  originalState: EventState,
  mode: RecruitmentMode,
  actorId: string,
): ActionResult {
  const sourceRef = 'src/app/domain/registration.ts#setOnsiteGeneralMode';
  if (originalState.currentTime >= originalState.schedule.registrationOpenAt) {
    return failResult(
      originalState,
      `募集開始時刻（${formatMinuteTime(originalState.schedule.registrationOpenAt)}）以降は先着/抽選方式を変更できません。`,
      'MODE_LOCKED_AFTER_OPEN',
      sourceRef,
    );
  }
  if (originalState.eventFormat === 'online_only') {
    return failResult(
      originalState,
      'オンラインのみ開催に変更済みのため現地枠の設定を変更できません。',
      'ONLINE_ONLY_EVENT',
      sourceRef,
    );
  }

  const state = cloneState(originalState);
  state.tracks.onsite_general.mode = mode;
  state.lottery.status = mode === 'lottery' ? 'accepting' : 'not_applicable';
  state.lottery.lastPreview = null;

  pushAudit(state, {
    actorId,
    actionType: 'CHANGE_RECRUITMENT_MODE',
    summary: `現地一般枠の募集方式を「${mode === 'lottery' ? '抽選' : '先着'}」に変更`,
    effects: [`現地一般枠: 方式を ${mode === 'lottery' ? '抽選' : '先着'} に設定`],
    sourceRef,
  });

  return commitSuccess(
    state,
    `現地一般枠を「${mode === 'lottery' ? '抽選' : '先着'}」に設定しました。`,
    sourceRef,
  );
}

/**
 * Participant applies to a main event track (onsite_general or online).
 * Enforces single active main-event registration invariant across onsite/online/invitation.
 */
export function applyMainTrack(
  originalState: EventState,
  participantId: string,
  trackId: 'onsite_general' | 'online',
  actorId: string,
): ActionResult {
  const sourceRef = 'src/app/domain/registration.ts#applyMainTrack';
  const now = originalState.currentTime;

  if (now < originalState.schedule.registrationOpenAt) {
    return failResult(
      originalState,
      `募集開始時刻（${formatMinuteTime(originalState.schedule.registrationOpenAt)}）前のため申し込めません。`,
      'BEFORE_OPEN',
      sourceRef,
    );
  }
  if (now >= originalState.schedule.registrationCloseAt || originalState.registrationClosed) {
    return failResult(
      originalState,
      `募集締切（${formatMinuteTime(originalState.schedule.registrationCloseAt)}）を過ぎているため新規申込はできません。`,
      'AFTER_CLOSE',
      sourceRef,
    );
  }
  if (originalState.eventFormat === 'online_only' && trackId === 'onsite_general') {
    return failResult(
      originalState,
      '現地開催は取りやめとなりオンラインのみ開催のため、現地枠には申し込めません。',
      'ONLINE_ONLY_EVENT',
      sourceRef,
    );
  }

  const existing = getActiveMainRegistration(originalState, participantId);
  if (existing) {
    return failResult(
      originalState,
      `すでに${getTrackLabel(originalState, existing.trackId)}で有効な申込（${statusJa(existing.status)}）があるため、重複申込できません。`,
      'ALREADY_HAS_ACTIVE_MAIN',
      sourceRef,
    );
  }

  const state = cloneState(originalState);
  const track = state.tracks[trackId];
  const pLabel = getParticipantLabel(state, participantId);
  const seq = nextSeq(state);
  const code = generateRegistrationCode(state, trackId, participantId);

  // Lottery mode (before publish) on onsite_general
  if (trackId === 'onsite_general' && track.mode === 'lottery' && state.lottery.status !== 'published') {
    const reg: Registration = {
      id: `REG-${String(seq).padStart(4, '0')}`,
      code,
      participantId,
      trackId,
      status: 'lottery_applied',
      source: 'lottery',
      createdAt: now,
      updatedAt: now,
      seq,
      checkinStatus: 'not_checked_in',
    };
    state.registrations.push(reg);

    pushAudit(state, {
      actorId,
      actionType: 'LOTTERY_APPLY',
      summary: `${pLabel}が現地一般枠（抽選）へ応募`,
      effects: [`現地一般枠: ${pLabel}を抽選応募として登録（${code}）`],
      sourceRef,
    });

    return commitSuccess(
      state,
      `${pLabel}の現地一般枠（抽選）への応募を受け付けました（申込番号: ${code}）。`,
      sourceRef,
    );
  }

  // FCFS (or post-publish lottery general track): available seats prioritize waiting list
  const metrics = getTrackMetrics(state, trackId);
  const canConfirmDirectly = metrics.availableSeats > 0 && metrics.waitlistCount === 0;

  const reg: Registration = {
    id: `REG-${String(seq).padStart(4, '0')}`,
    code,
    participantId,
    trackId,
    status: canConfirmDirectly ? 'confirmed' : 'waitlisted',
    source: track.mode === 'lottery' ? 'lottery' : 'fcfs',
    createdAt: now,
    updatedAt: now,
    seq,
    waitlistOrder: canConfirmDirectly ? undefined : getNextWaitlistOrder(state, trackId),
    checkinStatus: 'not_checked_in',
  };
  state.registrations.push(reg);

  const trackLabel = getTrackLabel(state, trackId);
  const effects: string[] = [];

  if (canConfirmDirectly) {
    pushNotification(state, {
      participantId,
      type: 'confirmed',
      title: `【参加確定】${trackLabel}`,
      body: `${trackLabel}の申込が確定しました（申込番号: ${code}）。`,
      trackId,
    });
    effects.push(`${trackLabel}: ${pLabel}が確定（${code}）`);
  } else {
    effects.push(
      `${trackLabel}: 満席または待ち列ありのため${pLabel}をキャンセル待ち最後尾に登録（${code}）`,
    );
  }

  pushAudit(state, {
    actorId,
    actionType: 'APPLY_MAIN',
    summary: `${pLabel}が${trackLabel}に申込 → ${canConfirmDirectly ? '確定' : 'キャンセル待ち'}`,
    effects,
    sourceRef,
  });

  return commitSuccess(
    state,
    canConfirmDirectly
      ? `${trackLabel}の申込が確定しました（申込番号: ${code}）。`
      : `${trackLabel}のキャンセル待ちに登録しました（申込番号: ${code}）。`,
    sourceRef,
  );
}

/**
 * Participant cancels their own active main registration (confirmed / waitlisted / offered / lottery_applied).
 * Blocks cancellation if already checked in.
 * If leaving onsite, cascades to release hands-on registrations/offers and promotes waitlists.
 */
export function cancelMainRegistration(
  originalState: EventState,
  participantId: string,
  actorId: string,
): ActionResult {
  const sourceRef = 'src/app/domain/registration.ts#cancelMainRegistration';
  const active = getActiveMainRegistration(originalState, participantId);
  if (!active) {
    return failResult(
      originalState,
      'キャンセルできる有効な本体申込がありません。',
      'NO_ACTIVE_MAIN',
      sourceRef,
    );
  }

  if (active.checkinStatus === 'checked_in' && actorId === participantId) {
    return failResult(
      originalState,
      '受付済みのため本人からキャンセルできません。必要な場合は運営スタッフへ受付取消を依頼してください。',
      'ALREADY_CHECKED_IN',
      sourceRef,
    );
  }

  const state = cloneState(originalState);
  const now = state.currentTime;
  const reg = findRegistrationById(state, active.id)!;
  const prevStatus = reg.status;
  const heldSeat = prevStatus === 'confirmed' || prevStatus === 'offered' || prevStatus === 'invited';

  reg.status = 'cancelled';
  reg.updatedAt = now;

  if ((prevStatus === 'offered' || prevStatus === 'invited') && reg.offerId) {
    const offer = findOfferById(state, reg.offerId);
    if (offer && offer.status === 'pending') {
      offer.status = 'declined';
      offer.respondedAt = now;
      markOfferNotificationsResponded(state, offer.id, now);
    }
  }

  const pLabel = getParticipantLabel(state, participantId);
  const trackLabel = getTrackLabel(state, reg.trackId);
  const effects: string[] = [
    `${trackLabel}: ${pLabel}の申込（${reg.code} / ${statusJa(prevStatus)}）をキャンセル`,
  ];

  // Leaving onsite releases hands-on X/Y and cascades promotions
  if (isOnsiteMainTrack(reg.trackId)) {
    releaseParticipantHandsonOnOnsiteLeave(state, participantId, now, effects);
  }

  // Promote waitlist on main track if a seat was freed
  if (heldSeat && (reg.trackId === 'onsite_general' || reg.trackId === 'online')) {
    promoteWaitlist(state, reg.trackId, now, effects);
  }

  pushAudit(state, {
    actorId,
    actionType: 'CANCEL_MAIN',
    summary: `${pLabel}が${trackLabel}をキャンセル`,
    effects,
    sourceRef,
  });

  return commitSuccess(
    state,
    `${pLabel}の${trackLabel}申込をキャンセルしました。`,
    sourceRef,
  );
}

/**
 * Accepts a specific waitlist promotion offer (or staff invitation) by exact offerId.
 * - Rejects if offerId is not pending (old notification cannot accept a newer offer!).
 * - Rejects if currentTime >= offer.expiresAt (strictly less than: exact deadline is rejected!).
 * - Rejects if registration is closed.
 * - Allows acceptance even when track is currently over capacity (since offer already holds a seat).
 */
export function acceptOffer(
  originalState: EventState,
  offerId: string,
  participantId: string,
  actorId: string,
): ActionResult {
  const sourceRef = 'src/app/domain/registration.ts#acceptOffer';
  const now = originalState.currentTime;
  const offer = findOfferById(originalState, offerId);

  if (!offer || offer.participantId !== participantId) {
    return failResult(
      originalState,
      `指定された案内（${offerId}）が見つかりません。`,
      'OFFER_NOT_FOUND',
      sourceRef,
    );
  }

  if (offer.status !== 'pending') {
    const newerPending = originalState.offers.find(
      (o) =>
        o.participantId === participantId &&
        o.trackId === offer.trackId &&
        o.status === 'pending' &&
        o.id !== offer.id,
    );
    if (newerPending) {
      return failResult(
        originalState,
        `古い案内通知（${offer.id}）からは承諾できません。新しい案内通知（${newerPending.id} / 期限 ${formatMinuteTime(newerPending.expiresAt)}）から操作してください。`,
        'STALE_OFFER_SUPERSEDED',
        sourceRef,
      );
    }
    const reasonMap: Record<string, string> = {
      expired: `案内 ${offer.id} は期限切れ（${formatMinuteTime(offer.expiresAt)}）のため承諾できません。`,
      accepted: `案内 ${offer.id} はすでに承諾済みです。`,
      declined: `案内 ${offer.id} はすでに辞退済みです。`,
      closed_at_deadline: `募集締切により案内 ${offer.id} は終了しています。`,
      cancelled_by_event_change: `開催変更により案内 ${offer.id} は終了しています。`,
      cancelled_by_session_cancel: `セッション中止により案内 ${offer.id} は終了しています。`,
      released_by_other_handson: `別ハンズオンの確定により案内 ${offer.id} は自動解放されました。`,
      released_by_onsite_leave: `現地枠の離脱により案内 ${offer.id} は解放されました。`,
    };
    return failResult(
      originalState,
      reasonMap[offer.status] ?? `案内 ${offer.id} は無効（${offer.status}）のため承諾できません。`,
      'OFFER_NOT_PENDING',
      sourceRef,
    );
  }

  if (now >= originalState.schedule.registrationCloseAt || originalState.registrationClosed) {
    return failResult(
      originalState,
      `募集締切（${formatMinuteTime(originalState.schedule.registrationCloseAt)}）に達しているため未回答の案内を承諾できません。`,
      'AFTER_CLOSE',
      sourceRef,
    );
  }

  // Exact deadline check: strictly less than expiresAt!
  if (now >= offer.expiresAt) {
    return failResult(
      originalState,
      `案内 ${offer.id} は回答期限（${formatMinuteTime(offer.expiresAt)}）に達しているため承諾できません（期限ちょうどの承諾は不可）。`,
      'OFFER_EXPIRED_AT_DEADLINE',
      sourceRef,
    );
  }

  const state = cloneState(originalState);
  const targetOffer = findOfferById(state, offerId)!;
  const reg = findRegistrationById(state, targetOffer.registrationId);
  if (!reg) {
    return failResult(
      originalState,
      '対応する申込レコードが見つかりません。',
      'REG_NOT_FOUND',
      sourceRef,
    );
  }

  targetOffer.status = 'accepted';
  targetOffer.respondedAt = now;
  reg.status = 'confirmed';
  reg.updatedAt = now;
  markOfferNotificationsResponded(state, targetOffer.id, now);

  const trackLabel = getTrackLabel(state, targetOffer.trackId);
  const pLabel = getParticipantLabel(state, participantId);
  const effects: string[] = [
    `${trackLabel}: ${pLabel}が案内（${targetOffer.id}）を承諾 → 確定（${reg.code}）`,
  ];

  // If this is a hands-on offer, release the other simultaneous hands-on waitlist/offer
  if (targetOffer.trackId === 'handson_x' || targetOffer.trackId === 'handson_y') {
    releaseOtherHandsonOnConfirm(state, participantId, targetOffer.trackId, now, effects);
  }

  pushNotification(state, {
    participantId,
    type: 'confirmed',
    title: `【確定】${trackLabel}の案内を承諾しました`,
    body: `${trackLabel}の参加が確定しました（申込番号: ${reg.code}）。`,
    trackId: targetOffer.trackId,
  });

  pushAudit(state, {
    actorId,
    actionType: 'ACCEPT_OFFER',
    summary: `${pLabel}が${trackLabel}の案内（${targetOffer.id}）を承諾`,
    effects,
    sourceRef,
  });

  return commitSuccess(
    state,
    `${trackLabel}の案内（${targetOffer.id}）を承諾し、参加が確定しました。`,
    sourceRef,
  );
}

/**
 * Declines a pending waitlist promotion offer or staff invitation, releasing the held seat
 * and promoting the next waitlisted participant (for waitlist promotions).
 */
export function declineOffer(
  originalState: EventState,
  offerId: string,
  participantId: string,
  actorId: string,
): ActionResult {
  const sourceRef = 'src/app/domain/registration.ts#declineOffer';
  const now = originalState.currentTime;
  const offer = findOfferById(originalState, offerId);

  if (!offer || offer.participantId !== participantId) {
    return failResult(
      originalState,
      `指定された案内（${offerId}）が見つかりません。`,
      'OFFER_NOT_FOUND',
      sourceRef,
    );
  }
  if (offer.status !== 'pending') {
    return failResult(
      originalState,
      `案内 ${offer.id} はすでに処理済み（${offer.status}）のため辞退できません。`,
      'OFFER_NOT_PENDING',
      sourceRef,
    );
  }

  const state = cloneState(originalState);
  const targetOffer = findOfferById(state, offerId)!;
  const reg = findRegistrationById(state, targetOffer.registrationId);

  targetOffer.status = 'declined';
  targetOffer.respondedAt = now;
  if (reg) {
    reg.status = 'declined';
    reg.updatedAt = now;
  }
  markOfferNotificationsResponded(state, targetOffer.id, now);

  const trackLabel = getTrackLabel(state, targetOffer.trackId);
  const pLabel = getParticipantLabel(state, participantId);
  const effects: string[] = [
    `${trackLabel}: ${pLabel}が案内（${targetOffer.id}）を辞退 → 取り置き解放`,
  ];

  if (targetOffer.kind === 'waitlist_promotion') {
    promoteWaitlist(state, targetOffer.trackId, now, effects);
  }

  pushAudit(state, {
    actorId,
    actionType: 'DECLINE_OFFER',
    summary: `${pLabel}が${trackLabel}の案内（${targetOffer.id}）を辞退`,
    effects,
    sourceRef,
  });

  return commitSuccess(
    state,
    `${trackLabel}の案内（${targetOffer.id}）を辞退しました。`,
    sourceRef,
  );
}

/**
 * Switches a confirmed participant between onsite and online during open registration.
 * Atomic: if target cannot be secured without overtaking waitlisted users (or lottery unpublished),
 * fails without modifying the source registration.
 * Leaving onsite releases all hands-on registrations/offers and cascades promotions.
 */
export function switchParticipationTrack(
  originalState: EventState,
  participantId: string,
  targetTrackId: 'onsite_general' | 'online',
  actorId: string,
): ActionResult {
  const sourceRef = 'src/app/domain/registration.ts#switchParticipationTrack';
  const now = originalState.currentTime;

  if (now < originalState.schedule.registrationOpenAt || now >= originalState.schedule.registrationCloseAt || originalState.registrationClosed) {
    return failResult(
      originalState,
      '募集期間外のため参加方法を変更できません。元の申込を維持しました。',
      'OUTSIDE_REGISTRATION',
      sourceRef,
    );
  }

  const currentReg = getActiveMainRegistration(originalState, participantId);
  if (!currentReg || currentReg.status !== 'confirmed') {
    return failResult(
      originalState,
      '確定済みの本体申込がないため参加方法を変更できません。',
      'NOT_CONFIRMED',
      sourceRef,
    );
  }

  if (currentReg.trackId === targetTrackId) {
    return failResult(
      originalState,
      '現在と同じ参加枠です。',
      'SAME_TRACK',
      sourceRef,
    );
  }

  if (targetTrackId === 'onsite_general') {
    if (originalState.eventFormat === 'online_only') {
      return failResult(
        originalState,
        'オンラインのみ開催のため現地枠へ変更できません。元のオンライン申込を維持しました。',
        'ONLINE_ONLY_EVENT',
        sourceRef,
      );
    }
    if (
      originalState.tracks.onsite_general.mode === 'lottery' &&
      originalState.lottery.status !== 'published'
    ) {
      return failResult(
        originalState,
        '抽選枠への切り替えは結果公開後に限ります。元の申込を維持しました。',
        'LOTTERY_NOT_PUBLISHED',
        sourceRef,
      );
    }
  }

  const targetMetrics = getTrackMetrics(originalState, targetTrackId);
  if (targetMetrics.waitlistCount > 0) {
    return failResult(
      originalState,
      `${getTrackLabel(originalState, targetTrackId)}にキャンセル待ち（${targetMetrics.waitlistCount}名）がいるため、待ち列を追い越して変更できません。元の申込を維持しました。`,
      'TARGET_HAS_WAITLIST',
      sourceRef,
    );
  }
  if (targetMetrics.availableSeats <= 0) {
    return failResult(
      originalState,
      `${getTrackLabel(originalState, targetTrackId)}に空席がないため変更できません。元の申込を維持しました。`,
      'TARGET_FULL',
      sourceRef,
    );
  }

  // Atomic switch succeeds!
  const state = cloneState(originalState);
  const oldReg = findRegistrationById(state, currentReg.id)!;
  const oldTrackId = oldReg.trackId as MainTrackId;

  oldReg.status = 'cancelled';
  oldReg.updatedAt = now;

  const seq = nextSeq(state);
  const newCode = generateRegistrationCode(state, targetTrackId, participantId);
  const newReg: Registration = {
    id: `REG-${String(seq).padStart(4, '0')}`,
    code: newCode,
    participantId,
    trackId: targetTrackId,
    status: 'confirmed',
    source: 'switch',
    createdAt: now,
    updatedAt: now,
    seq,
    checkinStatus: 'not_checked_in',
  };
  state.registrations.push(newReg);

  const pLabel = getParticipantLabel(state, participantId);
  const oldLabel = getTrackLabel(state, oldTrackId);
  const newLabel = getTrackLabel(state, targetTrackId);
  const effects: string[] = [
    `${pLabel}: ${oldLabel}（${oldReg.code}）→ ${newLabel}（${newCode}）へ切替確定`,
  ];

  // Leaving onsite releases hands-on X/Y & triggers promotions
  if (isOnsiteMainTrack(oldTrackId)) {
    releaseParticipantHandsonOnOnsiteLeave(state, participantId, now, effects);
  }

  // Freed seat on source track promotes next waitlisted person
  if (oldTrackId === 'onsite_general' || oldTrackId === 'online') {
    promoteWaitlist(state, oldTrackId, now, effects);
  }

  pushNotification(state, {
    participantId,
    type: 'confirmed',
    title: `【参加方法変更】${newLabel}へ変更しました`,
    body: `${oldLabel}から${newLabel}へ変更が確定しました（新申込番号: ${newCode}）。`,
    trackId: targetTrackId,
  });

  pushAudit(state, {
    actorId,
    actionType: 'SWITCH_TRACK',
    summary: `${pLabel}が参加方法を ${oldLabel} → ${newLabel} に変更`,
    effects,
    sourceRef,
  });

  return commitSuccess(
    state,
    `参加方法を${oldLabel}から${newLabel}へ変更しました（新申込番号: ${newCode}）。`,
    sourceRef,
  );
}

/**
 * Staff changes capacity of any track.
 * Reduction below occupied preserves existing confirmed + active offers and shows overage.
 * Increase triggers waitlist promotion for open FCFS / published-lottery tracks.
 */
export function updateTrackCapacity(
  originalState: EventState,
  trackId: TrackId,
  newCapacity: number,
  actorId: string,
): ActionResult {
  const sourceRef = 'src/app/domain/registration.ts#updateTrackCapacity';
  if (!Number.isInteger(newCapacity) || newCapacity < 0) {
    return failResult(
      originalState,
      '定員は0以上の整数を指定してください。',
      'INVALID_CAPACITY',
      sourceRef,
    );
  }

  const state = cloneState(originalState);
  const track = state.tracks[trackId];
  const prevCapacity = track.capacity;
  if (prevCapacity === newCapacity) {
    return failResult(originalState, '定員は変更されていません。', 'NO_CHANGE', sourceRef);
  }

  track.capacity = newCapacity;
  const metrics = getTrackMetrics(state, trackId);
  const trackLabel = getTrackLabel(state, trackId);
  const effects: string[] = [
    `${trackLabel}: 定員を ${prevCapacity} → ${newCapacity} に変更`,
  ];

  if (metrics.overageCount > 0) {
    effects.push(
      `${trackLabel}: 既存確定・有効取り置きを維持（定員超過 +${metrics.overageCount}名 / 空席ができるまで新規確定・追加繰り上げを停止）`,
    );
  } else if (newCapacity > prevCapacity) {
    promoteWaitlist(state, trackId, state.currentTime, effects);
  }

  pushAudit(state, {
    actorId,
    actionType: 'UPDATE_CAPACITY',
    summary: `${trackLabel}の定員を ${prevCapacity} → ${newCapacity} に変更`,
    effects,
    sourceRef,
  });

  return commitSuccess(
    state,
    `${trackLabel}の定員を ${prevCapacity} → ${newCapacity} に変更しました。`,
    sourceRef,
  );
}

/**
 * Marks a notification as read (independent of respondedAt!).
 */
export function markNotificationRead(
  originalState: EventState,
  notificationId: string,
): ActionResult {
  const sourceRef = 'src/app/domain/registration.ts#markNotificationRead';
  const target = originalState.notifications.find((n) => n.id === notificationId);
  if (!target) {
    return failResult(originalState, '通知が見つかりません。', 'NOT_FOUND', sourceRef);
  }
  if (target.readAt !== null) {
    return { ok: true, state: originalState, message: '既読済みです。', sourceRef };
  }
  const state = cloneState(originalState);
  const n = state.notifications.find((x) => x.id === notificationId)!;
  n.readAt = state.currentTime;
  return commitSuccess(state, '通知を既読にしました。', sourceRef);
}

export { hasActiveMainRegistration };
