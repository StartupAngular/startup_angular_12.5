import {
  getActiveMainRegistration,
  getEffectiveWalkinSeats,
  getTrackLabel,
  isOnsiteMainTrack,
} from './capacity';
import {
  cloneState,
  commitSuccess,
  failResult,
  findParticipant,
  findRegistrationById,
  generateRegistrationCode,
  getActorDisplayName,
  getParticipantLabel,
  nextSeq,
  pushAudit,
  pushNotification,
} from './helpers';
import {
  ActionResult,
  BulkCheckinResult,
  BulkCheckinRow,
  EventState,
  NoShowPreviewSnapshot,
  Registration,
} from './models';
import { statusJa } from './promotion';
import { formatMinuteTime } from './time';

export interface OnsiteRosterItem {
  registration: Registration;
  participantName: string;
  participantCode: string;
  trackLabel: string;
}

export interface SearchOnsiteResult {
  items: OnsiteRosterItem[];
  ambiguousNames: string[];
}

export function getOnsiteConfirmedRoster(state: EventState): OnsiteRosterItem[] {
  return state.registrations
    .filter((r) => isOnsiteMainTrack(r.trackId) && r.status === 'confirmed')
    .map((registration) => {
      const p = findParticipant(state, registration.participantId);
      return {
        registration,
        participantName: p?.displayName ?? registration.participantId,
        participantCode: p?.code ?? '?',
        trackLabel: getTrackLabel(state, registration.trackId),
      };
    })
    .sort((a, b) => a.registration.code.localeCompare(b.registration.code));
}

/**
 * Searches onsite confirmed participants by registration code or name.
 * Explicitly flags ambiguous same-name matches so staff must disambiguate by registration code.
 */
export function searchOnsiteConfirmed(state: EventState, query: string): SearchOnsiteResult {
  const roster = getOnsiteConfirmedRoster(state);
  const q = query.trim().toLowerCase();
  const items = !q
    ? roster
    : roster.filter(
        (item) =>
          item.registration.code.toLowerCase().includes(q) ||
          item.participantName.toLowerCase().includes(q) ||
          `参加者${item.participantCode}`.toLowerCase().includes(q),
      );

  const nameCounts = new Map<string, number>();
  for (const item of items) {
    nameCounts.set(item.participantName, (nameCounts.get(item.participantName) ?? 0) + 1);
  }
  const ambiguousNames = Array.from(nameCounts.entries())
    .filter(([, count]) => count > 1)
    .map(([name]) => name);

  return { items, ambiguousNames };
}

function describeIneligibleCheckinReason(state: EventState, reg: Registration): string {
  if (reg.trackId === 'online') {
    return `オンライン枠（${statusJa(reg.status)}）のため現地受付対象外です。`;
  }
  if (!isOnsiteMainTrack(reg.trackId)) {
    return `${getTrackLabel(state, reg.trackId)}の申込番号のため、本体受付の対象外です。`;
  }
  switch (reg.status) {
    case 'waitlisted':
      return 'キャンセル待ちのため受付できません。';
    case 'offered':
      return '繰り上げ回答待ち（未確定）のため受付できません。';
    case 'invited':
      return '招待回答待ち（未確定）のため受付できません。';
    case 'lottery_applied':
      return '抽選応募中（未確定）のため受付できません。';
    case 'cancelled':
      return 'キャンセル済みのため受付できません。';
    case 'declined':
      return '辞退済みのため受付できません。';
    case 'expired':
      return '期限切れのため受付できません。';
    case 'closed_at_deadline':
      return '募集締切で終了しているため受付できません。';
    case 'event_changed_ended':
      return '開催変更により終了しているため受付できません。';
    case 'noshow':
      return '欠席扱い済みのため通常受付できません。';
    default:
      return `${statusJa(reg.status)}のため受付対象外です。`;
  }
}

/**
 * Checks in a single participant by exact registration code (or registration id).
 * - Allowed only at/after checkinOpenAt and not online_only.
 * - Idempotent: double check-in does NOT increase checked-in count.
 * - Rejects online / waitlisted / offered / cancelled / noshow with explicit reason.
 */
