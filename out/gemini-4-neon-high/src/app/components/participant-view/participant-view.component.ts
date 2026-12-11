import { CommonModule } from '@angular/common';
import { Component, computed, inject, input, output } from '@angular/core';
import {
  ActionResult,
  AppNotification,
  EventState,
  HandsonTrackId,
  Registration,
  SeatOffer,
  formatMinuteTime,
  getActiveHandsonForTrack,
  getActiveMainRegistration,
  getOrderedWaitlist,
  getPhaseCapabilities,
  getTrackLabel,
  getTrackMetrics,
  isOnsiteConfirmed,
  isOnsiteMainTrack,
  statusJa,
} from '../../domain/engine';
import { MeetupStore } from '../../state/meetup.store';

@Component({
  selector: 'app-participant-view',
  standalone: true,
  imports: [CommonModule],
  template: `
    <div class="stack-md">
      <!-- Event Format & Latest Venue Announcement Banner -->
      @if (viewState().eventFormat === 'online_only') {
        <div class="alert alert-danger">
          <strong>【開催変更】現地開催は取りやめとなり、オンラインのみ開催に変更されました</strong>
          <span>理由: {{ viewState().onlineOnlyReason }}</span>
          <span class="small">
            既存のオンライン申込は維持されます。現地枠だった方で募集締切前の場合は、ご自身でオンライン枠へ申し込めます（自動振替は行いません）。
          </span>
        </div>
      }

      @if (latestAnnouncement(); as ann) {
        <div class="alert alert-info">
          <div class="row-between">
            <strong>【会場変更のお知らせ】{{ ann.venueName }}</strong>
            <span class="small mono">{{ formatTime(ann.publishedAt) }} 公開</span>
          </div>
          <span>{{ ann.message }}</span>
          @if (ann.venueAddress) {
            <span class="small muted">住所: {{ ann.venueAddress }}</span>
          }
        </div>
      }

      <!-- Main Event Registration Status Card -->
      <section class="card stack-sm">
        <div class="card-header">
          <div class="row">
            <h2 class="card-title">イベント本体の申込状況</h2>
            @if (store.showCodeRefs()) {
              <span class="code-ref">domain/registration.ts</span>
            }
          </div>
          <span class="small muted">1人1ルート制限（現地・オンライン・招待の重複不可）</span>
        </div>

        @if (activeMain(); as reg) {
          <div class="status-box">
            <div class="row-between">
              <div class="row">
                <span class="badge" [ngClass]="statusBadgeClass(reg.status)">
                  {{ statusLabel(reg.status) }}
                </span>
                <strong>{{ trackLabel(reg.trackId) }}</strong>
                <span class="mono badge badge-neutral">{{ reg.code }}</span>
                @if (reg.checkinStatus === 'checked_in') {
                  <span class="badge badge-success">
                    受付済み（{{ formatTime(reg.checkedInAt ?? 0) }}）
                  </span>
                }
              </div>
              @if (reg.status === 'waitlisted') {
                <span class="badge badge-warn">
                  現在の待ち順位: {{ waitlistPosition(reg) }}位
                  @if (reg.lotteryRank) {
                    （抽選順位 {{ reg.lotteryRank }}位）
                  }
                </span>
              }
            </div>

            @if ((reg.status === 'offered' || reg.status === 'invited') && activeMainOffer(); as offer) {
              <div class="offer-callout">
                <div class="stack-sm">
                  <div class="row">
                    <strong>
                      {{ offer.kind === 'staff_invitation' ? '登壇者・スタッフ招待' : '繰り上げ案内' }}
                      （<span class="mono">{{ offer.id }}</span>）
                    </strong>
                    <span class="badge badge-warn">
                      回答期限: {{ formatTime(offer.expiresAt) }} 未満（期限ちょうどは不可）
                    </span>
                  </div>
                  <div class="row">
                    <button
                      type="button"
                      class="btn btn-sm btn-success"
                      (click)="onAcceptOffer(offer.id)"
                    >
                      この案内（{{ offer.id }}）を承諾する
                    </button>
                    <button
                      type="button"
                      class="btn btn-sm btn-danger"
                      (click)="onDeclineOffer(offer.id)"
                    >
                      辞退する
                    </button>
                  </div>
                </div>
              </div>
            }

            <div class="row" style="margin-top: 8px;">
              @if (reg.status === 'confirmed' && isOnsiteTrack(reg.trackId)) {
                <button
                  type="button"
                  class="btn btn-sm btn-primary"
                  [disabled]="!caps().canApplyOrSwitch"
                  (click)="onSwitchTrack('online')"
                >
                  オンライン枠へ参加方法を変更（残 {{ onlineMetrics().availableSeats }}）
                </button>
              }
              @if (reg.status === 'confirmed' && reg.trackId === 'online' && viewState().eventFormat !== 'online_only') {
                <button
                  type="button"
                  class="btn btn-sm btn-primary"
                  [disabled]="!caps().canApplyOrSwitch"
                  (click)="onSwitchTrack('onsite_general')"
                >
                  現地一般枠へ参加方法を変更（残 {{ onsiteGeneralMetrics().availableSeats }} / 待ち {{ onsiteGeneralMetrics().waitlistCount }}）
                </button>
              }

              <button
                type="button"
                class="btn btn-sm btn-danger"
                [disabled]="reg.checkinStatus === 'checked_in'"
                (click)="onCancelMain()"
              >
                申込をキャンセル
              </button>

              @if (reg.checkinStatus === 'checked_in') {
                <span class="small muted">※ 受付済みのため本人からキャンセルできません</span>
              }
            </div>
          </div>
        } @else {
          <div class="empty-box stack-sm">
            <p class="muted">現在、イベント本体の有効な申込はありません。</p>
            <div class="row">
              @if (viewState().eventFormat !== 'online_only') {
                <button
                  type="button"
                  class="btn btn-primary"
                  [disabled]="!caps().canApplyOrSwitch"
                  (click)="onApplyMain('onsite_general')"
                >
                  @if (viewState().tracks.onsite_general.mode === 'lottery' && viewState().lottery.status !== 'published') {
                    現地一般枠（抽選）に応募する
                  } @else {
                    現地一般枠に申し込む（残 {{ onsiteGeneralMetrics().availableSeats }} / 待ち {{ onsiteGeneralMetrics().waitlistCount }}）
                  }
                </button>
              }
              <button
                type="button"
                class="btn btn-primary"
                [disabled]="!caps().canApplyOrSwitch"
                (click)="onApplyMain('online')"
              >
                オンライン枠に申し込む（残 {{ onlineMetrics().availableSeats }} / 待ち {{ onlineMetrics().waitlistCount }}）
              </button>
            </div>
            @if (!caps().canApplyOrSwitch) {
              <p class="small muted">※ 現在は「{{ caps().phaseLabel }}」のため新規申込はできません。</p>
            }
          </div>
        }

        @if (pastMainRegistrations().length > 0) {
          <details class="past-details">
            <summary class="small muted">終了した過去の本体申込（{{ pastMainRegistrations().length }}件）</summary>
            <div class="stack-sm" style="margin-top: 6px;">
              @for (old of pastMainRegistrations(); track old.id) {
                <div class="row small muted">
                  <span class="mono">{{ old.code }}</span>
                  <span>{{ trackLabel(old.trackId) }}</span>
                  <span class="badge badge-neutral">{{ statusLabel(old.status) }}</span>
                  @if (old.noshowReason) {
                    <span>理由: {{ old.noshowReason }}</span>
                  }
                </div>
              }
            </div>
          </details>
        }
      </section>

      <!-- Hands-on X & Y Card -->
      <section class="card stack-sm">
        <div class="card-header">
          <div class="row">
            <h2 class="card-title">同時刻 現地ハンズオン（X・Y）</h2>
            @if (store.showCodeRefs()) {
              <span class="code-ref">domain/handson.ts</span>
            }
          </div>
          <span class="small muted">現地確定者のみ申込可 / 両方待ち・案内可だが確定は片方のみ</span>
        </div>

        <div class="handson-grid">
          @for (trackId of handsonTrackIds; track trackId) {
            @let cfg = viewState().tracks[trackId];
            @let metrics = handsonMetrics()[trackId];
            @let reg = activeHandson(trackId);
            @let offer = activeHandsonOffer(reg);
            <div class="handson-card" [class.handson-cancelled]="cfg.cancelled">
              <div class="row-between">
                <strong>{{ cfg.label }}</strong>
                @if (cfg.cancelled) {
                  <span class="badge badge-danger">中止</span>
                } @else {
                  <span class="small mono">
                    確定 {{ metrics.confirmedCount }} / 定員 {{ metrics.capacity }}
                    @if (metrics.overageCount > 0) {
                      <span class="badge badge-danger">超過 +{{ metrics.overageCount }}</span>
                    }
                    ・待ち {{ metrics.waitlistCount }}
                  </span>
                }
              </div>

              @if (cfg.cancelled) {
                <p class="small muted">中止理由: {{ cfg.cancelledReason }}</p>
              } @else if (reg) {
                <div class="row">
                  <span class="badge" [ngClass]="statusBadgeClass(reg.status)">
                    {{ statusLabel(reg.status) }}
                  </span>
                  <span class="mono small">{{ reg.code }}</span>
                  @if (reg.status === 'waitlisted') {
                    <span class="small muted">待ち {{ waitlistPosition(reg) }}位</span>
                  }
                </div>

                @if (reg.status === 'offered' && offer) {
                  <div class="offer-callout small">
                    <div>
                      案内 <span class="mono">{{ offer.id }}</span>（期限 {{ formatTime(offer.expiresAt) }} 未満）
                    </div>
                    <div class="row" style="margin-top: 4px;">
                      <button
                        type="button"
                        class="btn btn-sm btn-success"
                        (click)="onAcceptOffer(offer.id)"
                      >
                        承諾（もう片方は自動解放）
                      </button>
                      <button
                        type="button"
                        class="btn btn-sm btn-danger"
                        (click)="onDeclineOffer(offer.id)"
                      >
                        辞退
                      </button>
                    </div>
                  </div>
                }

                <div class="row">
                  <button
                    type="button"
                    class="btn btn-sm btn-danger"
                    (click)="onCancelHandson(trackId)"
                  >
                    このハンズオンだけキャンセル
                  </button>
                </div>
              } @else {
                <div class="row">
                  <button
                    type="button"
                    class="btn btn-sm btn-primary"
                    [disabled]="!canApplyHandson() || cfg.cancelled"
                    (click)="onApplyHandson(trackId)"
                  >
                    {{ metrics.availableSeats > 0 && metrics.waitlistCount === 0 ? '申し込む（即確定）' : 'キャンセル待ちに登録' }}
                  </button>
                  @if (!onsiteConfirmed()) {
                    <span class="small muted">※ 現地確定者のみ</span>
                  }
                </div>
              }
            </div>
          }
        </div>
      </section>

      <!-- In-App Notifications Card -->
      <section class="card stack-sm">
        <div class="card-header">
          <div class="row">
            <h2 class="card-title">アプリ内通知（{{ notifications().length }}件）</h2>
            @if (store.showCodeRefs()) {
              <span class="code-ref">domain/registration.ts#acceptOffer</span>
            }
          </div>
          <span class="small muted">「既読」と「回答済み」は別管理・古い通知では新しい案内を承諾できません</span>
        </div>

        @if (notifications().length === 0) {
          <p class="muted small">通知はまだありません。</p>
        } @else {
          <div class="stack-sm">
            @for (ntf of notifications(); track ntf.id) {
              @let linkedOffer = offerForNotification(ntf);
              <article class="notif-item" [class.notif-unread]="ntf.readAt === null">
                <div class="row-between">
                  <div class="row">
                    <span class="badge" [ngClass]="notifTypeBadge(ntf.type)">
                      {{ notifTypeLabel(ntf.type) }}
                    </span>
                    <strong>{{ ntf.title }}</strong>
                  </div>
                  <div class="row small">
                    <span class="mono muted">{{ formatTime(ntf.createdAt) }}</span>
                    <span class="badge" [ngClass]="ntf.readAt !== null ? 'badge-neutral' : 'badge-info'">
                      {{ ntf.readAt !== null ? '既読 (' + formatTime(ntf.readAt) + ')' : '未読' }}
                    </span>
                    @if (ntf.offerId) {
                      <span class="badge" [ngClass]="ntf.respondedAt !== null ? 'badge-success' : 'badge-warn'">
                        {{ ntf.respondedAt !== null ? '回答済み (' + formatTime(ntf.respondedAt) + ')' : '未回答' }}
                      </span>
                    }
                  </div>
                </div>

                <p class="small">{{ ntf.body }}</p>

                <div class="row">
                  @if (ntf.readAt === null) {
                    <button
                      type="button"
                      class="btn btn-sm"
                      (click)="onMarkRead(ntf.id)"
                    >
                      既読にする（回答はしない）
                    </button>
                  }

                  @if (ntf.offerId && (ntf.type === 'promotion' || ntf.type === 'invitation')) {
                    @if (linkedOffer && linkedOffer.status === 'pending') {
                      <button
                        type="button"
                        class="btn btn-sm btn-success"
                        (click)="onAcceptOffer(ntf.offerId)"
                      >
                        この通知（{{ ntf.offerId }}）で承諾する
                      </button>
                      <button
                        type="button"
                        class="btn btn-sm btn-danger"
                        (click)="onDeclineOffer(ntf.offerId)"
                      >
                        辞退する
                      </button>
                    } @else {
                      <button
                        type="button"
                        class="btn btn-sm"
                        (click)="onAcceptOffer(ntf.offerId)"
                      >
                        古い通知（{{ ntf.offerId }}）で承諾を試す（拒否テスト）
                      </button>
                      @if (linkedOffer) {
                        <span class="small muted">案内状態: {{ offerStatusJa(linkedOffer.status) }}</span>
                      }
                    }
                  }
                </div>
              </article>
            }
          </div>
        }
      </section>
    </div>
  `,
  styles: `
    .status-box {
      padding: 12px;
      border-radius: var(--radius-sm);
      background: #f8fafc;
      border: 1px solid var(--border);
    }

    .empty-box {
      padding: 12px;
      border-radius: var(--radius-sm);
      background: #f8fafc;
      border: 1px dashed var(--border-strong);
    }

    .offer-callout {
      margin-top: 10px;
      padding: 10px 12px;
      border-radius: var(--radius-sm);
      background: var(--warn-soft);
      border: 1px solid var(--warn-border);
    }

    .handson-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
      gap: 10px;
    }

    .handson-card {
      padding: 12px;
      border-radius: var(--radius-sm);
      border: 1px solid var(--border);
      background: #f8fafc;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }

    .handson-cancelled {
      background: #fff1f2;
      border-color: var(--danger-border);
    }

    .notif-item {
      padding: 10px 12px;
      border-radius: var(--radius-sm);
      border: 1px solid var(--border);
      background: #fff;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }

    .notif-unread {
      border-left: 4px solid var(--primary);
      background: #f8fbff;
    }

    .past-details {
      margin-top: 6px;
    }
  `,
})
export class ParticipantViewComponent {
  readonly store = inject(MeetupStore);

