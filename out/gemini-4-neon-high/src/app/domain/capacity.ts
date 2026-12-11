import {
  ACTIVE_HANDSON_STATUSES,
  ACTIVE_MAIN_STATUSES,
  EventState,
  HandsonTrackId,
  MAIN_TRACK_IDS,
  MainTrackId,
  Registration,
  TrackId,
} from './models';

export interface TrackMetrics {
  trackId: TrackId;
  capacity: number;
  confirmedCount: number;
  heldOfferCount: number; // active waitlist offers or staff invitations
  occupiedCount: number; // confirmedCount + heldOfferCount
  availableSeats: number; // max(0, capacity - occupiedCount)
  overageCount: number; // max(0, occupiedCount - capacity)
  waitlistCount: number;
  lotteryAppliedCount: number;
  checkedInCount: number;
}

/**
 * Pure single-source-of-truth capacity calculation for every track.
 * Occupied = confirmed + active seat holds (offered / invited).
 * Over-capacity (capacity reduction below occupied) yields availableSeats = 0 and overageCount > 0,
 * pausing new confirmations and promotions without evicting existing confirmed or valid offers.
 */
export function getTrackMetrics(state: EventState, trackId: TrackId): TrackMetrics {
  const track = state.tracks[trackId];
  let confirmedCount = 0;
  let heldOfferCount = 0;
  let waitlistCount = 0;
  let lotteryAppliedCount = 0;
  let checkedInCount = 0;

  for (const reg of state.registrations) {
    if (reg.trackId !== trackId) continue;
    if (reg.status === 'confirmed') {
      confirmedCount++;
      if (reg.checkinStatus === 'checked_in') {
        checkedInCount++;
      }
    } else if (reg.status === 'offered' || reg.status === 'invited') {
      heldOfferCount++;
    } else if (reg.status === 'waitlisted') {
      waitlistCount++;
    } else if (reg.status === 'lottery_applied') {
      lotteryAppliedCount++;
    }
  }

  const occupiedCount = confirmedCount + heldOfferCount;
  const availableSeats = Math.max(0, track.capacity - occupiedCount);
  const overageCount = Math.max(0, occupiedCount - track.capacity);

  return {
    trackId,
    capacity: track.capacity,
    confirmedCount,
    heldOfferCount,
    occupiedCount,
    availableSeats,
    overageCount,
    waitlistCount,
    lotteryAppliedCount,
    checkedInCount,
  };
}

/**
 * Effective walk-in seats available after walkinOpenAt:
 * bounded BOTH by seats explicitly released via markNoShow (walkinReleasedSeats)
 * AND by remaining physical capacity of onsite_general so capacity can never be exceeded.
 */
export function getEffectiveWalkinSeats(state: EventState): number {
  if (state.eventFormat === 'online_only') return 0;
  const metrics = getTrackMetrics(state, 'onsite_general');
  return Math.min(state.walkinReleasedSeats, metrics.availableSeats);
}

export function isMainTrack(trackId: TrackId): trackId is MainTrackId {
  return (MAIN_TRACK_IDS as readonly string[]).includes(trackId);
}

export function isOnsiteMainTrack(trackId: TrackId): boolean {
  return trackId === 'onsite_general' || trackId === 'onsite_staff';
}

export function getActiveMainRegistration(
  state: EventState,
  participantId: string,
): Registration | undefined {
  return state.registrations.find(
    (r) =>
      r.participantId === participantId &&
      isMainTrack(r.trackId) &&
      ACTIVE_MAIN_STATUSES.has(r.status),
  );
}

export function hasActiveMainRegistration(state: EventState, participantId: string): boolean {
  return Boolean(getActiveMainRegistration(state, participantId));
}

export function isOnsiteConfirmed(state: EventState, participantId: string): boolean {
  return state.registrations.some(
    (r) =>
      r.participantId === participantId &&
      isOnsiteMainTrack(r.trackId) &&
      r.status === 'confirmed',
  );
}

export function getActiveHandsonRegistrations(
  state: EventState,
  participantId: string,
): Registration[] {
  return state.registrations.filter(
    (r) =>
      r.participantId === participantId &&
      (r.trackId === 'handson_x' || r.trackId === 'handson_y') &&
      ACTIVE_HANDSON_STATUSES.has(r.status),
  );
}

export function getActiveHandsonForTrack(
  state: EventState,
  participantId: string,
  trackId: HandsonTrackId,
): Registration | undefined {
  return state.registrations.find(
    (r) =>
      r.participantId === participantId &&
      r.trackId === trackId &&
      ACTIVE_HANDSON_STATUSES.has(r.status),
  );
}

export function getOrderedWaitlist(state: EventState, trackId: TrackId): Registration[] {
  return state.registrations
    .filter((r) => r.trackId === trackId && r.status === 'waitlisted')
    .sort((a, b) => {
      const orderA = a.waitlistOrder ?? Number.MAX_SAFE_INTEGER;
      const orderB = b.waitlistOrder ?? Number.MAX_SAFE_INTEGER;
      if (orderA !== orderB) return orderA - orderB;
      return a.seq - b.seq;
    });
}

export function getNextWaitlistOrder(state: EventState, trackId: TrackId): number {
  let maxOrder = 0;
  for (const r of state.registrations) {
    if (r.trackId === trackId && typeof r.waitlistOrder === 'number' && r.waitlistOrder > maxOrder) {
      maxOrder = r.waitlistOrder;
    }
  }
  return maxOrder + 1;
}

export function getTrackLabel(state: EventState, trackId: TrackId): string {
  return state.tracks[trackId]?.label ?? trackId;
}
