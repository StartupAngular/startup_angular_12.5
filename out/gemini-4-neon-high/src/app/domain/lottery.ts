import { getTrackMetrics } from './capacity';
import {
  cloneState,
  commitSuccess,
  failResult,
  findRegistrationById,
  getParticipantLabel,
  pushAudit,
  pushNotification,
} from './helpers';
import {
  ActionResult,
  EventState,
  LotteryPreview,
  LotteryPreviewEntry,
  Registration,
} from './models';
import { formatMinuteTime } from './time';

function hashString(str: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function getLotteryApplicantRegistrations(state: EventState): Registration[] {
  return state.registrations
    .filter((r) => r.trackId === 'onsite_general' && r.status === 'lottery_applied')
    .sort((a, b) => a.participantId.localeCompare(b.participantId));
}

export function computeLotterySignature(
  applicantIdsSorted: string[],
  capacity: number,
  seed: string,
): string {
  return `seed=${seed.trim()}|cap=${capacity}|applicants=${applicantIdsSorted.join(',')}`;
}

export function computeCurrentLotterySignature(state: EventState, seed: string): string {
  const applicantIds = getLotteryApplicantRegistrations(state).map((r) => r.participantId);
  return computeLotterySignature(applicantIds, state.tracks.onsite_general.capacity, seed);
}

/**
 * Pure deterministic lottery calculation: same (applicants, capacity, seed) always produces
 * the exact same winners and waitlist ranking.
 */
export function buildLotteryPreview(state: EventState, seed: string): LotteryPreview {
  const normalizedSeed = seed.trim() || 'default-seed';
  const applicants = getLotteryApplicantRegistrations(state);
  const applicantIds = applicants.map((r) => r.participantId);
  const capacity = state.tracks.onsite_general.capacity;
  const signature = computeLotterySignature(applicantIds, capacity, normalizedSeed);

  // Deterministic Fisher-Yates shuffle over participantId-sorted applicants
  const shuffled = [...applicants];
  const prng = mulberry32(hashString(`${normalizedSeed}::${applicantIds.join(',')}`));
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(prng() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }

  const metrics = getTrackMetrics(state, 'onsite_general');
  const winnerSlots = Math.max(0, metrics.availableSeats);

  const entries: LotteryPreviewEntry[] = shuffled.map((reg, index) => ({
    participantId: reg.participantId,
    registrationId: reg.id,
    rank: index + 1,
    outcome: index < winnerSlots ? 'winner' : 'waitlist',
  }));

  return {
    seed: normalizedSeed,
    capacity,
    applicantIds,
    signature,
    entries,
    generatedAt: state.currentTime,
  };
}

export interface LotteryStaleCheck {
  valid: boolean;
  reasons: string[];
}

export function checkLotteryPreviewValidity(
  state: EventState,
  preview: LotteryPreview | null,
  currentSeedInput?: string,
): LotteryStaleCheck {
  if (!preview) {
    return { valid: false, reasons: ['抽選プレビューが未生成です。'] };
  }
  const reasons: string[] = [];
  const currentApplicants = getLotteryApplicantRegistrations(state).map((r) => r.participantId);
  const currentCapacity = state.tracks.onsite_general.capacity;

  if (preview.applicantIds.join(',') !== currentApplicants.join(',')) {
    reasons.push(
      `応募者が変更されました（プレビュー時: ${preview.applicantIds.length}名 → 最新: ${currentApplicants.length}名）`,
    );
  }
  if (preview.capacity !== currentCapacity) {
    reasons.push(
      `現地一般枠の定員が変更されました（プレビュー時: ${preview.capacity}名 → 最新: ${currentCapacity}名）`,
    );
  }
  const effectiveSeed = (currentSeedInput ?? state.lottery.seed).trim() || 'default-seed';
  if (preview.seed !== effectiveSeed) {
    reasons.push(
      `シードが変更されました（プレビュー時: "${preview.seed}" → 現在: "${effectiveSeed}"）`,
    );
  }

  return {
    valid: reasons.length === 0,
    reasons,
  };
}

/**
 * Generates and stores a deterministic lottery preview in state.
 */
export function previewLottery(
  originalState: EventState,
  seed: string,
  actorId: string,
): ActionResult<LotteryPreview> {
  const sourceRef = 'src/app/domain/lottery.ts#previewLottery';
  if (originalState.tracks.onsite_general.mode !== 'lottery') {
    return failResult(
      originalState,
      '現地一般枠が抽選方式ではありません。',
      'NOT_LOTTERY_MODE',
      sourceRef,
    );
  }
  if (originalState.lottery.status === 'published') {
    return failResult(
      originalState,
      '抽選結果はすでに公開済みです。',
      'LOTTERY_ALREADY_PUBLISHED',
      sourceRef,
    );
  }

  const state = cloneState(originalState);
  const normalizedSeed = seed.trim() || 'default-seed';
  state.lottery.seed = normalizedSeed;
  const preview = buildLotteryPreview(state, normalizedSeed);
  state.lottery.lastPreview = preview;

  const winnersCount = preview.entries.filter((e) => e.outcome === 'winner').length;
  const waitlistCount = preview.entries.length - winnersCount;

  pushAudit(state, {
    actorId,
    actionType: 'LOTTERY_PREVIEW',
    summary: `抽選結果をプレビュー（シード: "${normalizedSeed}" / 当選 ${winnersCount}名・待ち ${waitlistCount}名）`,
    effects: [
      `署名: ${preview.signature}`,
      `当選候補: ${preview.entries
        .filter((e) => e.outcome === 'winner')
        .map((e) => getParticipantLabel(state, e.participantId))
        .join('、') || 'なし'}`,
      `待ち順位: ${preview.entries
        .filter((e) => e.outcome === 'waitlist')
        .map((e, i) => `${i + 1}位 ${getParticipantLabel(state, e.participantId)}`)
        .join('、') || 'なし'}`,
    ],
    sourceRef,
  });

  return commitSuccess(
    state,
    `抽選プレビューを作成しました（当選 ${winnersCount}名 / 待ち ${waitlistCount}名）。`,
    sourceRef,
    preview,
  );
}

/**
 * Publishes lottery results from a verified, non-stale preview.
 * - Rejects stale preview if applicants, capacity, or seed changed since preview.
 * - Idempotent: repeated publish never duplicates results or notifications.
 * - Sets winners to confirmed and losers to waitlisted in exact lottery rank order.
 */
export function publishLottery(
  originalState: EventState,
  previewToPublish: LotteryPreview | null,
  actorId: string,
): ActionResult<{ alreadyPublished: boolean }> {
  const sourceRef = 'src/app/domain/lottery.ts#publishLottery';

  if (originalState.tracks.onsite_general.mode !== 'lottery') {
    return failResult(
      originalState,
      '現地一般枠が抽選方式ではありません。',
      'NOT_LOTTERY_MODE',
      sourceRef,
    );
  }

  // Idempotent guard: never duplicate results or notifications
  if (originalState.lottery.status === 'published') {
    return {
      ok: true,
      state: originalState,
      message: '抽選結果はすでに公開済みです（結果と通知は二重発行されません）。',
      sourceRef,
      data: { alreadyPublished: true },
    };
  }

  if (
    originalState.currentTime >= originalState.schedule.registrationCloseAt ||
    originalState.registrationClosed
  ) {
    return failResult(
      originalState,
      `募集締切（${formatMinuteTime(originalState.schedule.registrationCloseAt)}）後は抽選を公開できません。`,
      'AFTER_CLOSE',
      sourceRef,
    );
  }

  const check = checkLotteryPreviewValidity(originalState, previewToPublish);
  if (!check.valid || !previewToPublish) {
    return failResult(
      originalState,
      `古い抽選プレビューのため公開できません: ${check.reasons.join(' / ')}。最新の状態で再プレビューしてください。`,
      'STALE_LOTTERY_PREVIEW',
      sourceRef,
    );
  }

  const state = cloneState(originalState);
  const now = state.currentTime;
  const effects: string[] = [
    `抽選公開（シード: "${previewToPublish.seed}" / 応募 ${previewToPublish.entries.length}名）`,
  ];

  let waitlistPosition = 1;
  for (const entry of previewToPublish.entries) {
    const reg = findRegistrationById(state, entry.registrationId);
    if (!reg || reg.status !== 'lottery_applied') continue;

    reg.lotteryRank = entry.rank;
    reg.updatedAt = now;
    const pLabel = getParticipantLabel(state, entry.participantId);

    if (entry.outcome === 'winner') {
      reg.status = 'confirmed';
      reg.waitlistOrder = undefined;
      pushNotification(state, {
        participantId: entry.participantId,
        type: 'lottery_result',
        title: '【抽選結果：当選】現地一般枠が確定しました',
        body: `抽選の結果、当選（順位 ${entry.rank}位）となり現地一般枠が確定しました（申込番号: ${reg.code}）。`,
        trackId: 'onsite_general',
      });
      effects.push(`現地一般枠: ${pLabel} → 当選確定（順位 ${entry.rank}位）`);
    } else {
      reg.status = 'waitlisted';
      reg.waitlistOrder = waitlistPosition;
      pushNotification(state, {
        participantId: entry.participantId,
        type: 'lottery_result',
        title: `【抽選結果：キャンセル待ち ${waitlistPosition}位】現地一般枠`,
        body: `抽選の結果、キャンセル待ち ${waitlistPosition}位（抽選順位 ${entry.rank}位）となりました。空席が出た際はこの順位に従って案内します。`,
        trackId: 'onsite_general',
      });
      effects.push(
        `現地一般枠: ${pLabel} → キャンセル待ち ${waitlistPosition}位（抽選順位 ${entry.rank}位）`,
      );
      waitlistPosition++;
    }
  }

  state.lottery.status = 'published';
  state.lottery.publishedAt = now;
  state.lottery.publishedSignature = previewToPublish.signature;
  state.lottery.lastPreview = previewToPublish;

  pushAudit(state, {
    actorId,
    actionType: 'LOTTERY_PUBLISH',
    summary: `抽選結果を公開（シード: "${previewToPublish.seed}"）`,
    effects,
    sourceRef,
  });

  return commitSuccess(
    state,
    '抽選結果を公開し、当選者の確定と落選者の待ち順位登録・通知を完了しました。',
    sourceRef,
    { alreadyPublished: false },
  );
}