  readonly viewState = input.required<EventState>();
  readonly participantId = input.required<string>();
  readonly actionCompleted = output<ActionResult<unknown>>();

  readonly handsonTrackIds: readonly HandsonTrackId[] = ['handson_x', 'handson_y'];
  readonly formatTime = formatMinuteTime;
  readonly statusLabel = statusJa;

  readonly caps = computed(() => getPhaseCapabilities(this.viewState()));
  readonly activeMain = computed(() =>
    getActiveMainRegistration(this.viewState(), this.participantId()),
  );
  readonly onsiteConfirmed = computed(() =>
    isOnsiteConfirmed(this.viewState(), this.participantId()),
  );
  readonly onsiteGeneralMetrics = computed(() =>
    getTrackMetrics(this.viewState(), 'onsite_general'),
  );
  readonly onlineMetrics = computed(() => getTrackMetrics(this.viewState(), 'online'));
  readonly handsonMetrics = computed(() => ({
    handson_x: getTrackMetrics(this.viewState(), 'handson_x'),
    handson_y: getTrackMetrics(this.viewState(), 'handson_y'),
  }));

  readonly activeMainOffer = computed<SeatOffer | undefined>(() => {
    const reg = this.activeMain();
    if (!reg?.offerId) return undefined;
    return this.viewState().offers.find((o) => o.id === reg.offerId);
  });

