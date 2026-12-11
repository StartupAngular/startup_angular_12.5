import {
  EventState,
  Participant,
  PresetId,
  Registration,
  StaffMember,
} from './models';
import { toMinuteTime } from './time';

export const DEMO_PARTICIPANTS: Participant[] = [
  { id: 'P-A', code: 'A', displayName: '青木 陽菜', email: 'aoki@example.test', roleLabel: '参加者A' },
  { id: 'P-B', code: 'B', displayName: '佐藤 健太', email: 'sato.b@example.test', roleLabel: '参加者B（同姓同名）' },
  { id: 'P-C', code: 'C', displayName: '鈴木 結衣', email: 'suzuki@example.test', roleLabel: '参加者C' },
  { id: 'P-D', code: 'D', displayName: '佐藤 健太', email: 'sato.d@example.test', roleLabel: '参加者D（同姓同名）' },
  { id: 'P-E', code: 'E', displayName: '中村 翔太', email: 'nakamura@example.test', roleLabel: '参加者E' },
  { id: 'P-F', code: 'F', displayName: '小林 凛', email: 'kobayashi@example.test', roleLabel: '参加者F' },
  { id: 'P-G', code: 'G', displayName: '高橋 誠', email: 'takahashi@example.test', roleLabel: '参加者G' },
  { id: 'P-H', code: 'H', displayName: '渡辺 芽依', email: 'watanabe@example.test', roleLabel: '参加者H' },
];

export const DEMO_STAFF: StaffMember[] = [
  { id: 'S-1', displayName: '山田 運営', roleLabel: '運営スタッフ1' },
  { id: 'S-2', displayName: '田中 運営', roleLabel: '運営スタッフ2' },
];

function createBaseState(presetId: PresetId): EventState {
  const openAt = toMinuteTime(17, 30);
  const closeAt = toMinuteTime(19, 0);
  const checkinAt = toMinuteTime(19, 10);
  const walkinAt = toMinuteTime(19, 30);

  return {
    version: 1,
    presetId,
    eventTitle: 'Angular Tech Meetup #12.5 — モダンフロントエンド設計と当日運営実践',
    eventDateLabel: '2026年12月12日（土）',
    venueName: '渋谷テックカンファレンスホール 3F',
    venueAddress: '東京都渋谷区架空町 1-2-3 テストビル 3F',
    eventFormat: 'hybrid',
    currentTime: toMinuteTime(18, 0),
    schedule: {
      registrationOpenAt: openAt,
      registrationCloseAt: closeAt,
      checkinOpenAt: checkinAt,
      walkinOpenAt: walkinAt,
    },
    registrationClosed: false,
    participants: structuredClone(DEMO_PARTICIPANTS),
    staff: structuredClone(DEMO_STAFF),
    tracks: {
      onsite_general: {
        id: 'onsite_general',
        label: '現地一般枠',
        capacity: 2,
        mode: 'fcfs',
        cancelled: false,
      },
      onsite_staff: {
        id: 'onsite_staff',
        label: '現地 登壇者・スタッフ枠',
        capacity: 1,
        mode: 'fcfs',
        cancelled: false,
      },
      online: {
        id: 'online',
        label: 'オンライン枠',
        capacity: 2,
        mode: 'fcfs',
        cancelled: false,
      },
      handson_x: {
        id: 'handson_x',
        label: '現地ハンズオン X（Signals設計）',
        capacity: 1,
        mode: 'fcfs',
        cancelled: false,
      },
      handson_y: {
        id: 'handson_y',
        label: '現地ハンズオン Y（テスト戦略）',
        capacity: 1,
        mode: 'fcfs',
        cancelled: false,
      },
    },
    registrations: [],
    offers: [],
    lottery: {
      status: 'not_applicable',
      seed: 'angular-2026',
      lastPreview: null,
    },
    venueDraft: {
      venueName: '渋谷テックカンファレンスホール 5F 大会議室',
      venueAddress: '東京都渋谷区架空町 1-2-3 テストビル 5F',
      message: '機材調整のため会場を3Fから5F大会議室へ変更いたします。当日は5F受付までお越しください。',
      revision: 1,
    },
    publishedAnnouncements: [],
    notifications: [],
    auditLog: [],
    walkinReleasedSeats: 0,
    nextSeq: 100,
    nextCodeSeq: 10,
  };
}

