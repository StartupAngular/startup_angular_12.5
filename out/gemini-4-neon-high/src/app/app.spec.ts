import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { App } from './app';
import { MeetupStore, STORAGE_KEY } from './state/meetup.store';

describe('App & MeetupStore', () => {
  beforeEach(async () => {
    window.localStorage.removeItem(STORAGE_KEY);
    await TestBed.configureTestingModule({
      imports: [App],
    }).compileComponents();
  });

  it('アプリを生成しイベントタイトルとデモ時刻を描画できる', () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.textContent).toContain('Angular Tech Meetup #12.5');
    expect(compiled.textContent).toContain('18:00');
  });

  it('MeetupStoreの変更がlocalStorageに保存され、プリセット切替でリセットできる', () => {
    const store = TestBed.inject(MeetupStore);
    const res = store.cancelMain('P-A', 'P-A');
    expect(res.ok).toBe(true);

    const saved = window.localStorage.getItem(STORAGE_KEY);
    expect(saved).toBeTruthy();
    expect(JSON.parse(saved!).version).toBe(2);

    store.resetToPreset('demo90');
    expect(store.state().version).toBe(1);
  });
});