  readonly pastMainRegistrations = computed(() =>
    this.viewState()
      .registrations.filter(
        (r) =>
          r.participantId === this.participantId() &&
          (r.trackId === 'onsite_general' || r.trackId === 'onsite_staff' || r.trackId === 'online') &&
          r.id !== this.activeMain()?.id,
      )
      .sort((a, b) => b.seq - a.seq),
  );

  readonly notifications = computed(() =>
    this.viewState().notifications.filter((n) => n.participantId === this.participantId()),
  );

  readonly latestAnnouncement = computed(
    () => this.viewState().publishedAnnouncements[0] ?? null,
  );

  canApplyHandson(): boolean {
    return (
      this.caps().canApplyOrSwitch &&
      this.viewState().eventFormat !== 'online_only' &&
      this.onsiteConfirmed()
    );
  }

  activeHandson(trackId: HandsonTrackId): Registration | undefined {
    return getActiveHandsonForTrack(this.viewState(), this.participantId(), trackId);
  }

  activeHandsonOffer(reg: Registration | undefined): SeatOffer | undefined {
    if (!reg?.offerId) return undefined;
    return this.viewState().offers.find((o) => o.id === reg.offerId);
  }

  offerForNotification(ntf: AppNotification): SeatOffer | undefined {
    if (!ntf.offerId) return undefined;
    return this.viewState().offers.find((o) => o.id === ntf.offerId);
  }