export function checkinByCode(
  originalState: EventState,
  codeOrId: string,
  actorId: string,
): ActionResult<{ alreadyCheckedIn: boolean }> {
  const sourceRef = 'src/app/domain/checkin.ts#checkinByCode';
  const now = originalState.currentTime;

  if (originalState.eventFormat === 'online_only') {
    return failResult(
      originalState,
      'オンラインのみ開催のため現地受付はできません。',
      'ONLINE_ONLY_EVENT',
      sourceRef,
    );
  }
  if (now < originalState.schedule.checkinOpenAt) {
    return failResult(
      originalState,
      `受付開始時刻（${formatMinuteTime(originalState.schedule.checkinOpenAt)}）前のためチェックインできません。`,
      'BEFORE_CHECKIN_OPEN',
      sourceRef,
    );
  }

  const normalized = codeOrId.trim().toUpperCase();
  const target = originalState.registrations.find(
    (r) => r.code.toUpperCase() === normalized || r.id === codeOrId.trim(),
  );
  if (!target) {
    return failResult(
      originalState,
      `申込番号「${codeOrId.trim()}」が見つかりません。`,
      'CODE_NOT_FOUND',
      sourceRef,
    );
  }

  if (!isOnsiteMainTrack(target.trackId) || target.status !== 'confirmed') {
    return failResult(
      originalState,
      describeIneligibleCheckinReason(originalState, target),
      'INELIGIBLE_FOR_CHECKIN',
      sourceRef,
    );
  }

  // Idempotent double check-in guard
  if (target.checkinStatus === 'checked_in') {
    return {
      ok: true,
      state: originalState,
      message: `${getParticipantLabel(originalState, target.participantId)}（${target.code}）はすでに ${formatMinuteTime(target.checkedInAt ?? now)} に受付済みです（人数は増えません）。`,
      sourceRef,
      data: { alreadyCheckedIn: true },
    };
  }

  const state = cloneState(originalState);
  const reg = findRegistrationById(state, target.id)!;
  reg.checkinStatus = 'checked_in';
  reg.checkedInAt = now;
  reg.checkedInBy = actorId;
  reg.updatedAt = now;

  const pLabel = getParticipantLabel(state, reg.participantId);
  pushAudit(state, {
    actorId,
    actionType: 'CHECKIN',
    summary: `${pLabel}（${reg.code}）を受付完了`,
    effects: [
      `${getTrackLabel(state, reg.trackId)}: ${pLabel}（${reg.code}）をチェックイン（${formatMinuteTime(now)}）`,
    ],
    sourceRef,
  });

  return commitSuccess(
    state,
    `${pLabel}（${reg.code}）の受付を完了しました。`,
    sourceRef,
    { alreadyCheckedIn: false },
  );
}

/**
 * Staff undoes a participant's check-in with a required reason.
 */
export function undoCheckin(
  originalState: EventState,
  registrationId: string,
  reason: string,
  actorId: string,
): ActionResult {
  const sourceRef = 'src/app/domain/checkin.ts#undoCheckin';
  const trimmedReason = reason.trim();
  if (!trimmedReason) {
    return failResult(
      originalState,
      '受付を取り消す理由を入力してください。',
      'REASON_REQUIRED',
      sourceRef,
    );
  }

  const target = findRegistrationById(originalState, registrationId);
  if (!target || target.checkinStatus !== 'checked_in') {
    return failResult(
      originalState,
      '受付済みの申込が見つからないため取消できません。',
      'NOT_CHECKED_IN',
      sourceRef,
    );
  }

  const state = cloneState(originalState);
  const reg = findRegistrationById(state, registrationId)!;
  reg.checkinStatus = 'not_checked_in';
  reg.checkedInAt = undefined;
  reg.checkedInBy = undefined;
  reg.updatedAt = state.currentTime;

  const pLabel = getParticipantLabel(state, reg.participantId);
  pushAudit(state, {
    actorId,
    actionType: 'UNDO_CHECKIN',
    summary: `${pLabel}（${reg.code}）の受付を取り消し`,
    reason: trimmedReason,
    effects: [
      `${getTrackLabel(state, reg.trackId)}: ${pLabel}（${reg.code}）を受付済み → 未受付へ戻し（理由: ${trimmedReason}）`,
    ],
    sourceRef,
  });

  return commitSuccess(
    state,
    `${pLabel}（${reg.code}）の受付を取り消しました。`,
    sourceRef,
  );
}