/**
 * Preset 1 (Default): Exact Section 8 demo dataset for the 90-second walkthrough.
 * - Time: 18:00 (open 17:30, close 19:00, checkin 19:10, walkin 19:30)
 * - Onsite general (cap 2, FCFS): A & B confirmed; C (1st), D (2nd) waitlisted
 * - Onsite staff (cap 1): unused
 * - Online (cap 2): E confirmed
 * - Hands-on X (cap 1): A confirmed; Hands-on Y (cap 1): B confirmed
 * - F, G, H: unregistered
 * - B and D share the exact same name ('佐藤 健太')
 */
export function createDemo90State(): EventState {
  const state = createBaseState('demo90');
  const t = toMinuteTime(17, 35);

  const regs: Registration[] = [
    {
      id: 'REG-0001',
      code: 'ONS-A01',
      participantId: 'P-A',
      trackId: 'onsite_general',
      status: 'confirmed',
      source: 'fcfs',
      createdAt: t,
      updatedAt: t,
      seq: 1,
      checkinStatus: 'not_checked_in',
    },
    {
      id: 'REG-0002',
      code: 'ONS-B02',
      participantId: 'P-B',
      trackId: 'onsite_general',
      status: 'confirmed',
      source: 'fcfs',
      createdAt: t + 1,
      updatedAt: t + 1,
      seq: 2,
      checkinStatus: 'not_checked_in',
    },
    {
      id: 'REG-0003',
      code: 'ONS-C03',
      participantId: 'P-C',
      trackId: 'onsite_general',
      status: 'waitlisted',
      source: 'fcfs',
      createdAt: t + 2,
      updatedAt: t + 2,
      seq: 3,
      waitlistOrder: 1,
      checkinStatus: 'not_checked_in',
    },
    {
      id: 'REG-0004',
      code: 'ONS-D04',
      participantId: 'P-D',
      trackId: 'onsite_general',
      status: 'waitlisted',
      source: 'fcfs',
      createdAt: t + 3,
      updatedAt: t + 3,
      seq: 4,
      waitlistOrder: 2,
      checkinStatus: 'not_checked_in',
    },
    {
      id: 'REG-0005',
      code: 'ONL-E05',
      participantId: 'P-E',
      trackId: 'online',
      status: 'confirmed',
      source: 'fcfs',
      createdAt: t + 4,
      updatedAt: t + 4,
      seq: 5,
      checkinStatus: 'not_checked_in',
    },
    {
      id: 'REG-0006',
      code: 'HSX-A06',
      participantId: 'P-A',
      trackId: 'handson_x',
      status: 'confirmed',
      source: 'fcfs',
      createdAt: t + 5,
      updatedAt: t + 5,
      seq: 6,
      checkinStatus: 'not_checked_in',
    },
    {
      id: 'REG-0007',
      code: 'HSY-B07',
      participantId: 'P-B',
      trackId: 'handson_y',
      status: 'confirmed',
      source: 'fcfs',
      createdAt: t + 6,
      updatedAt: t + 6,
      seq: 7,
      checkinStatus: 'not_checked_in',
    },
  ];

  state.registrations = regs;
  state.notifications = [
    {
      id: 'NTF-0001',
      participantId: 'P-A',
      type: 'confirmed',
      title: '【参加確定】現地一般枠・ハンズオンX',
      body: '現地一般枠（ONS-A01）および現地ハンズオンX（HSX-A06）が確定しています。',
      createdAt: t + 5,
      seq: 11,
      readAt: t + 6,
      respondedAt: null,
      trackId: 'onsite_general',
    },
    {
      id: 'NTF-0002',
      participantId: 'P-B',
      type: 'confirmed',
      title: '【参加確定】現地一般枠・ハンズオンY',
      body: '現地一般枠（ONS-B02）および現地ハンズオンY（HSY-B07）が確定しています。',
      createdAt: t + 6,
      seq: 12,
      readAt: t + 7,
      respondedAt: null,
      trackId: 'onsite_general',
    },
    {
      id: 'NTF-0003',
      participantId: 'P-E',
      type: 'confirmed',
      title: '【参加確定】オンライン枠',
      body: 'オンライン枠（ONL-E05）が確定しています。',
      createdAt: t + 4,
      seq: 13,
      readAt: t + 5,
      respondedAt: null,
      trackId: 'online',
    },
  ];

  state.auditLog = [
    {
      id: 'AUD-0001',
      timestamp: toMinuteTime(18, 0),
      seq: 20,
      actorId: 'SYSTEM',
      actorName: 'システム（初期データ読込）',
      actionType: 'SEED_INIT',
      summary: '90秒デモ用初期データ（18:00 募集中）を読み込みました',
      effects: [
        '現地一般枠（定員2）: A・B確定 / C・D待ち',
        '登壇者・スタッフ枠（定員1）: 未使用',
        'オンライン枠（定員2）: E確定',
        'ハンズオンX（定員1）: A確定 / ハンズオンY（定員1）: B確定',
        '同姓同名: 参加者B・参加者D（ともに「佐藤 健太」）',
      ],
      sourceRef: 'src/app/domain/seed.ts#createDemo90State',
    },
  ];

  return state;
}