  waitlistPosition(reg: Registration): number {
    const list = getOrderedWaitlist(this.viewState(), reg.trackId);
    const idx = list.findIndex((r) => r.id === reg.id);
    return idx >= 0 ? idx + 1 : 0;
  }

  trackLabel(trackId: Registration['trackId']): string {
    return getTrackLabel(this.viewState(), trackId);
  }

  isOnsiteTrack(trackId: Registration['trackId']): boolean {
    return isOnsiteMainTrack(trackId);
  }

  onApplyMain(trackId: 'onsite_general' | 'online'): void {
    const res = this.store.applyMain(this.participantId(), trackId, this.participantId());
    this.actionCompleted.emit(res);
  }

  onCancelMain(): void {
    const res = this.store.cancelMain(this.participantId(), this.participantId());
    this.actionCompleted.emit(res);
  }

  onSwitchTrack(target: 'onsite_general' | 'online'): void {
    const res = this.store.switchTrack(this.participantId(), target, this.participantId());
    this.actionCompleted.emit(res);
  }

  onAcceptOffer(offerId: string): void {
    const res = this.store.acceptOfferById(offerId, this.participantId(), this.participantId());
    this.actionCompleted.emit(res);
  }

  onDeclineOffer(offerId: string): void {
    const res = this.store.declineOfferById(offerId, this.participantId(), this.participantId());
    this.actionCompleted.emit(res);
  }

