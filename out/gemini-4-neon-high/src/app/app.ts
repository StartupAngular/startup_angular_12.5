import { CommonModule } from '@angular/common';
import { Component, inject } from '@angular/core';
import { ActorPanelComponent } from './components/actor-panel/actor-panel.component';
import { TopbarComponent } from './components/topbar/topbar.component';
import { MeetupStore } from './state/meetup.store';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [CommonModule, TopbarComponent, ActorPanelComponent],
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class App {
  readonly store = inject(MeetupStore);
}
