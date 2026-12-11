import { describe, expect, it } from 'vitest';
import {
  acceptOffer,
  advanceClock,
  applyHandson,
  applyMainTrack,
  assignWalkinParticipant,
  buildLotteryPreview,
  buildOnlineOnlyImpactPreview,
  cancelHandsonRegistration,
  cancelHandsonSession,
  cancelMainRegistration,
  checkinByCode,
  confirmSwitchToOnlineOnly,
  createBeforeOpenState,
  createCheckinPresetState,
  createDemo90State,
  createLotteryPresetState,
  createNoShowPreview,
  declineOffer,
  executeBulkCheckin,
  exportOnsiteConfirmedCsv,
  getActiveHandsonForTrack,
  getActiveMainRegistration,
  getEffectiveWalkinSeats,
  getTrackMetrics,
  markNoShow,
  markNotificationRead,
  previewBulkCheckin,
  previewLottery,
  previewVenueAnnouncement,
  publishLottery,
  publishVenueAnnouncement,
  reviveNoShowParticipant,
  searchOnsiteConfirmed,
  sendStaffInvitation,
  setOnsiteGeneralMode,
  switchParticipationTrack,
  toMinuteTime,
  transferStaffQuotaToGeneral,
  undoCheckin,
  updateTrackCapacity,
  updateVenueDraft,
} from './engine';