/**
 * Previews multiline registration codes for bulk check-in.
 * Classifies each line into: eligible, already_checked_in, ineligible, unknown, duplicate_in_input.
 */
export function previewBulkCheckin(state: EventState, rawText: string): BulkCheckinRow[] {
  const lines = rawText.split(/\r?\n/);
  const seenCodes = new Set<string>();
  const rows: BulkCheckinRow[] = [];

  lines.forEach((line, idx) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    const normalized = trimmed.toUpperCase();
    const lineNumber = idx + 1;

    if (seenCodes.has(normalized)) {
      rows.push({
        lineNumber,
        rawInput: trimmed,
        normalizedCode: normalized,
        status: 'duplicate_in_input',
        reason: '入力内で同じ申込番号が重複しています',
      });
      return;
    }
    seenCodes.add(normalized);

    const reg = state.registrations.find((r) => r.code.toUpperCase() === normalized);
    if (!reg) {
      rows.push({
        lineNumber,
        rawInput: trimmed,
        normalizedCode: normalized,
        status: 'unknown',
        reason: '該当する申込番号が存在しません',
      });
      return;
    }

    const p = findParticipant(state, reg.participantId);
    const participantName = p ? `参加者${p.code} ${p.displayName}` : reg.participantId;

    if (!isOnsiteMainTrack(reg.trackId) || reg.status !== 'confirmed') {
      rows.push({
        lineNumber,
        rawInput: trimmed,
        normalizedCode: normalized,
        status: 'ineligible',
        participantId: reg.participantId,
        participantName,
        registrationId: reg.id,
        trackId: reg.trackId,
        reason: describeIneligibleCheckinReason(state, reg),
      });
      return;
    }

    if (reg.checkinStatus === 'checked_in') {
      rows.push({
        lineNumber,
        rawInput: trimmed,
        normalizedCode: normalized,
        status: 'already_checked_in',
        participantId: reg.participantId,
        participantName,
        registrationId: reg.id,
        trackId: reg.trackId,
        reason: `すでに受付済み（${formatMinuteTime(reg.checkedInAt ?? state.currentTime)}）`,
      });
      return;
    }

    rows.push({
      lineNumber,
      rawInput: trimmed,
      normalizedCode: normalized,
      status: 'eligible',
      participantId: reg.participantId,
      participantName,
      registrationId: reg.id,
      trackId: reg.trackId,
      reason: '受付可能（現地確定・未受付）',
    });
  });

  return rows;
}

/**
 * Executes bulk check-in by RE-EVALUATING every line against the latest state at execution time.
 * Only lines eligible at execution time are checked in. Returns per-line results.
 */