  onApplyHandson(trackId: HandsonTrackId): void {
    const res = this.store.applyHandsonTrack(this.participantId(), trackId, this.participantId());
    this.actionCompleted.emit(res);
  }

  onCancelHandson(trackId: HandsonTrackId): void {
    const res = this.store.cancelHandsonTrack(this.participantId(), trackId, this.participantId());
    this.actionCompleted.emit(res);
  }

  onMarkRead(notificationId: string): void {
    const res = this.store.markRead(notificationId);
    this.actionCompleted.emit(res);
  }

  statusBadgeClass(status: Registration['status']): string {
    switch (status) {
      case 'confirmed':
        return 'badge-success';
      case 'waitlisted':
      case 'lottery_applied':
        return 'badge-info';
      case 'offered':
      case 'invited':
        return 'badge-warn';
      default:
        return 'badge-danger';
    }
  }

  notifTypeBadge(type: AppNotification['type']): string {
    switch (type) {
      case 'confirmed':
        return 'badge-success';
      case 'promotion':
      case 'invitation':
        return 'badge-warn';
      case 'lottery_result':
      case 'venue_change':
        return 'badge-info';
      case 'expired':
      case 'cancellation':
        return 'badge-danger';
    }
  }

  notifTypeLabel(type: AppNotification['type']): string {
    switch (type) {
      case 'confirmed':
        return '確定';
      case 'lottery_result':
        return '抽選結果';
      case 'invitation':
        return '招待';
      case 'promotion':
        return '繰り上げ';
      case 'expired':
        return '期限切れ';
      case 'venue_change':
        return '会場変更';
      case 'cancellation':
        return '中止・変更';
    }
  }

  offerStatusJa(status: SeatOffer['status']): string {
    const map: Record<SeatOffer['status'], string> = {
      pending: '回答待ち',
      accepted: '承諾済み',
      declined: '辞退済み',
      expired: '期限切れ',
      closed_at_deadline: '募集締切終了',
      cancelled_by_event_change: '開催変更終了',
      cancelled_by_session_cancel: 'セッション中止終了',
      released_by_other_handson: '別ハンズオン確定解放',
      released_by_onsite_leave: '現地離脱解放',
    };
    return map[status];
  }
}
