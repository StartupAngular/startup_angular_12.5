import { isOnsiteMainTrack } from './capacity';
import {
  cloneState,
  commitSuccess,
  failResult,
  findOfferById,
  getParticipantLabel,
  nextSeq,
  pushAudit,
  pushNotification,
} from './helpers';
import {
  ACTIVE_HANDSON_STATUSES,
  ACTIVE_MAIN_STATUSES,
  ActionResult,
  EventState,
  OnlineOnlyImpactPreview,
  PublishedVenueAnnouncement,
} from './models';
import { statusJa } from './promotion';
import { formatMinuteTime } from './time';

export interface VenueAnnouncementPreview {
  venueName: string;
  venueAddress: string;
  message: string;
  targetParticipantIds: string[];
  contentHash: string;
  alreadyPublished: boolean;
}

export function getVenueNotificationTargets(state: EventState): string[] {
  const ids = new Set<string>();
  for (const reg of state.registrations) {
    if (isOnsiteMainTrack(reg.trackId) && ACTIVE_MAIN_STATUSES.has(reg.status)) {
      ids.add(reg.participantId);
    }
  }
  return Array.from(ids).sort();
}

export function computeVenueContentHash(
  venueName: string,
  venueAddress: string,
  message: string,
): string {
  return `${venueName.trim()}||${venueAddress.trim()}||${message.trim()}`;
}

export function updateVenueDraft(
  originalState: EventState,
  venueName: string,
  venueAddress: string,
  message: string,
): ActionResult {
  const sourceRef = 'src/app/domain/event-change.ts#updateVenueDraft';
  const state = cloneState(originalState);
  state.venueDraft = {
    venueName,
    venueAddress,
    message,
    revision: state.venueDraft.revision + 1,
  };
  return commitSuccess(state, '会場変更のお知らせ下書きを保存しました。', sourceRef);
}

export function previewVenueAnnouncement(state: EventState): VenueAnnouncementPreview {
  const { venueName, venueAddress, message } = state.venueDraft;
  const targetParticipantIds = getVenueNotificationTargets(state);
  const contentHash = computeVenueContentHash(venueName, venueAddress, message);
  const alreadyPublished = state.publishedAnnouncements.some(
    (a) => a.contentHash === contentHash,
  );
  return {
    venueName: venueName.trim(),
    venueAddress: venueAddress.trim(),
    message: message.trim(),
    targetParticipantIds,
    contentHash,
    alreadyPublished,
  };
}

/**
 * Publishes the venue change announcement to participant screens and sends notifications.
 * Idempotent by contentHash: repeated publish of identical content never duplicates notifications.
 */