export function executeBulkCheckin(
  originalState: EventState,
  rawText: string,
  actorId: string,
): ActionResult<BulkCheckinResult> {
  const sourceRef = 'src/app/domain/checkin.ts#executeBulkCheckin';
  const now = originalState.currentTime;

  if (originalState.eventFormat === 'online_only') {
    return failResult(
      originalState,
      'オンラインのみ開催のため一括受付はできません。',
      'ONLINE_ONLY_EVENT',
      sourceRef,
    );
  }
  if (now < originalState.schedule.checkinOpenAt) {
    return failResult(
      originalState,
      `受付開始時刻（${formatMinuteTime(originalState.schedule.checkinOpenAt)}）前のため一括受付できません。`,
      'BEFORE_CHECKIN_OPEN',
      sourceRef,
    );
  }

  // Re-evaluate against latest state right before committing!
  const evaluatedRows = previewBulkCheckin(originalState, rawText);
  if (evaluatedRows.length === 0) {
    return failResult(
      originalState,
      '申込番号を1行以上入力してください。',
      'EMPTY_BULK_INPUT',
      sourceRef,
    );
  }

  const state = cloneState(originalState);
  const effects: string[] = [];
  let checkedInCount = 0;
  let skippedCount = 0;

  for (const row of evaluatedRows) {
    if (row.status === 'eligible' && row.registrationId) {
      const reg = findRegistrationById(state, row.registrationId);
      if (reg && reg.status === 'confirmed' && reg.checkinStatus === 'not_checked_in') {
        reg.checkinStatus = 'checked_in';
        reg.checkedInAt = now;
        reg.checkedInBy = actorId;
        reg.updatedAt = now;
        checkedInCount++;
        effects.push(
          `一括受付 成功: ${row.participantName}（${row.normalizedCode}）をチェックイン`,
        );
      } else {
        skippedCount++;
      }
    } else {
      skippedCount++;
    }
  }

  pushAudit(state, {
    actorId,
    actionType: 'BULK_CHECKIN',
    summary: `一括受付を実行（受付成功 ${checkedInCount}件 / スキップ ${skippedCount}件）`,
    effects:
      effects.length > 0
        ? effects
        : [`受付可能な対象はありませんでした（スキップ ${skippedCount}件）`],
    sourceRef,
  });

  const result: BulkCheckinResult = {
    rows: evaluatedRows,
    checkedInCount,
    skippedCount,
  };

  return commitSuccess(
    state,
    `一括受付を完了しました（受付成功: ${checkedInCount}件 / スキップ: ${skippedCount}件）。`,
    sourceRef,
    result,
  );
}

/**
 * Exports ALL onsite confirmed participants (code, name, track, check-in status) to CSV.
 * Completely independent of any UI search filter.
 */
export function exportOnsiteConfirmedCsv(state: EventState): string {
  const roster = getOnsiteConfirmedRoster(state);
  const escapeCsv = (value: string) => {
    if (value.includes(',') || value.includes('"') || value.includes('\n')) {
      return `"${value.replaceAll('"', '""')}"`;
    }
    return value;
  };

  const header = ['申込番号', '氏名', '参加者区分', '枠', '受付状態', '受付時刻'].join(',');
  const lines = roster.map((item) => {
    const statusLabel =
      item.registration.checkinStatus === 'checked_in' ? '受付済み' : '未受付';
    const timeLabel =
      item.registration.checkedInAt !== undefined
        ? formatMinuteTime(item.registration.checkedInAt)
        : '';
    const trackDisplay =
      item.registration.source === 'walkin'
        ? '当日受付枠（現地一般）'
        : item.trackLabel;
    return [
      item.registration.code,
      item.participantName,
      `参加者${item.participantCode}`,
      trackDisplay,
      statusLabel,
      timeLabel,
    ]
      .map(escapeCsv)
      .join(',');
  });

  return [header, ...lines].join('\n');
}

/**
 * Captures a preview snapshot before opening the No-Show confirmation dialog,
 * enabling stale/concurrent conflict detection if another staff checks the person in meanwhile.
 */
