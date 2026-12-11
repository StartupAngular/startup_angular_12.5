import { CommonModule } from '@angular/common';
import { Component, computed, effect, inject, input, signal } from '@angular/core';
import {
  ActionResult,
  EventState,
  formatMinuteTime,
} from '../../domain/engine';
import { ActionFeedback, MeetupStore } from '../../state/meetup.store';
import { ParticipantViewComponent } from '../participant-view/participant-view.component';
import { StaffViewComponent } from '../staff-view/staff-view.component';

@Component({
  selector: 'app-actor-panel',
  standalone: true,
  imports: [CommonModule, ParticipantViewComponent, StaffViewComponent],
  template: `
    <div class="actor-panel" [class.panel-frozen]="frozenSnapshot() !== null">
      <!-- Panel Header: Actor Switcher + Stale Freeze Toggle -->
      <div class="panel-header">
        <div class="row-between">
          <div class="row">
            <span class="badge badge-neutral">{{ panelLabel() }}</span>
            <strong class="actor-title">{{ selectedActor().displayName }}</strong>
          </div>

          <div class="row">
            @if (frozenSnapshot(); as snap) {
              <span class="badge badge-warn mono">
                固定中: v{{ snap.version }} ({{ formatTime(snap.currentTime) }})
              </span>
              <button
                type="button"
                class="btn btn-sm btn-primary"
                (click)="unfreeze()"
              >
                最新へ同期 (v{{ store.state().version }})
              </button>
            } @else {
              <button
                type="button"
                class="btn btn-sm"
                (click)="freezeNow()"
                title="現在の表示を固定し、時刻進行や別パネル操作のあとに古い画面からの操作を再現できます"
              >
                古い画面として固定（競合テスト用）
              </button>
            }
          </div>
        </div>

        <!-- Quick Actor Switcher Pills -->
        <div class="actor-pills" role="group" aria-label="操作する人の切替">
          @for (actor of store.actors(); track actor.id) {
            <button
              type="button"
              class="pill"
              [class.pill-staff]="actor.role === 'staff'"
              [class.pill-active]="selectedActorId() === actor.id"
              (click)="selectActor(actor.id)"
            >
              <span>{{ actor.shortLabel }}</span>
              @if (actor.role === 'participant' && hasPendingOffer(actor.id)) {
                <span class="dot dot-warn" title="回答待ちの案内あり"></span>
              } @else if (actor.role === 'participant' && hasUnreadNotification(actor.id)) {
                <span class="dot dot-info" title="未読通知あり"></span>
              }
            </button>
          }
        </div>
      </div>

      @if (frozenSnapshot(); as snap) {
        <div class="alert alert-warn" style="margin: 10px 14px 0;">
          <strong>
            古い画面スナップショットを表示中（state v{{ snap.version }} / {{ formatTime(snap.currentTime) }} → 最新は v{{ store.state().version }} / {{ formatTime(store.state().currentTime) }}）
          </strong>
          <span class="small">
            このパネルから承諾・開催変更・欠席扱いなどを確定すると、最新状態と照合して競合・変更内容を検出します。
          </span>
        </div>
      }

      @if (panelFeedback(); as fb) {
        <div
          class="alert"
          style="margin: 10px 14px 0;"
          [class.alert-success]="fb.ok"
          [class.alert-danger]="!fb.ok"
        >
          <div class="row-between">
            <span><strong>{{ fb.ok ? '完了:' : '操作を拒否しました:' }}</strong> {{ fb.message }}</span>
            <button
              type="button"
              class="btn btn-sm btn-ghost"
              (click)="panelFeedback.set(null)"
            >
              ✕
            </button>
          </div>
          @if (store.showCodeRefs()) {
            <div><span class="code-ref">{{ fb.sourceRef }}</span></div>
          }
        </div>
      }

      <!-- Panel Body -->
      <div class="panel-body">
        @if (selectedActor().role === 'staff') {
          <app-staff-view
            [viewState]="effectiveState()"
            [staffId]="selectedActor().id"
            (actionCompleted)="onActionCompleted($event)"
          />
        } @else {
          <app-participant-view
            [viewState]="effectiveState()"
            [participantId]="selectedActor().id"
            (actionCompleted)="onActionCompleted($event)"
          />
        }
      </div>
    </div>
  `,
  styles: `
    .actor-panel {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      box-shadow: var(--shadow);
      overflow: hidden;
      display: flex;
      flex-direction: column;
    }

    .panel-frozen {
      border: 2px solid #d97706;
    }

    .panel-header {
      padding: 12px 14px;
      background: #f8fafc;
      border-bottom: 1px solid var(--border);
      display: flex;
      flex-direction: column;
      gap: 10px;
    }

    .actor-title {
      font-size: 15px;
    }

    .actor-pills {
      display: flex;
      flex-wrap: wrap;
      gap: 5px;
    }

    .pill {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 4px 10px;
      border-radius: 999px;
      border: 1px solid var(--border-strong);
      background: #fff;
      font-size: 12px;
      font-weight: 700;
      color: var(--text-muted);
    }

    .pill:hover {
      background: #f1f5f9;
      color: var(--text);
    }

    .pill-staff {
      border-color: #c4b5fd;
      color: #5b21b6;
      background: #f5f3ff;
    }

    .pill-active {
      background: var(--primary) !important;
      border-color: var(--primary) !important;
      color: #fff !important;
    }

    .dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      display: inline-block;
    }

    .dot-warn {
      background: #f59e0b;
    }

    .dot-info {
      background: #3b82f6;
    }

    .panel-body {
      padding: 14px;
    }
  `,
})
export class ActorPanelComponent {
  readonly store = inject(MeetupStore);

  readonly panelLabel = input<string>('操作パネル');
  readonly initialActorId = input<string>('P-A');

  readonly selectedActorId = signal<string>('P-A');
  readonly frozenSnapshot = signal<EventState | null>(null);
  readonly panelFeedback = signal<ActionFeedback | null>(null);
  readonly formatTime = formatMinuteTime;

  private initialized = false;

  constructor() {
    effect(() => {
      const initId = this.initialActorId();
      if (!this.initialized) {
        this.initialized = true;
        this.selectedActorId.set(initId);
      }
    });
  }

  readonly effectiveState = computed<EventState>(
    () => this.frozenSnapshot() ?? this.store.state(),
  );

  readonly selectedActor = computed(() => {
    const id = this.selectedActorId();
    const list = this.store.actors();
    return list.find((a) => a.id === id) ?? list[0];
  });

  selectActor(actorId: string): void {
    this.selectedActorId.set(actorId);
    this.panelFeedback.set(null);
  }

  freezeNow(): void {
    this.frozenSnapshot.set(structuredClone(this.store.state()));
  }

  unfreeze(): void {
    this.frozenSnapshot.set(null);
  }

  hasPendingOffer(participantId: string): boolean {
    return this.store
      .state()
      .offers.some((o) => o.participantId === participantId && o.status === 'pending');
  }

  hasUnreadNotification(participantId: string): boolean {
    return this.store
      .state()
      .notifications.some((n) => n.participantId === participantId && n.readAt === null);
  }

  onActionCompleted(result: ActionResult<unknown>): void {
    this.panelFeedback.set({
      ok: result.ok,
      message: result.message,
      sourceRef: result.sourceRef,
      errorCode: result.errorCode,
      timestamp: Date.now(),
    });
  }
}