export function publishVenueAnnouncement(
  originalState: EventState,
  expectedContentHash: string,
  actorId: string,
): ActionResult<{ alreadyPublished: boolean; announcement: PublishedVenueAnnouncement }> {
  const sourceRef = 'src/app/domain/event-change.ts#publishVenueAnnouncement';
  const preview = previewVenueAnnouncement(originalState);

  if (!preview.venueName || !preview.message) {
    return failResult(
      originalState,
      '変更後の会場名とお知らせ本文を入力してください。',
      'EMPTY_DRAFT',
      sourceRef,
    );
  }

  if (preview.contentHash !== expectedContentHash) {
    return failResult(
      originalState,
      'プレビュー後に下書き内容が変更されました。最新の下書きをプレビューしてから公開してください。',
      'STALE_ANNOUNCEMENT_PREVIEW',
      sourceRef,
    );
  }

  const existing = originalState.publishedAnnouncements.find(
    (a) => a.contentHash === preview.contentHash,
  );
  if (existing) {
    return {
      ok: true,
      state: originalState,
      message: 'この会場変更のお知らせはすでに公開済みです（通知は重複送信されません）。',
      sourceRef,
      data: { alreadyPublished: true, announcement: existing },
    };
  }

  const state = cloneState(originalState);
  const now = state.currentTime;
  state.venueName = preview.venueName;
  state.venueAddress = preview.venueAddress;

  const seq = nextSeq(state);
  const announcement: PublishedVenueAnnouncement = {
    id: `ANN-${String(seq).padStart(3, '0')}`,
    venueName: preview.venueName,
    venueAddress: preview.venueAddress,
    message: preview.message,
    publishedAt: now,
    publishedBy: actorId,
    contentHash: preview.contentHash,
    notifiedParticipantIds: preview.targetParticipantIds,
  };
  state.publishedAnnouncements.unshift(announcement);

  for (const participantId of preview.targetParticipantIds) {
    pushNotification(state, {
      participantId,
      type: 'venue_change',
      title: `【会場変更のお知らせ】${preview.venueName}`,
      body: `${preview.message}（新会場: ${preview.venueName}${preview.venueAddress ? ` / ${preview.venueAddress}` : ''}）`,
    });
  }

  pushAudit(state, {
    actorId,
    actionType: 'PUBLISH_VENUE_CHANGE',
    summary: `会場変更のお知らせを公開（新会場: ${preview.venueName} / 通知 ${preview.targetParticipantIds.length}名）`,
    effects: [
      `会場情報を更新: ${preview.venueName}`,
      `通知対象: ${preview.targetParticipantIds.map((id) => getParticipantLabel(state, id)).join('、') || 'なし'}`,
    ],
    sourceRef,
  });

  return commitSuccess(
    state,
    `会場変更のお知らせを公開し、対象者 ${preview.targetParticipantIds.length}名 へ通知しました。`,
    sourceRef,
    { alreadyPublished: false, announcement },
  );
}

/**
 * Builds an exact participant-ID-level impact preview for switching onsite -> online-only.
 * Even if counts are identical, any member swap changes the signature.
 */
export function buildOnlineOnlyImpactPreview(state: EventState): OnlineOnlyImpactPreview {
  const onsiteConfirmed = new Set<string>();
  const onsiteWaitlisted = new Set<string>();
  const onsiteOffered = new Set<string>();
  const onsiteLotteryApplied = new Set<string>();
  const staffInvited = new Set<string>();
  const handsonAffected = new Set<string>();
  const notifyTargets = new Set<string>();

  for (const reg of state.registrations) {
    if (isOnsiteMainTrack(reg.trackId) && ACTIVE_MAIN_STATUSES.has(reg.status)) {
      notifyTargets.add(reg.participantId);
      if (reg.status === 'confirmed') onsiteConfirmed.add(reg.participantId);
      else if (reg.status === 'waitlisted') onsiteWaitlisted.add(reg.participantId);
      else if (reg.status === 'offered') onsiteOffered.add(reg.participantId);
      else if (reg.status === 'lottery_applied') onsiteLotteryApplied.add(reg.participantId);
      else if (reg.status === 'invited') staffInvited.add(reg.participantId);
    } else if (
      (reg.trackId === 'handson_x' || reg.trackId === 'handson_y') &&
      ACTIVE_HANDSON_STATUSES.has(reg.status)
    ) {
      handsonAffected.add(reg.participantId);
      notifyTargets.add(reg.participantId);
    }
  }

  const onsiteConfirmedIds = Array.from(onsiteConfirmed).sort();
  const onsiteWaitlistedIds = Array.from(onsiteWaitlisted).sort();
  const onsiteOfferedIds = Array.from(onsiteOffered).sort();
  const onsiteLotteryAppliedIds = Array.from(onsiteLotteryApplied).sort();
  const staffInvitedIds = Array.from(staffInvited).sort();
  const handsonAffectedIds = Array.from(handsonAffected).sort();
  const notifyTargetIds = Array.from(notifyTargets).sort();

  const signature = [
    `confirmed:${onsiteConfirmedIds.join(',')}`,
    `waitlisted:${onsiteWaitlistedIds.join(',')}`,
    `offered:${onsiteOfferedIds.join(',')}`,
    `lottery:${onsiteLotteryAppliedIds.join(',')}`,
    `invited:${staffInvitedIds.join(',')}`,
    `handson:${handsonAffectedIds.join(',')}`,
    `notify:${notifyTargetIds.join(',')}`,
  ].join('|');

  return {
    generatedAt: state.currentTime,
    generatedAtVersion: state.version,
    onsiteConfirmedIds,
    onsiteWaitlistedIds,
    onsiteOfferedIds,
    onsiteLotteryAppliedIds,
    staffInvitedIds,
    handsonAffectedIds,
    notifyTargetIds,
    signature,
  };
}