export function createNoShowPreview(
  state: EventState,
  registrationId: string,
): ActionResult<NoShowPreviewSnapshot> {
  const sourceRef = 'src/app/domain/checkin.ts#createNoShowPreview';
  if (state.eventFormat === 'online_only') {
    return failResult(
      state,
      'オンラインのみ開催のため欠席扱いは行えません。',
      'ONLINE_ONLY_EVENT',
      sourceRef,
    );
  }
  if (state.currentTime < state.schedule.walkinOpenAt) {
    return failResult(
      state,
      `当日枠の開放可能時刻（${formatMinuteTime(state.schedule.walkinOpenAt)}）以降に操作できます。`,
      'BEFORE_WALKIN_OPEN',
      sourceRef,
    );
  }
  const reg = findRegistrationById(state, registrationId);
  if (!reg) {
    return failResult(state, '申込が見つかりません。', 'REG_NOT_FOUND', sourceRef);
  }
  if (reg.trackId === 'onsite_staff') {
    return failResult(
      state,
      '登壇者・スタッフ枠は欠席枠開放の対象外です。',
      'STAFF_EXCLUDED',
      sourceRef,
    );
  }
  if (reg.trackId !== 'onsite_general') {
    return failResult(
      state,
      '現地一般枠の参加者のみ欠席扱いにできます。',
      'NOT_ONSITE_GENERAL',
      sourceRef,
    );
  }
  if (reg.status === 'noshow') {
    return failResult(
      state,
      'すでに欠席扱い済みです。',
      'ALREADY_NOSHOW',
      sourceRef,
    );
  }
  if (reg.status !== 'confirmed') {
    return failResult(
      state,
      `${statusJa(reg.status)}のため欠席扱いの対象外です。`,
      'NOT_CONFIRMED',
      sourceRef,
    );
  }
  if (reg.checkinStatus === 'checked_in') {
    return failResult(
      state,
      'すでに受付済みのため欠席扱いにできません。',
      'ALREADY_CHECKED_IN',
      sourceRef,
    );
  }

  const p = findParticipant(state, reg.participantId);
  const snapshot: NoShowPreviewSnapshot = {
    registrationId: reg.id,
    participantId: reg.participantId,
    participantName: p ? `参加者${p.code} ${p.displayName}` : reg.participantId,
    registrationCode: reg.code,
    capturedVersion: state.version,
    capturedCheckinStatus: reg.checkinStatus,
    capturedStatus: reg.status,
  };

  return {
    ok: true,
    state,
    message: `${snapshot.participantName}（${snapshot.registrationCode}）の欠席扱い確認を開きました。`,
    sourceRef,
    data: snapshot,
  };
}

/**
 * Marks an unchecked-in onsite_general confirmed participant as no-show after walkinOpenAt.
 * - Verifies against latest state: rejects if another staff checked them in after confirmation opened!
 * - Frees 1 seat into walkinReleasedSeats (does NOT reopen recruitment waitlist).
 */
