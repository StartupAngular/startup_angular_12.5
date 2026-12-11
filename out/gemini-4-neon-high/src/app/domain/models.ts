export type MinuteTime = number;

export type MainTrackId = 'onsite_general' | 'onsite_staff' | 'online';
export type HandsonTrackId = 'handson_x' | 'handson_y';
export type TrackId = MainTrackId | HandsonTrackId;

export type RecruitmentMode = 'fcfs' | 'lottery';
export type EventFormat = 'hybrid' | 'online_only';
export type PresetId = 'demo90' | 'lottery' | 'checkin';

export type ActorRole = 'participant' | 'staff';

export interface Participant {
  id: string; // 'P-A' .. 'P-H'
  code: string; // 'A' .. 'H'
  displayName: string; // e.g. '青木 陽菜' (B and D share '佐藤 健太')
  email: string;
  roleLabel: string;
}

export interface StaffMember {
  id: string; // 'S-1' | 'S-2'
  displayName: string;
  roleLabel: string;
}

export interface Actor {
  id: string;
  role: ActorRole;
  displayName: string;
  shortLabel: string;
}

export interface ScheduleConfig {
  registrationOpenAt: MinuteTime; // e.g. 17:30 (1050)
  registrationCloseAt: MinuteTime; // 19:00 (1140)
  checkinOpenAt: MinuteTime; // 19:10 (1150)
  walkinOpenAt: MinuteTime; // 19:30 (1170)
}

export interface TrackConfig {
  id: TrackId;
  label: string;
  capacity: number;
  mode: RecruitmentMode; // Only onsite_general can switch between fcfs and lottery before open
  cancelled: boolean;
  cancelledReason?: string;
}

export type RegistrationStatus =
  | 'confirmed'
  | 'waitlisted'
  | 'offered'
  | 'lottery_applied'
  | 'invited'
  | 'cancelled'
  | 'declined'
  | 'expired'
  | 'closed_at_deadline'
  | 'session_cancelled'
  | 'event_changed_ended'
  | 'released_by_other_handson'
  | 'noshow';

export type RegistrationSource = 'fcfs' | 'lottery' | 'invitation' | 'walkin' | 'switch';

export type CheckinStatus = 'not_checked_in' | 'checked_in';

export interface Registration {
  id: string;
  code: string; // Unique registration number e.g. 'ONS-A01', 'ONL-E05', 'STF-F06', 'WLK-G07'
  participantId: string;
  trackId: TrackId;
  status: RegistrationStatus;
  source: RegistrationSource;
  createdAt: MinuteTime;
  updatedAt: MinuteTime;
  seq: number;
  waitlistOrder?: number; // Lower number = earlier in waitlist
  lotteryRank?: number;
  offerId?: string; // Currently active or last offer/invitation id
  checkinStatus: CheckinStatus;
  checkedInAt?: MinuteTime;
  checkedInBy?: string;
  noshowReason?: string;
  noshowAt?: MinuteTime;
  noshowBy?: string;
}

export type OfferKind = 'waitlist_promotion' | 'staff_invitation';
export type OfferStatus =
  | 'pending'
  | 'accepted'
  | 'declined'
  | 'expired'
  | 'closed_at_deadline'
  | 'cancelled_by_event_change'
  | 'cancelled_by_session_cancel'
  | 'released_by_other_handson'
  | 'released_by_onsite_leave';

export interface SeatOffer {
  id: string; // e.g. 'OFF-001' or 'INV-001'
  kind: OfferKind;
  registrationId: string;
  participantId: string;
  trackId: TrackId;
  createdAt: MinuteTime;
  expiresAt: MinuteTime;
  status: OfferStatus;
  respondedAt?: MinuteTime;
  issuedBy?: string;
}

export type LotteryStatus = 'not_applicable' | 'accepting' | 'published';

export interface LotteryPreviewEntry {
  participantId: string;
  registrationId: string;
  rank: number;
  outcome: 'winner' | 'waitlist';
}

export interface LotteryPreview {
  seed: string;
  capacity: number;
  applicantIds: string[]; // Sorted participantIds
  signature: string;
  entries: LotteryPreviewEntry[];
  generatedAt: MinuteTime;
}

export interface LotteryState {
  status: LotteryStatus;
  seed: string;
  lastPreview: LotteryPreview | null;
  publishedAt?: MinuteTime;
  publishedSignature?: string;
}