/**
 * Preset 2: Lottery preview & publish dataset.
 * Onsite general is in lottery mode with 5 applicants (A, B, C, D, F), capacity 2, seed 'angular-2026'.
 */
export function createLotteryPresetState(): EventState {
  const state = createBaseState('lottery');
  state.tracks.onsite_general.mode = 'lottery';
  state.lottery = {
    status: 'accepting',
    seed: 'angular-2026',
    lastPreview: null,
  };
  const t = toMinuteTime(17, 40);

  const applicantIds = ['P-A', 'P-B', 'P-C', 'P-D', 'P-F'];
  state.registrations = [
    ...applicantIds.map((pid, idx): Registration => ({
      id: `REG-000${idx + 1}`,
      code: `ONS-${pid.replace('P-', '')}0${idx + 1}`,
      participantId: pid,
      trackId: 'onsite_general',
      status: 'lottery_applied',
      source: 'lottery',
      createdAt: t + idx,
      updatedAt: t + idx,
      seq: idx + 1,
      checkinStatus: 'not_checked_in',
    })),
    {
      id: 'REG-0006',
      code: 'ONL-E06',
      participantId: 'P-E',
      trackId: 'online',
      status: 'confirmed',
      source: 'fcfs',
      createdAt: t + 5,
      updatedAt: t + 5,
      seq: 6,
      checkinStatus: 'not_checked_in',
    },
  ];

  state.auditLog = [
    {
      id: 'AUD-0001',
      timestamp: toMinuteTime(18, 0),
      seq: 20,
      actorId: 'SYSTEM',
      actorName: 'システム（初期データ読込）',
      actionType: 'SEED_INIT',
      summary: '抽選プレビュー用データ（18:00・応募5名 / 定員2）を読み込みました',
      effects: [
        '現地一般枠（抽選・定員2）: A・B・C・D・Fが応募済み',
        '運営画面「抽選・招待」タブからプレビュー・シード変更・公開を試せます',
      ],
      sourceRef: 'src/app/domain/seed.ts#createLotteryPresetState',
    },
  ];

  return state;
}

/**
 * Preset 3: Post-check-in open (19:10) dataset for 2 staff operators.
 * Includes same-name onsite confirmed participants (B & D, both '佐藤 健太'),
 * onsite confirmed A, staff confirmed F, online confirmed E, and unregistered C, G, H.
 */
