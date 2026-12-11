import { CommonModule } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { PresetId, formatMinuteTime } from '../../domain/engine';
import { MeetupStore } from '../../state/meetup.store';

@Component({
  selector: 'app-topbar',
  standalone: true,
  imports: [CommonModule],
  template: `
    <header class="topbar">
      <div class="topbar-main">
        <div class="brand">
          <div class="row">
            <h1 class="event-title">{{ state().eventTitle }}</h1>
            @if (state().eventFormat === 'online_only') {
              <span class="badge badge-danger">オンラインのみ開催</span>
            } @else {
              <span class="badge badge-info">現地＋オンライン開催</span>
            }
            <span class="badge badge-purple">{{ capabilities().phaseLabel }}</span>
          </div>
          <div class="meta-line small muted">
            <span>{{ state().eventDateLabel }}</span>
            <span>|</span>
            <span>会場: <strong>{{ state().venueName }}</strong></span>
            <span>|</span>
            <span class="mono">state v{{ state().version }}</span>
          </div>
        </div>

        <div class="clock-box">
          <div class="clock-readout">
            <span class="clock-label">デモ時刻</span>
            <span class="clock-time mono">{{ formatTime(state().currentTime) }}</span>
          </div>
          <div class="clock-actions">
            <button type="button" class="btn btn-sm btn-primary" (click)="advance(1)">+1分</button>
            <button type="button" class="btn btn-sm btn-primary" (click)="advance(10)">+10分</button>
            <button type="button" class="btn btn-sm btn-primary" (click)="advance(30)">+30分</button>
          </div>
          @if (store.showCodeRefs()) {
            <span class="code-ref">domain/clock.ts#advanceClock</span>
          }
        </div>
      </div>

      <!-- Schedule & Live Capabilities Strip -->
      <div class="schedule-strip">
        <div class="milestones">
          <span
            class="milestone"
            [class.reached]="state().currentTime >= state().schedule.registrationOpenAt"
          >
            募集開始 <strong class="mono">{{ formatTime(state().schedule.registrationOpenAt) }}</strong>
          </span>
          <span class="arrow">→</span>
          <span
            class="milestone"
            [class.reached]="state().currentTime >= state().schedule.registrationCloseAt"
          >
            募集締切 <strong class="mono">{{ formatTime(state().schedule.registrationCloseAt) }}</strong>
          </span>
          <span class="arrow">→</span>
          <span
            class="milestone"
            [class.reached]="state().currentTime >= state().schedule.checkinOpenAt"
          >
            受付開始 <strong class="mono">{{ formatTime(state().schedule.checkinOpenAt) }}</strong>
          </span>
          <span class="arrow">→</span>
          <span
            class="milestone"
            [class.reached]="state().currentTime >= state().schedule.walkinOpenAt"
          >
            当日枠開放 <strong class="mono">{{ formatTime(state().schedule.walkinOpenAt) }}</strong>
          </span>
        </div>

        <div class="cap-summaries">
          <div class="cap-item">
            <span class="badge badge-info">募集</span>
            <span>{{ capabilities().recruitmentSummary }}</span>
          </div>
          <div class="cap-item">
            <span class="badge badge-success">受付</span>
            <span>{{ capabilities().checkinSummary }}</span>
          </div>
        </div>
      </div>

      <!-- Controls Strip: Presets, Dual-Panel, Code Refs, 90s Demo Guide -->
      <div class="controls-strip">
        <div class="row">
          <span class="small muted"><strong>初期データ切替:</strong></span>
          <button
            type="button"
            class="btn btn-sm"
            [class.btn-primary]="state().presetId === 'demo90' && state().currentTime >= state().schedule.registrationOpenAt"
            (click)="loadPreset('demo90')"
          >
            初期状態（90秒デモ / 18:00）
          </button>
          <button
            type="button"
            class="btn btn-sm"
            [class.btn-primary]="state().presetId === 'lottery'"
            (click)="loadPreset('lottery')"
          >
            抽選プレビュー用（18:00）
          </button>
          <button
            type="button"
            class="btn btn-sm"
            [class.btn-primary]="state().presetId === 'checkin'"
            (click)="loadPreset('checkin')"
          >
            受付開始後（19:10・スタッフ2人用）
          </button>
          <button
            type="button"
            class="btn btn-sm"
            (click)="store.resetToBeforeOpen()"
          >
            募集開始前（17:20）
          </button>
        </div>

        <div class="row">
          <button
            type="button"
            class="btn btn-sm"
            [class.btn-warn]="store.dualPanelMode()"
            (click)="toggleDualPanel()"
          >
            {{ store.dualPanelMode() ? '2パネル同時操作: ON' : '2パネル同時操作（競合テスト）' }}
          </button>
          <button
            type="button"
            class="btn btn-sm"
            [class.btn-info-active]="store.showCodeRefs()"
            (click)="toggleCodeRefs()"
          >
            コード参照: {{ store.showCodeRefs() ? 'ON' : 'OFF' }}
          </button>
          <button
            type="button"
            class="btn btn-sm btn-ghost"
            (click)="showDemoGuide.set(!showDemoGuide())"
          >
            {{ showDemoGuide() ? '90秒デモ手順を隠す' : '90秒デモ手順' }}
          </button>
        </div>
      </div>

      @if (showDemoGuide()) {
        <div class="demo-guide">
          <strong>90秒デモ手順（初期状態 18:00 から）:</strong>
          <span>① <strong>参加者A</strong>に切替 → 現地一般枠をキャンセル（Cに18:10期限の案内が発行・ハンズオンX解放）</span>
          <span>② 上部の <strong>+10分</strong> を押す（18:10到達 → Cの案内期限切れ → Dに18:20期限の案内発行）</span>
          <span>③ <strong>参加者C</strong>の古い通知で「古い通知で承諾を試す」を押す（拒否を確認）</span>
          <span>④ <strong>参加者D</strong>に切替 → 新しい案内を「承諾する」で確定！</span>
        </div>
      }

      @if (feedback(); as fb) {
        <div class="global-toast" [class.toast-ok]="fb.ok" [class.toast-err]="!fb.ok">
          <div class="row">
            <strong>{{ fb.ok ? '実行結果:' : '操作ブロック:' }}</strong>
            <span>{{ fb.message }}</span>
          </div>
          @if (store.showCodeRefs()) {
            <span class="code-ref">{{ fb.sourceRef }}</span>
          }
        </div>
      }
    </header>
  `,
  styles: `
    .topbar {
      background: var(--surface);
      border-bottom: 1px solid var(--border);
      padding: 12px 18px;
      display: flex;
      flex-direction: column;
      gap: 10px;
      box-shadow: var(--shadow-sm);
    }

    .topbar-main {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }

    .event-title {
      font-size: 17px;
      font-weight: 800;
      letter-spacing: -0.01em;
    }

    .meta-line {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin-top: 3px;
    }

    .clock-box {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 10px;
      background: #f8fafc;
      border: 1px solid var(--border-strong);
      border-radius: var(--radius);
      padding: 6px 12px;
    }

    .clock-readout {
      display: flex;
      align-items: baseline;
      gap: 6px;
    }

    .clock-label {
      font-size: 11px;
      font-weight: 700;
      color: var(--text-muted);
    }

    .clock-time {
      font-size: 20px;
      font-weight: 800;
      color: var(--primary);
    }

    .clock-actions {
      display: flex;
      gap: 5px;
    }

    .schedule-strip {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 8px 12px;
      background: #f8fafc;
      border-radius: var(--radius-sm);
      border: 1px solid var(--border);
      font-size: 12.5px;
    }

    .milestones {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
    }

    .milestone {
      padding: 2px 8px;
      border-radius: 6px;
      background: #e2e8f0;
      color: #475569;
    }

    .milestone.reached {
      background: #dbeafe;
      color: #1e40af;
    }

    .arrow {
      color: #94a3b8;
    }

    .cap-summaries {
      display: flex;
      flex-wrap: wrap;
      gap: 12px;
    }

    .cap-item {
      display: flex;
      align-items: center;
      gap: 6px;
      color: var(--text-muted);
    }

    .controls-strip {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }

    .btn-info-active {
      background: #0f172a;
      border-color: #0f172a;
      color: #93c5fd;
    }

    .demo-guide {
      background: #eff6ff;
      border: 1px solid #bfdbfe;
      border-radius: var(--radius-sm);
      padding: 8px 12px;
      font-size: 12.5px;
      color: #1e3a8a;
      display: flex;
      flex-wrap: wrap;
      gap: 6px 14px;
    }

    .global-toast {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 8px 12px;
      border-radius: var(--radius-sm);
      font-size: 13px;
      border: 1px solid;
    }

    .toast-ok {
      background: var(--success-soft);
      border-color: var(--success-border);
      color: #064e3b;
    }

    .toast-err {
      background: var(--danger-soft);
      border-color: var(--danger-border);
      color: #881337;
    }
  `,
})
export class TopbarComponent {
  readonly store = inject(MeetupStore);
  readonly state = this.store.state;
  readonly capabilities = this.store.capabilities;
  readonly feedback = this.store.globalFeedback;
  readonly showDemoGuide = signal<boolean>(true);

  readonly formatTime = formatMinuteTime;

  advance(minutes: number): void {
    this.store.advanceTime(minutes, 'S-1');
  }

  loadPreset(preset: PresetId): void {
    this.store.resetToPreset(preset);
  }

  toggleDualPanel(): void {
    this.store.dualPanelMode.update((v) => !v);
  }

  toggleCodeRefs(): void {
    this.store.showCodeRefs.update((v) => !v);
  }
}