export interface VenueAnnouncementDraft {
  venueName: string;
  venueAddress: string;
  message: string;
  revision: number;
}

export interface PublishedVenueAnnouncement {
  id: string;
  venueName: string;
  venueAddress: string;
  message: string;
  publishedAt: MinuteTime;
  publishedBy: string;
  contentHash: string;
  notifiedParticipantIds: string[];
}

export interface OnlineOnlyImpactPreview {
  generatedAt: MinuteTime;
  generatedAtVersion: number;
  onsiteConfirmedIds: string[];
  onsiteWaitlistedIds: string[];
  onsiteOfferedIds: string[];
  onsiteLotteryAppliedIds: string[];
  staffInvitedIds: string[];
  handsonAffectedIds: string[];
  notifyTargetIds: string[];
  signature: string;
}

export type NotificationType =
  | 'confirmed'
  | 'lottery_result'
  | 'invitation'
  | 'promotion'
  | 'expired'
  | 'venue_change'
  | 'cancellation';

export interface AppNotification {
  id: string;
  participantId: string;
  type: NotificationType;
  title: string;
  body: string;
  createdAt: MinuteTime;
  seq: number;
  readAt: MinuteTime | null;
  respondedAt: MinuteTime | null;
  offerId?: string;
  trackId?: TrackId;
  expiresAt?: MinuteTime;
}

export interface AuditEntry {
  id: string;
  timestamp: MinuteTime;
  seq: number;
  actorId: string;
  actorName: string;
  actionType: string;
  summary: string;
  reason?: string;
  effects: string[];
  sourceRef: string;
}

export interface BulkCheckinRow {
  lineNumber: number;
  rawInput: string;
  normalizedCode: string;
  status: 'eligible' | 'already_checked_in' | 'ineligible' | 'unknown' | 'duplicate_in_input';
  participantId?: string;
  participantName?: string;
  registrationId?: string;
  trackId?: TrackId;
  reason: string;
}

export interface BulkCheckinResult {
  rows: BulkCheckinRow[];
  checkedInCount: number;
  skippedCount: number;
}

export interface NoShowPreviewSnapshot {
  registrationId: string;
  participantId: string;
  participantName: string;
  registrationCode: string;
  capturedVersion: number;
  capturedCheckinStatus: CheckinStatus;
  capturedStatus: RegistrationStatus;
}

export interface EventState {
  version: number;
  presetId: PresetId;
  eventTitle: string;
  eventDateLabel: string;
  venueName: string;
  venueAddress: string;
  eventFormat: EventFormat;
  onlineOnlyReason?: string;
  currentTime: MinuteTime;
  schedule: ScheduleConfig;
  registrationClosed: boolean;
  participants: Participant[];
  staff: StaffMember[];
  tracks: Record<TrackId, TrackConfig>;
  registrations: Registration[];
  offers: SeatOffer[];
  lottery: LotteryState;
  venueDraft: VenueAnnouncementDraft;
  publishedAnnouncements: PublishedVenueAnnouncement[];
  notifications: AppNotification[];
  auditLog: AuditEntry[];
  walkinReleasedSeats: number; // Seats released via markNoShow (available for walk-ins, capped by capacity)
  nextSeq: number;
  nextCodeSeq: number;
}

export interface ActionResult<T = undefined> {
  ok: boolean;
  state: EventState;
  message: string;
  errorCode?: string;
  sourceRef: string;
  data?: T;
}

export const ACTIVE_MAIN_STATUSES: ReadonlySet<RegistrationStatus> = new Set([
  'confirmed',
  'waitlisted',
  'offered',
  'lottery_applied',
  'invited',
]);

export const ACTIVE_HANDSON_STATUSES: ReadonlySet<RegistrationStatus> = new Set([
  'confirmed',
  'waitlisted',
  'offered',
]);

export const MAIN_TRACK_IDS: readonly MainTrackId[] = [
  'onsite_general',
  'onsite_staff',
  'online',
];

export const HANDSON_TRACK_IDS: readonly HandsonTrackId[] = [
  'handson_x',
  'handson_y',
];

export const ALL_TRACK_IDS: readonly TrackId[] = [
  'onsite_general',
  'onsite_staff',
  'online',
  'handson_x',
  'handson_y',
];