export function createCheckinPresetState(): EventState {
  const state = createBaseState('checkin');
  state.currentTime = toMinuteTime(19, 10);
  state.registrationClosed = true;
  state.tracks.onsite_general.capacity = 3;

  const t = toMinuteTime(17, 40);
  state.registrations = [
    {
      id: 'REG-0001',
      code: 'ONS-A01',
      participantId: 'P-A',
      trackId: 'onsite_general',
      status: 'confirmed',
      source: 'fcfs',
      createdAt: t,
      updatedAt: t,
      seq: 1,
      checkinStatus: 'not_checked_in',
    },
    {
      id: 'REG-0002',
      code: 'ONS-B02',
      participantId: 'P-B',
      trackId: 'onsite_general',
      status: 'confirmed',
      source: 'fcfs',
      createdAt: t + 1,
      updatedAt: t + 1,
      seq: 2,
      checkinStatus: 'not_checked_in',
    },
    {
      id: 'REG-0003',
      code: 'ONS-D03',
      participantId: 'P-D',
      trackId: 'onsite_general',
      status: 'confirmed',
      source: 'fcfs',
      createdAt: t + 2,
      updatedAt: t + 2,
      seq: 3,
      checkinStatus: 'not_checked_in',
    },
    {
      id: 'REG-0004',
      code: 'STF-F04',
      participantId: 'P-F',
      trackId: 'onsite_staff',
      status: 'confirmed',
      source: 'invitation',
      createdAt: t + 3,
      updatedAt: t + 3,
      seq: 4,
      checkinStatus: 'not_checked_in',
    },
    {
      id: 'REG-0005',
      code: 'ONL-E05',
      participantId: 'P-E',
      trackId: 'online',
      status: 'confirmed',
      source: 'fcfs',
      createdAt: t + 4,
      updatedAt: t + 4,
      seq: 5,
      checkinStatus: 'not_checked_in',
    },
    {
      id: 'REG-0006',
      code: 'ONS-C06',
      participantId: 'P-C',
      trackId: 'onsite_general',
      status: 'closed_at_deadline',
      source: 'fcfs',
      createdAt: t + 5,
      updatedAt: toMinuteTime(19, 0),
      seq: 6,
      checkinStatus: 'not_checked_in',
    },
    {
      id: 'REG-0007',
      code: 'HSX-A07',
      participantId: 'P-A',
      trackId: 'handson_x',
      status: 'confirmed',
      source: 'fcfs',
      createdAt: t + 6,
      updatedAt: t + 6,
      seq: 7,
      checkinStatus: 'not_checked_in',
    },
    {
      id: 'REG-0008',
      code: 'HSY-B08',
      participantId: 'P-B',
      trackId: 'handson_y',
      status: 'confirmed',
      source: 'fcfs',
      createdAt: t + 7,
      updatedAt: t + 7,
      seq: 8,
      checkinStatus: 'not_checked_in',
    },
  ];

  state.auditLog = [
    {
      id: 'AUD-0001',
      timestamp: toMinuteTime(19, 10),
      seq: 20,
      actorId: 'SYSTEM',
      actorName: 'システム（初期データ読込）',
      actionType: 'SEED_INIT',
      summary: '受付開始後データ（19:10・スタッフ2人操作用）を読み込みました',
      effects: [
        '現地一般確定（3名）: ONS-A01（青木 陽菜）、ONS-B02（佐藤 健太）、ONS-D03（佐藤 健太 ※同姓同名）',
        '登壇者・スタッフ確定（1名）: STF-F04（小林 凛）※欠席扱い対象外',
        'オンライン確定: ONL-E05（中村 翔太）※現地受付対象外',
        '+30分で19:40に進めると欠席扱い・当日受付枠（未申込 G・H）やスタッフ2人の競合テストが可能です',
      ],
      sourceRef: 'src/app/domain/seed.ts#createCheckinPresetState',
    },
  ];

  return state;
}

/**
 * Helper to create a pre-open (17:20) state so reviewers can also test switching FCFS <-> Lottery before open.
 */
export function createBeforeOpenState(): EventState {
  const state = createBaseState('demo90');
  state.currentTime = toMinuteTime(17, 20);
  state.auditLog = [
    {
      id: 'AUD-0001',
      timestamp: toMinuteTime(17, 20),
      seq: 20,
      actorId: 'SYSTEM',
      actorName: 'システム（時刻調整）',
      actionType: 'SEED_INIT',
      summary: '募集開始前（17:20）データを作成しました（先着/抽選方式の切替テスト用）',
      effects: [
        '募集開始（17:30）前のため現地一般枠の先着/抽選を切り替え可能です',
      ],
      sourceRef: 'src/app/domain/seed.ts#createBeforeOpenState',
    },
  ];
  return state;
}

export function createPresetState(presetId: PresetId): EventState {
  switch (presetId) {
    case 'demo90':
      return createDemo90State();
    case 'lottery':
      return createLotteryPresetState();
    case 'checkin':
      return createCheckinPresetState();
  }
}