export function markNoShow(
  originalState: EventState,
  snapshot: NoShowPreviewSnapshot,
  reason: string,
  actorId: string,
): ActionResult {
  const sourceRef = 'src/app/domain/checkin.ts#markNoShow';
  const now = originalState.currentTime;

  if (originalState.eventFormat === 'online_only') {
    return failResult(
      originalState,
      'オンラインのみ開催のため欠席扱いは行えません。',
      'ONLINE_ONLY_EVENT',
      sourceRef,
    );
  }
  if (now < originalState.schedule.walkinOpenAt) {
    return failResult(
      originalState,
      `当日枠の開放可能時刻（${formatMinuteTime(originalState.schedule.walkinOpenAt)}）前のため欠席扱いにできません。`,
      'BEFORE_WALKIN_OPEN',
      sourceRef,
    );
  }
  const trimmedReason = reason.trim();
  if (!trimmedReason) {
    return failResult(
      originalState,
      '欠席扱いにする理由を入力してください。',
      'REASON_REQUIRED',
      sourceRef,
    );
  }

  const latestReg = findRegistrationById(originalState, snapshot.registrationId);
  if (!latestReg) {
    return failResult(
      originalState,
      '対象の申込が見つかりません。',
      'REG_NOT_FOUND',
      sourceRef,
    );
  }
  if (latestReg.trackId === 'onsite_staff') {
    return failResult(
      originalState,
      '登壇者・スタッフ枠は欠席扱いの対象外です。',
      'STAFF_EXCLUDED',
      sourceRef,
    );
  }
  if (latestReg.checkinStatus === 'checked_in') {
    const byName = latestReg.checkedInBy
      ? getActorDisplayName(originalState, latestReg.checkedInBy)
      : '別のスタッフ';
    const atLabel =
      latestReg.checkedInAt !== undefined ? formatMinuteTime(latestReg.checkedInAt) : '';
    return failResult(
      originalState,
      `競合を検出したため欠席扱いを中止しました: ${snapshot.participantName}（${snapshot.registrationCode}）は確認画面を開いた後に ${byName} によって ${atLabel} に受付済みとなっています。`,
      'CONFLICT_ALREADY_CHECKED_IN',
      sourceRef,
    );
  }
  if (latestReg.status === 'noshow') {
    return failResult(
      originalState,
      `競合を検出しました: ${snapshot.participantName}（${snapshot.registrationCode}）はすでに別の操作で欠席扱い済みです。`,
      'CONFLICT_ALREADY_NOSHOW',
      sourceRef,
    );
  }
  if (latestReg.status !== 'confirmed') {
    return failResult(
      originalState,
      `状態が変更されています（現在: ${statusJa(latestReg.status)}）のため欠席扱いにできません。`,
      'CONFLICT_STATUS_CHANGED',
      sourceRef,
    );
  }

  const state = cloneState(originalState);
  const reg = findRegistrationById(state, snapshot.registrationId)!;
  reg.status = 'noshow';
  reg.noshowReason = trimmedReason;
  reg.noshowAt = now;
  reg.noshowBy = actorId;
  reg.updatedAt = now;

  state.walkinReleasedSeats += 1;
  const effectiveWalkin = getEffectiveWalkinSeats(state);

  const pLabel = getParticipantLabel(state, reg.participantId);
  pushNotification(state, {
    participantId: reg.participantId,
    type: 'cancellation',
    title: '【欠席扱い】当日枠へ席を開放しました',
    body: `${formatMinuteTime(now)} に未受付のため欠席扱いとなりました（理由: ${trimmedReason}）。空いた席は当日受付枠へ回されました。`,
    trackId: 'onsite_general',
  });

  pushAudit(state, {
    actorId,
    actionType: 'MARK_NOSHOW',
    summary: `${pLabel}（${reg.code}）を欠席扱い → 当日受付枠へ開放`,
    reason: trimmedReason,
    effects: [
      `現地一般枠: ${pLabel}（${reg.code}）を確定 → 欠席扱い`,
      `当日受付枠: 開放 +1（現在の当日受付可能枠: ${effectiveWalkin}席 / 募集時の待ち列は再開しない）`,
    ],
    sourceRef,
  });

  return commitSuccess(
    state,
    `${pLabel}（${reg.code}）を欠席扱いにし、当日受付枠へ回しました（当日枠残: ${effectiveWalkin}席）。`,
    sourceRef,
  );
}

/**
 * Confirms and immediately checks in an unregistered walk-in attendee using an open walk-in seat.
 */