export interface OnlineOnlyPreviewDiff {
  changedCategories: string[];
}

export function diffOnlineOnlyPreviews(
  state: EventState,
  prev: OnlineOnlyImpactPreview,
  curr: OnlineOnlyImpactPreview,
): OnlineOnlyPreviewDiff {
  const changedCategories: string[] = [];
  const check = (label: string, a: string[], b: string[]) => {
    if (a.join(',') !== b.join(',')) {
      const removed = a.filter((id) => !b.includes(id));
      const added = b.filter((id) => !a.includes(id));
      const parts: string[] = [];
      if (removed.length) {
        parts.push(`対象外へ: ${removed.map((id) => getParticipantLabel(state, id)).join('・')}`);
      }
      if (added.length) {
        parts.push(`新規追加: ${added.map((id) => getParticipantLabel(state, id)).join('・')}`);
      }
      changedCategories.push(`${label}（${a.length}名 → ${b.length}名 / ${parts.join('、')}）`);
    }
  };

  check('現地確定', prev.onsiteConfirmedIds, curr.onsiteConfirmedIds);
  check('現地キャンセル待ち', prev.onsiteWaitlistedIds, curr.onsiteWaitlistedIds);
  check('現地回答待ち', prev.onsiteOfferedIds, curr.onsiteOfferedIds);
  check('抽選応募中', prev.onsiteLotteryAppliedIds, curr.onsiteLotteryAppliedIds);
  check('登壇者・スタッフ招待中', prev.staffInvitedIds, curr.staffInvitedIds);
  check('ハンズオン影響', prev.handsonAffectedIds, curr.handsonAffectedIds);
  check('通知対象', prev.notifyTargetIds, curr.notifyTargetIds);

  return { changedCategories };
}

/**
 * Confirms switching event to Online-Only using a previously generated impact preview.
 * - Allowed only before checkinOpenAt.
 * - Rejects if target ID sets changed since preview (even if counts are identical!).
 * - Ends onsite registrations, invitations, offers, and hands-on X/Y.
 * - Preserves existing online confirmed and online waitlist order untouched.
 * - Notifies affected onsite participants without auto-consuming online capacity.
 */
