import { EventState, MinuteTime } from './models';

export function toMinuteTime(hours: number, minutes: number): MinuteTime {
  return hours * 60 + minutes;
}

export function formatMinuteTime(t: MinuteTime): string {
  const normalized = ((t % 1440) + 1440) % 1440;
  const h = Math.floor(normalized / 60);
  const m = normalized % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export type EventPhase =
  | 'before_registration'
  | 'registration_open'
  | 'registration_closed_pre_checkin'
  | 'checkin_open'
  | 'walkin_open';

export interface PhaseCapabilities {
  phase: EventPhase;
  phaseLabel: string;
  canChangeMode: boolean;
  canApplyOrSwitch: boolean;
  canCancelMainOrHandson: boolean;
  canSwitchToOnlineOnly: boolean;
  canCheckin: boolean;
  canReleaseNoShowAndWalkin: boolean;
  recruitmentSummary: string;
  checkinSummary: string;
}

export function getEventPhase(state: EventState): EventPhase {
  const { currentTime: now, schedule } = state;
  if (now < schedule.registrationOpenAt) {
    return 'before_registration';
  }
  if (now < schedule.registrationCloseAt && !state.registrationClosed) {
    return 'registration_open';
  }
  if (now < schedule.checkinOpenAt) {
    return 'registration_closed_pre_checkin';
  }
  if (now < schedule.walkinOpenAt) {
    return 'checkin_open';
  }
  return 'walkin_open';
}

export function getPhaseCapabilities(state: EventState): PhaseCapabilities {
  const phase = getEventPhase(state);
  const isOnlineOnly = state.eventFormat === 'online_only';

  const canChangeMode = phase === 'before_registration' && !isOnlineOnly;
  const canApplyOrSwitch = phase === 'registration_open';
  const canCancelMainOrHandson = phase === 'registration_open' || phase === 'registration_closed_pre_checkin' || phase === 'checkin_open' || phase === 'walkin_open';
  const canSwitchToOnlineOnly = !isOnlineOnly && state.currentTime < state.schedule.checkinOpenAt;
  const canCheckin = !isOnlineOnly && state.currentTime >= state.schedule.checkinOpenAt;
  const canReleaseNoShowAndWalkin = !isOnlineOnly && state.currentTime >= state.schedule.walkinOpenAt;

  let phaseLabel: string;
  let recruitmentSummary: string;
  let checkinSummary: string;

  switch (phase) {
    case 'before_registration':
      phaseLabel = '募集開始前';
      recruitmentSummary = `募集開始（${formatMinuteTime(state.schedule.registrationOpenAt)}）まで現地一般枠の先着/抽選方式を変更可能`;
      checkinSummary = `受付開始（${formatMinuteTime(state.schedule.checkinOpenAt)}）前`;
      break;
    case 'registration_open':
      phaseLabel = '募集中';
      recruitmentSummary = isOnlineOnly
        ? `オンライン枠のみ新規申込・キャンセル可（締切 ${formatMinuteTime(state.schedule.registrationCloseAt)}）`
        : `新規申込・キャンセル・参加方法変更・繰り上げ・招待・ハンズオン申込が可能（締切 ${formatMinuteTime(state.schedule.registrationCloseAt)}）`;
      checkinSummary = `受付開始（${formatMinuteTime(state.schedule.checkinOpenAt)}）前。オンラインのみ切替可`;
      break;
    case 'registration_closed_pre_checkin':
      phaseLabel = '募集締切後（受付準備中）';
      recruitmentSummary = '新規申込・参加方法変更・繰り上げ・案内承諾は終了（確定者のみ維持）';
      checkinSummary = isOnlineOnly
        ? 'オンラインのみ開催のため現地受付なし'
        : `受付開始（${formatMinuteTime(state.schedule.checkinOpenAt)}）前。オンラインのみ切替はまだ可能`;
      break;
    case 'checkin_open':
      phaseLabel = '当日受付中';
      recruitmentSummary = '募集終了（未受付の確定者はキャンセル可能・受付済みは本人キャンセル不可）';
      checkinSummary = isOnlineOnly
        ? 'オンラインのみ開催のため現地受付なし'
        : `個別・一括チェックイン・CSV出力が可能（欠席枠開放は ${formatMinuteTime(state.schedule.walkinOpenAt)} から）`;
      break;
    case 'walkin_open':
      phaseLabel = '当日受付中（欠席枠開放可）';
      recruitmentSummary = '募集終了（募集時の待ち列は再開しません）';
      checkinSummary = isOnlineOnly
        ? 'オンラインのみ開催のため現地受付なし'
        : 'チェックイン・欠席扱い・当日受付枠への確定/受付が可能';
      break;
  }

  return {
    phase,
    phaseLabel,
    canChangeMode,
    canApplyOrSwitch,
    canCancelMainOrHandson,
    canSwitchToOnlineOnly,
    canCheckin,
    canReleaseNoShowAndWalkin,
    recruitmentSummary,
    checkinSummary,
  };
}