export function assignWalkinParticipant(
  originalState: EventState,
  participantId: string,
  actorId: string,
): ActionResult {
  const sourceRef = 'src/app/domain/checkin.ts#assignWalkinParticipant';
  const now = originalState.currentTime;

  if (originalState.eventFormat === 'online_only') {
    return failResult(
      originalState,
      'オンラインのみ開催のため当日受付枠は利用できません。',
      'ONLINE_ONLY_EVENT',
      sourceRef,
    );
  }
  if (now < originalState.schedule.walkinOpenAt) {
    return failResult(
      originalState,
      `当日枠の開放可能時刻（${formatMinuteTime(originalState.schedule.walkinOpenAt)}）以降に利用できます。`,
      'BEFORE_WALKIN_OPEN',
      sourceRef,
    );
  }

  const walkinAvailable = getEffectiveWalkinSeats(originalState);
  if (walkinAvailable <= 0) {
    return failResult(
      originalState,
      '現在利用できる当日受付枠に空きがありません。先に未受付の一般参加者を欠席扱いにしてください。',
      'NO_WALKIN_SEAT',
      sourceRef,
    );
  }

  const activeMain = getActiveMainRegistration(originalState, participantId);
  if (activeMain) {
    return failResult(
      originalState,
      `${getParticipantLabel(originalState, participantId)}はすでに有効な申込（${getTrackLabel(originalState, activeMain.trackId)} / ${statusJa(activeMain.status)}）があるため未申込の当日参加者として登録できません。`,
      'ALREADY_HAS_ACTIVE_MAIN',
      sourceRef,
    );
  }

  const wasNoShow = originalState.registrations.some(
    (r) => r.participantId === participantId && r.status === 'noshow',
  );
  if (wasNoShow) {
    return failResult(
      originalState,
      `${getParticipantLabel(originalState, participantId)}は欠席扱い済みの元参加者です。新規未申込者ではなく「遅刻復活」から空き枠を確認してください。`,
      'IS_NOSHOW_PARTICIPANT',
      sourceRef,
    );
  }

  const state = cloneState(originalState);
  state.walkinReleasedSeats = Math.max(0, state.walkinReleasedSeats - 1);

  const seq = nextSeq(state);
  const code = generateRegistrationCode(state, 'onsite_general', participantId, 'WLK');
  const reg: Registration = {
    id: `REG-${String(seq).padStart(4, '0')}`,
    code,
    participantId,
    trackId: 'onsite_general',
    status: 'confirmed',
    source: 'walkin',
    createdAt: now,
    updatedAt: now,
    seq,
    checkinStatus: 'checked_in',
    checkedInAt: now,
    checkedInBy: actorId,
  };
  state.registrations.push(reg);

  const pLabel = getParticipantLabel(state, participantId);
  pushNotification(state, {
    participantId,
    type: 'confirmed',
    title: '【当日受付確定】現地参加が確定・受付完了しました',
    body: `当日受付枠により現地参加が確定し、受付を完了しました（申込番号: ${code}）。`,
    trackId: 'onsite_general',
  });

  pushAudit(state, {
    actorId,
    actionType: 'ASSIGN_WALKIN',
    summary: `未申込者 ${pLabel} を当日受付枠で確定・受付（${code}）`,
    effects: [
      `当日受付枠: 1席消費 → ${pLabel}を現地確定・受付済みに登録（${code}）`,
      `残りの当日受付枠: ${getEffectiveWalkinSeats(state)}席`,
    ],
    sourceRef,
  });

  return commitSuccess(
    state,
    `${pLabel}を当日受付枠で確定・チェックインしました（申込番号: ${code}）。`,
    sourceRef,
  );
}

/**
 * Handles late arrival of a previously no-showed participant.
 * Strictly prevents exceeding capacity if a walk-in has already taken the freed seat!
 */
export function reviveNoShowParticipant(
  originalState: EventState,
  registrationId: string,
  actorId: string,
): ActionResult {
  const sourceRef = 'src/app/domain/checkin.ts#reviveNoShowParticipant';
  const now = originalState.currentTime;
  const target = findRegistrationById(originalState, registrationId);

  if (!target || target.status !== 'noshow') {
    return failResult(
      originalState,
      '欠席扱い済みの申込が見つかりません。',
      'NOT_NOSHOW',
      sourceRef,
    );
  }

  const walkinAvailable = getEffectiveWalkinSeats(originalState);
  if (walkinAvailable <= 0) {
    return failResult(
      originalState,
      `${getParticipantLabel(originalState, target.participantId)}（${target.code}）を復活できません: 当日受付枠はすでに別の参加者で埋まっており（空き 0席）、定員を超えて復活させることはできません。`,
      'CAPACITY_EXCEEDED_FOR_REVIVAL',
      sourceRef,
    );
  }

  const state = cloneState(originalState);
  const reg = findRegistrationById(state, registrationId)!;
  state.walkinReleasedSeats = Math.max(0, state.walkinReleasedSeats - 1);
  reg.status = 'confirmed';
  reg.checkinStatus = 'checked_in';
  reg.checkedInAt = now;
  reg.checkedInBy = actorId;
  reg.updatedAt = now;

  const pLabel = getParticipantLabel(state, reg.participantId);
  pushAudit(state, {
    actorId,
    actionType: 'REVIVE_NOSHOW',
    summary: `遅刻到着した ${pLabel}（${reg.code}）を空き当日枠から復活・受付`,
    effects: [
      `当日受付枠: 未消費の1席を使用して ${pLabel} を確定・受付済みへ復活`,
    ],
    sourceRef,
  });

  return commitSuccess(
    state,
    `${pLabel}（${reg.code}）を未消費の当日受付枠から復活・受付しました。`,
    sourceRef,
  );
}