export function confirmSwitchToOnlineOnly(
  originalState: EventState,
  preview: OnlineOnlyImpactPreview | null,
  reason: string,
  actorId: string,
): ActionResult<{ latestPreview?: OnlineOnlyImpactPreview; diff?: OnlineOnlyPreviewDiff }> {
  const sourceRef = 'src/app/domain/event-change.ts#confirmSwitchToOnlineOnly';
  const now = originalState.currentTime;

  if (originalState.eventFormat === 'online_only') {
    return failResult(
      originalState,
      'すでにオンラインのみ開催へ切り替え済みです。',
      'ALREADY_ONLINE_ONLY',
      sourceRef,
    );
  }
  if (now >= originalState.schedule.checkinOpenAt) {
    return failResult(
      originalState,
      `受付開始時刻（${formatMinuteTime(originalState.schedule.checkinOpenAt)}）以降のため、オンラインのみ開催へ切り替えできません。`,
      'AFTER_CHECKIN_OPEN',
      sourceRef,
    );
  }
  if (!preview) {
    return failResult(
      originalState,
      '先に影響範囲のプレビューを実行してください。',
      'PREVIEW_REQUIRED',
      sourceRef,
    );
  }
  const trimmedReason = reason.trim();
  if (!trimmedReason) {
    return failResult(
      originalState,
      'オンラインのみ開催へ切り替える理由を入力してください。',
      'REASON_REQUIRED',
      sourceRef,
    );
  }

  const latestPreview = buildOnlineOnlyImpactPreview(originalState);
  if (latestPreview.signature !== preview.signature) {
    const diff = diffOnlineOnlyPreviews(originalState, preview, latestPreview);
    return failResult(
      originalState,
      `プレビュー後に影響対象者が入れ替わったため確定を中断しました（再確認が必要です）: ${diff.changedCategories.join(' / ')}`,
      'STALE_EVENT_CHANGE_PREVIEW',
      sourceRef,
      { latestPreview, diff },
    );
  }

  const state = cloneState(originalState);
  state.eventFormat = 'online_only';
  state.onlineOnlyReason = trimmedReason;
  state.tracks.handson_x.cancelled = true;
  state.tracks.handson_x.cancelledReason = `現地開催取りやめ（${trimmedReason}）`;
  state.tracks.handson_y.cancelled = true;
  state.tracks.handson_y.cancelledReason = `現地開催取りやめ（${trimmedReason}）`;

  const effects: string[] = [
    `開催形式を「オンラインのみ」へ変更（理由: ${trimmedReason}）`,
    '既存のオンライン枠の確定者および待ち順はそのまま維持',
  ];

  // Terminate active onsite main & hands-on registrations and offers
  for (const reg of state.registrations) {
    const isAffectedOnsite =
      isOnsiteMainTrack(reg.trackId) && ACTIVE_MAIN_STATUSES.has(reg.status);
    const isAffectedHandson =
      (reg.trackId === 'handson_x' || reg.trackId === 'handson_y') &&
      ACTIVE_HANDSON_STATUSES.has(reg.status);

    if (isAffectedOnsite || isAffectedHandson) {
      const prev = reg.status;
      reg.status = 'event_changed_ended';
      reg.updatedAt = now;

      if ((prev === 'offered' || prev === 'invited') && reg.offerId) {
        const offer = findOfferById(state, reg.offerId);
        if (offer && offer.status === 'pending') {
          offer.status = 'cancelled_by_event_change';
          offer.respondedAt = now;
        }
      }

      effects.push(
        `${state.tracks[reg.trackId].label}: ${getParticipantLabel(state, reg.participantId)}（${statusJa(prev)}）を終了`,
      );
    }
  }

  const canStillApplyOnline =
    now < state.schedule.registrationCloseAt && !state.registrationClosed;

  for (const participantId of latestPreview.notifyTargetIds) {
    pushNotification(state, {
      participantId,
      type: 'cancellation',
      title: '【開催変更】現地開催取りやめ（オンラインのみ開催）のお知らせ',
      body: `理由「${trimmedReason}」により現地開催を取りやめ、オンラインのみでの開催に変更します。現地申込・ハンズオン・招待は終了しました。${
        canStillApplyOnline
          ? `募集締切（${formatMinuteTime(state.schedule.registrationCloseAt)}）前であれば、ご自身でオンライン枠へ申し込むことができます（自動振替は行いません）。`
          : '募集締切後のため新規オンライン申込はできません。'
      }`,
    });
  }

  effects.push(
    `現地対象者 ${latestPreview.notifyTargetIds.length}名 へ通知（オンライン枠の自動消費なし）`,
  );

  pushAudit(state, {
    actorId,
    actionType: 'SWITCH_TO_ONLINE_ONLY',
    summary: `現地開催を取りやめオンラインのみ開催へ変更（対象 ${latestPreview.notifyTargetIds.length}名）`,
    reason: trimmedReason,
    effects,
    sourceRef,
  });

  return commitSuccess(
    state,
    `オンラインのみ開催へ切り替え、対象者 ${latestPreview.notifyTargetIds.length}名 に通知しました。`,
    sourceRef,
    { latestPreview },
  );
}