describe('Meetup Domain Engine', () => {
  it('90秒デモ一連の流れ: Aキャンセル → Cに案内 → +10分でC期限切れ・古い通知拒否 → D承諾', () => {
    let state = createDemo90State();

    // 1. A cancels onsite general -> frees Hands-on X too, promotes C (expires 18:10)
    const cancelRes = cancelMainRegistration(state, 'P-A', 'P-A');
    expect(cancelRes.ok).toBe(true);
    state = cancelRes.state;

    const cReg = getActiveMainRegistration(state, 'P-C');
    expect(cReg?.status).toBe('offered');
    const cOfferId = cReg!.offerId!;
    const cOffer = state.offers.find((o) => o.id === cOfferId)!;
    expect(cOffer.expiresAt).toBe(toMinuteTime(18, 10));
    // A's Hands-on X was also released
    expect(getActiveHandsonForTrack(state, 'P-A', 'handson_x')).toBeUndefined();

    // 2. Advance clock +10 min (18:00 -> 18:10): C expires, D receives new offer (expires 18:20)
    const advRes = advanceClock(state, 10, 'S-1');
    expect(advRes.ok).toBe(true);
    state = advRes.state;
    expect(state.currentTime).toBe(toMinuteTime(18, 10));

    // 3. C tries to accept old offer -> rejected
    const staleAccept = acceptOffer(state, cOfferId, 'P-C', 'P-C');
    expect(staleAccept.ok).toBe(false);
    expect(staleAccept.errorCode).toBe('OFFER_NOT_PENDING');

    // 4. D accepts new offer -> confirmed!
    const dReg = getActiveMainRegistration(state, 'P-D');
    expect(dReg?.status).toBe('offered');
    const dOfferId = dReg!.offerId!;
    const dAccept = acceptOffer(state, dOfferId, 'P-D', 'P-D');
    expect(dAccept.ok).toBe(true);
    state = dAccept.state;

    expect(getActiveMainRegistration(state, 'P-D')?.status).toBe('confirmed');
    expect(getTrackMetrics(state, 'onsite_general').confirmedCount).toBe(2);
  });

  it('期限ちょうどの承諾は拒否し、同じ人が新しい案内を受けても古い通知では承諾できない', () => {
    let state = createDemo90State();
    state = cancelMainRegistration(state, 'P-A', 'P-A').state;
    const oldOfferId = getActiveMainRegistration(state, 'P-C')!.offerId!;

    // Directly test exact deadline (now === expiresAt = 18:10) before clock expiration runs
    const exactDeadlineState = structuredClone(state);
    exactDeadlineState.currentTime = toMinuteTime(18, 10);
    const atDeadlineRes = acceptOffer(exactDeadlineState, oldOfferId, 'P-C', 'P-C');
    expect(atDeadlineRes.ok).toBe(false);
    expect(atDeadlineRes.errorCode).toBe('OFFER_EXPIRED_AT_DEADLINE');

    // 1 minute before deadline (18:09) would succeed on a fresh clone
    const beforeDeadlineState = structuredClone(state);
    beforeDeadlineState.currentTime = toMinuteTime(18, 9);
    expect(acceptOffer(beforeDeadlineState, oldOfferId, 'P-C', 'P-C').ok).toBe(true);

    // Expire C's old offer (+10m), D declines so seat opens, C re-queues & gets a NEW offer
    state = advanceClock(state, 10, 'S-1').state; // 18:10: C expired, D offered
    const dOfferId = getActiveMainRegistration(state, 'P-D')!.offerId!;
    state = declineOffer(state, dOfferId, 'P-D', 'P-D').state; // seat free
    // Fill seat with F, then B cancels later, OR let's make C re-queue behind F:
    // Actually right now 1 seat is free (B confirmed, cap 2). Let's make F confirm, then C waitlists, then F cancels -> C gets NEW offer!
    state = applyMainTrack(state, 'P-F', 'onsite_general', 'P-F').state; // F confirmed
    state = applyMainTrack(state, 'P-C', 'onsite_general', 'P-C').state; // C re-queues at tail
    expect(getActiveMainRegistration(state, 'P-C')?.status).toBe('waitlisted');
    state = cancelMainRegistration(state, 'P-F', 'P-F').state; // C gets NEW offer!

    const newOfferId = getActiveMainRegistration(state, 'P-C')!.offerId!;
    expect(newOfferId).not.toBe(oldOfferId);

    // Trying to accept using OLD offerId must fail even though C now has a NEW pending offer!
    const oldNotifAccept = acceptOffer(state, oldOfferId, 'P-C', 'P-C');
    expect(oldNotifAccept.ok).toBe(false);
    expect(oldNotifAccept.errorCode).toBe('STALE_OFFER_SUPERSEDED');

    // Accepting with the NEW offerId succeeds
    const newNotifAccept = acceptOffer(state, newOfferId, 'P-C', 'P-C');
    expect(newNotifAccept.ok).toBe(true);
  });

  it('30分進めた場合の連続繰り上げと発生時刻順の反映（期限切れ連鎖 & 募集締切）', () => {
    let state = createDemo90State();
    // Add F and G to onsite waitlist behind C and D
    state = applyMainTrack(state, 'P-F', 'onsite_general', 'P-F').state;
    state = applyMainTrack(state, 'P-G', 'onsite_general', 'P-G').state;
    // A cancels at 18:00 -> C offered (expires 18:10)
    state = cancelMainRegistration(state, 'P-A', 'P-A').state;

    // Advance +30 min (18:00 -> 18:30):
    // 18:10: C expires -> D offered (expires 18:20)
    // 18:20: D expires -> F offered (expires 18:30)
    // 18:30: F expires -> G offered (expires 18:40)
    const res = advanceClock(state, 30, 'S-1');
    expect(res.ok).toBe(true);
    expect(res.data?.processedEvents).toBe(3);
    state = res.state;
    expect(state.currentTime).toBe(toMinuteTime(18, 30));

    const offerC = state.offers.find((o) => o.participantId === 'P-C')!;
    const offerD = state.offers.find((o) => o.participantId === 'P-D')!;
    const offerF = state.offers.find((o) => o.participantId === 'P-F')!;
    const offerG = state.offers.find((o) => o.participantId === 'P-G')!;

    expect(offerC.status).toBe('expired');
    expect(offerC.respondedAt).toBe(toMinuteTime(18, 10));

    expect(offerD.createdAt).toBe(toMinuteTime(18, 10));
    expect(offerD.status).toBe('expired');
    expect(offerD.respondedAt).toBe(toMinuteTime(18, 20));

    expect(offerF.createdAt).toBe(toMinuteTime(18, 20));
    expect(offerF.status).toBe('expired');
    expect(offerF.respondedAt).toBe(toMinuteTime(18, 30));

    expect(offerG.createdAt).toBe(toMinuteTime(18, 30));
    expect(offerG.expiresAt).toBe(toMinuteTime(18, 40));
    expect(offerG.status).toBe('pending');

    // Advance +30 min (18:30 -> 19:00): G expires at 18:40, then recruitment closes at 19:00
    state = advanceClock(state, 30, 'S-1').state;
    expect(state.registrationClosed).toBe(true);
    expect(state.offers.find((o) => o.id === offerG.id)?.status).toBe('expired');
    expect(getActiveMainRegistration(state, 'P-B')?.status).toBe('confirmed');
  });

  it('満席または待ち列がある枠への参加方法変更は失敗し、元の申込とハンズオンを維持する', () => {
    let state = createDemo90State();

    // E (online confirmed) tries to switch to onsite_general (full + C, D waiting) -> rejected
    const eSwitch = switchParticipationTrack(state, 'P-E', 'onsite_general', 'P-E');
    expect(eSwitch.ok).toBe(false);
    expect(eSwitch.errorCode).toBe('TARGET_HAS_WAITLIST');
    expect(getActiveMainRegistration(state, 'P-E')?.trackId).toBe('online');
    expect(getActiveMainRegistration(state, 'P-E')?.status).toBe('confirmed');

    // Fill online (F confirms online -> online cap 2 now full with E & F)
    state = applyMainTrack(state, 'P-F', 'online', 'P-F').state;
    expect(getTrackMetrics(state, 'online').availableSeats).toBe(0);

    // A (onsite confirmed + Hands-on X confirmed) tries to switch to full online -> rejected & preserves both!
    const aSwitch = switchParticipationTrack(state, 'P-A', 'online', 'P-A');
    expect(aSwitch.ok).toBe(false);
    expect(aSwitch.errorCode).toBe('TARGET_FULL');
    expect(getActiveMainRegistration(state, 'P-A')?.trackId).toBe('onsite_general');
    expect(getActiveMainRegistration(state, 'P-A')?.status).toBe('confirmed');
    expect(getActiveHandsonForTrack(state, 'P-A', 'handson_x')?.status).toBe('confirmed');

    // When online has a seat (F cancels online), A can switch to online -> releases onsite & Hands-on X!
    state = cancelMainRegistration(state, 'P-F', 'P-F').state;
    const aSwitchOk = switchParticipationTrack(state, 'P-A', 'online', 'P-A');
    expect(aSwitchOk.ok).toBe(true);
    state = aSwitchOk.state;
    expect(getActiveMainRegistration(state, 'P-A')?.trackId).toBe('online');
    expect(getActiveHandsonForTrack(state, 'P-A', 'handson_x')).toBeUndefined();
    expect(getActiveMainRegistration(state, 'P-C')?.status).toBe('offered');
  });

  it('片方のハンズオン確定により、もう片方の取り置き・待ちを自動解放し次の人へ案内する', () => {
    let state = createDemo90State();
    // Increase onsite_general cap to 4 so F & G can also be onsite confirmed
    state = updateTrackCapacity(state, 'onsite_general', 4, 'S-1').state;
    // Note: C and D got promoted; let's have C & D accept so C, D are onsite confirmed!
    const cOff = getActiveMainRegistration(state, 'P-C')!.offerId!;
    const dOff = getActiveMainRegistration(state, 'P-D')!.offerId!;
    state = acceptOffer(state, cOff, 'P-C', 'P-C').state;
    state = acceptOffer(state, dOff, 'P-D', 'P-D').state;

    // Hands-on X has A confirmed (cap 1); Hands-on Y has B confirmed (cap 1).
    // C waitlists on BOTH X and Y; D waitlists on Y behind C.
    state = applyHandson(state, 'P-C', 'handson_x', 'P-C').state;
    state = applyHandson(state, 'P-C', 'handson_y', 'P-C').state;
    state = applyHandson(state, 'P-D', 'handson_y', 'P-D').state;

    // A cancels Hands-on X only -> C gets offered on X
    state = cancelHandsonRegistration(state, 'P-A', 'handson_x', 'P-A').state;
    // B cancels Hands-on Y only -> C ALSO gets offered on Y!
    state = cancelHandsonRegistration(state, 'P-B', 'handson_y', 'P-B').state;

    const cOfferX = getActiveHandsonForTrack(state, 'P-C', 'handson_x')!.offerId!;
    const cOfferY = getActiveHandsonForTrack(state, 'P-C', 'handson_y')!.offerId!;
    expect(cOfferX).toBeTruthy();
    expect(cOfferY).toBeTruthy();

    // C accepts Hands-on X -> C's offer on Y is auto-released -> D gets promoted on Y!
    const acceptX = acceptOffer(state, cOfferX, 'P-C', 'P-C');
    expect(acceptX.ok).toBe(true);
    state = acceptX.state;

    expect(getActiveHandsonForTrack(state, 'P-C', 'handson_x')?.status).toBe('confirmed');
    expect(getActiveHandsonForTrack(state, 'P-C', 'handson_y')).toBeUndefined();
    expect(state.offers.find((o) => o.id === cOfferY)?.status).toBe('released_by_other_handson');
    expect(getActiveHandsonForTrack(state, 'P-D', 'handson_y')?.status).toBe('offered');
  });

  it('古い抽選プレビューを拒否し、公開後は冪等かつ抽選順位順の繰り上げを維持する', () => {
    let state = createLotteryPresetState();

    // Deterministic preview: same inputs produce identical results
    const p1 = buildLotteryPreview(state, 'seed-42');
    const p2 = buildLotteryPreview(state, 'seed-42');
    expect(p1.entries).toEqual(p2.entries);

    // Save preview into state
    const prevRes = previewLottery(state, 'seed-42', 'S-1');
    expect(prevRes.ok).toBe(true);
    state = prevRes.state;
    const savedPreview = prevRes.data!;

    // 1) Applicant changes (G applies) -> old preview rejected
    const withNewApplicant = applyMainTrack(state, 'P-G', 'onsite_general', 'P-G').state;
    const staleByApplicant = publishLottery(withNewApplicant, savedPreview, 'S-1');
    expect(staleByApplicant.ok).toBe(false);
    expect(staleByApplicant.errorCode).toBe('STALE_LOTTERY_PREVIEW');

    // 2) Capacity changes -> old preview rejected
    const withNewCap = updateTrackCapacity(state, 'onsite_general', 3, 'S-1').state;
    const staleByCap = publishLottery(withNewCap, savedPreview, 'S-1');
    expect(staleByCap.ok).toBe(false);
    expect(staleByCap.errorCode).toBe('STALE_LOTTERY_PREVIEW');

    // 3) Seed changes -> old preview rejected
    const withNewSeed = previewLottery(state, 'seed-99', 'S-1').state;
    const staleBySeed = publishLottery(withNewSeed, savedPreview, 'S-1');
    expect(staleBySeed.ok).toBe(false);
    expect(staleBySeed.errorCode).toBe('STALE_LOTTERY_PREVIEW');

    // Publish valid preview
    const pub1 = publishLottery(state, savedPreview, 'S-1');
    expect(pub1.ok).toBe(true);
    expect(pub1.data?.alreadyPublished).toBe(false);
    state = pub1.state;
    const notifCountAfterFirst = state.notifications.length;

    // Repeated publish is idempotent and does NOT duplicate notifications
    const pub2 = publishLottery(state, savedPreview, 'S-1');
    expect(pub2.ok).toBe(true);
    expect(pub2.data?.alreadyPublished).toBe(true);
    expect(pub2.state.notifications.length).toBe(notifCountAfterFirst);

    // Transfer 1 unused staff seat to general -> promotes exact 1st lottery loser!
    const firstLoserId = savedPreview.entries.find((e) => e.outcome === 'waitlist')!.participantId;
    const transferRes = transferStaffQuotaToGeneral(state, 1, 'S-1');
    expect(transferRes.ok).toBe(true);
    state = transferRes.state;
    expect(getActiveMainRegistration(state, firstLoserId)?.status).toBe('offered');
  });

  it('古い開催変更プレビューは人数が同じでも対象者が入れ替わっていれば拒否し、確定後はオンライン枠を自動消費しない', () => {
    let state = createDemo90State();
    const initialPreview = buildOnlineOnlyImpactPreview(state);
    expect(initialPreview.onsiteConfirmedIds).toEqual(['P-A', 'P-B']);

    // Swap onsite confirmed member while keeping confirmed count === 2:
    // A cancels -> C gets offered -> C accepts! Now confirmed is ['P-B', 'P-C'] (still 2 people!)
    state = cancelMainRegistration(state, 'P-A', 'P-A').state;
    const cOfferId = getActiveMainRegistration(state, 'P-C')!.offerId!;
    state = acceptOffer(state, cOfferId, 'P-C', 'P-C').state;

    // Confirming with initialPreview MUST fail even though confirmed count is still 2!
    const staleConfirm = confirmSwitchToOnlineOnly(state, initialPreview, '悪天候のため', 'S-1');
    expect(staleConfirm.ok).toBe(false);
    expect(staleConfirm.errorCode).toBe('STALE_EVENT_CHANGE_PREVIEW');
    expect(staleConfirm.data?.diff?.changedCategories.length).toBeGreaterThan(0);

    // Re-confirm with latest preview succeeds
    const latestPreview = staleConfirm.data!.latestPreview!;
    const okConfirm = confirmSwitchToOnlineOnly(state, latestPreview, '悪天候のため', 'S-1');
    expect(okConfirm.ok).toBe(true);
    state = okConfirm.state;

    expect(state.eventFormat).toBe('online_only');
    // Existing online confirmed E is preserved; online capacity NOT auto-consumed!
    expect(getActiveMainRegistration(state, 'P-E')?.status).toBe('confirmed');
    expect(getTrackMetrics(state, 'online').confirmedCount).toBe(1);
    // Former onsite participant B can now apply to online voluntarily before deadline
    const bApplyOnline = applyMainTrack(state, 'P-B', 'online', 'P-B');
    expect(bApplyOnline.ok).toBe(true);
  });

  it('一括受付は5分類を判定し、実行時に最新状態で再判定・再実行しても人数が二重に増えない', () => {
    let state = createCheckinPresetState();
    const input = [
      'ONS-A01', // eligible
      'ONS-B02', // eligible
      'ONS-A01', // duplicate_in_input
      'ONL-E05', // ineligible (online)
      'ONS-999', // unknown
    ].join('\n');

    const preview = previewBulkCheckin(state, input);
    expect(preview.map((r) => r.status)).toEqual([
      'eligible',
      'eligible',
      'duplicate_in_input',
      'ineligible',
      'unknown',
    ]);

    // First execution: checks in A and B
    const run1 = executeBulkCheckin(state, input, 'S-1');
    expect(run1.ok).toBe(true);
    expect(run1.data?.checkedInCount).toBe(2);
    expect(run1.data?.skippedCount).toBe(3);
    state = run1.state;
    expect(getTrackMetrics(state, 'onsite_general').checkedInCount).toBe(2);

    // Re-running exact same input: A and B are now already_checked_in -> 0 checked in!
    const run2 = executeBulkCheckin(state, input, 'S-2');
    expect(run2.ok).toBe(true);
    expect(run2.data?.checkedInCount).toBe(0);
    expect(run2.data?.skippedCount).toBe(5);
    expect(run2.data?.rows[0].status).toBe('already_checked_in');
    expect(run2.data?.rows[1].status).toBe('already_checked_in');
    expect(getTrackMetrics(run2.state, 'onsite_general').checkedInCount).toBe(2);
  });

  it('受付と欠席扱いが競合した場合は欠席を拒否し、当日枠へ別参加者を入れた後の遅刻復活も定員超過で拒否する', () => {
    let state = createCheckinPresetState();
    // Advance +20 min to 19:30 (walkinOpenAt)
    state = advanceClock(state, 20, 'S-1').state;
    const regA = getActiveMainRegistration(state, 'P-A')!;
    const regB = getActiveMainRegistration(state, 'P-B')!;
    const regStaffF = getActiveMainRegistration(state, 'P-F')!;

    // Staff/Speaker F is excluded from no-show release
    expect(createNoShowPreview(state, regStaffF.id).ok).toBe(false);

    // Conflict scenario: Staff 1 opens no-show confirmation for A...
    const snapA = createNoShowPreview(state, regA.id).data!;
    // ...meanwhile Staff 2 checks A in!
    state = checkinByCode(state, regA.code, 'S-2').state;
    // ...Staff 1 confirms no-show -> MUST fail due to conflict!
    const conflictRes = markNoShow(state, snapA, '未到着のため', 'S-1');
    expect(conflictRes.ok).toBe(false);
    expect(conflictRes.errorCode).toBe('CONFLICT_ALREADY_CHECKED_IN');

    // Checked-in participant A cannot self-cancel, but staff can undo with reason
    expect(cancelMainRegistration(state, 'P-A', 'P-A').ok).toBe(false);
    expect(undoCheckin(state, regA.id, '誤受付', 'S-1').ok).toBe(true);

    // No-show B -> walk-in G takes the freed seat -> B arrives late and tries to revive -> REJECTED!
    const snapB = createNoShowPreview(state, regB.id).data!;
    state = markNoShow(state, snapB, '19:30時点で未着', 'S-1').state;
    expect(getEffectiveWalkinSeats(state)).toBe(1);

    const walkinG = assignWalkinParticipant(state, 'P-G', 'S-2');
    expect(walkinG.ok).toBe(true);
    state = walkinG.state;
    expect(getEffectiveWalkinSeats(state)).toBe(0);

    // Late arrival revival of B must be rejected so capacity is not exceeded
    const reviveB = reviveNoShowParticipant(state, regB.id, 'S-1');
    expect(reviveB.ok).toBe(false);
    expect(reviveB.errorCode).toBe('CAPACITY_EXCEEDED_FOR_REVIVAL');
  });

  it('減員超過・招待・同姓同名検索・CSV全件出力・通知既読と回答済みの分離・ハンズオン中止・会場変更冪等性', () => {
    // 1. Over-capacity reduction preserves confirmed & active offer, pauses promotions, allows valid offer accept
    let state = createDemo90State();
    state = cancelMainRegistration(state, 'P-A', 'P-A').state; // B confirmed + C offered = 2 occupied
    const cOfferId = getActiveMainRegistration(state, 'P-C')!.offerId!;
    state = updateTrackCapacity(state, 'onsite_general', 1, 'S-1').state; // capacity 1 < occupied 2 -> overage 1
    expect(getTrackMetrics(state, 'onsite_general').overageCount).toBe(1);
    expect(getTrackMetrics(state, 'onsite_general').availableSeats).toBe(0);
    // Valid offer C can still be accepted even while over capacity!
    expect(acceptOffer(state, cOfferId, 'P-C', 'P-C').ok).toBe(true);

    // 2. Notification readAt and respondedAt are independent
    const cPromoNotif = state.notifications.find((n) => n.offerId === cOfferId)!;
    state = markNotificationRead(state, cPromoNotif.id).state;
    const afterRead = state.notifications.find((n) => n.id === cPromoNotif.id)!;
    expect(afterRead.readAt).not.toBeNull();
    expect(afterRead.respondedAt).toBeNull();

    // 3. Single active main registration invariant with staff invitation
    expect(sendStaffInvitation(state, 'P-B', 20, 'S-1').ok).toBe(false); // B already confirmed onsite
    const invF = sendStaffInvitation(state, 'P-F', 20, 'S-1');
    expect(invF.ok).toBe(true);
    state = invF.state;
    expect(applyMainTrack(state, 'P-F', 'online', 'P-F').ok).toBe(false); // F holds invitation!

    // 4. Hands-on cancellation notifies participants and preserves main registration
    const hsCancel = cancelHandsonSession(state, 'handson_y', '機材故障', 'S-1');
    expect(hsCancel.ok).toBe(true);
    state = hsCancel.state;
    expect(state.tracks.handson_y.cancelled).toBe(true);
    expect(getActiveMainRegistration(state, 'P-B')?.status).toBe('confirmed');

    // 5. Venue announcement publish idempotency
    state = updateVenueDraft(state, '新会場 5F', '架空住所5F', '5Fへ移動します').state;
    const vPrev = previewVenueAnnouncement(state);
    const vPub1 = publishVenueAnnouncement(state, vPrev.contentHash, 'S-1');
    expect(vPub1.ok).toBe(true);
    expect(vPub1.data?.alreadyPublished).toBe(false);
    const count1 = vPub1.state.notifications.length;
    const vPub2 = publishVenueAnnouncement(vPub1.state, vPrev.contentHash, 'S-1');
    expect(vPub2.ok).toBe(true);
    expect(vPub2.data?.alreadyPublished).toBe(true);
    expect(vPub2.state.notifications.length).toBe(count1);

    // 6. Mode switch allowed before open, locked after open
    const beforeOpen = createBeforeOpenState();
    expect(setOnsiteGeneralMode(beforeOpen, 'lottery', 'S-1').ok).toBe(true);
    expect(setOnsiteGeneralMode(createDemo90State(), 'lottery', 'S-1').ok).toBe(false);

    // 7. Same-name disambiguation & unfiltered CSV export
    const checkinState = createCheckinPresetState();
    const search = searchOnsiteConfirmed(checkinState, '佐藤 健太');
    expect(search.items.length).toBe(2);
    expect(search.ambiguousNames).toEqual(['佐藤 健太']);

    const csv = exportOnsiteConfirmedCsv(checkinState);
    // Header + 4 onsite confirmed (A, B, D, F) regardless of search query
    expect(csv.split('\n').length).toBe(5);
    expect(csv).toContain('ONS-A01');
    expect(csv).toContain('ONS-B02');
    expect(csv).toContain('ONS-D03');
    expect(csv).toContain('STF-F04');
    expect(csv).not.toContain('ONL-E05');
  });
});
