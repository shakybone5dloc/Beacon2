import { Component, HostListener, inject, Injectable, OnDestroy, signal } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { Subject } from 'rxjs';
import { ApplicationsApi } from '../applications/applications-api';
import {
  ApplicationResponse,
  employerLabel,
  StatusChange,
} from '../applications/application.model';

/** How long the Undo offer stays up. */
export const UNDO_WINDOW_MS = 8000;

export interface UndoOffer {
  applicationId: string;
  changeId: number;
  message: string;
}

/**
 * The "Moved X to Y · Undo" offer shown after a status move. Only the newest move is
 * offered. Pages listen to `reverted` (the card is back) and `stale` (something changed
 * since, so the page should reload) to keep what they show current.
 */
@Injectable({ providedIn: 'root' })
export class UndoToasts {
  private readonly api = inject(ApplicationsApi);
  private timer: ReturnType<typeof setTimeout> | undefined;

  readonly offer = signal<UndoOffer | null>(null);
  /** A short message after an undo that could not be done. */
  readonly problem = signal<string | null>(null);
  readonly reverted = new Subject<ApplicationResponse>();
  readonly stale = new Subject<string>();

  /** Offers to undo the move that just produced `app` (its status is the new one). */
  offerFor(app: ApplicationResponse): void {
    this.api.history(app.id).subscribe({
      next: (history) => {
        const latest = latestChange(history);
        if (!latest || latest.fromStatus === null) return;
        const status = app.status.charAt(0) + app.status.slice(1).toLowerCase();
        this.show({
          applicationId: app.id,
          changeId: latest.id,
          message: `Moved ${employerLabel(app)} – ${app.role} to ${status}`,
        });
      },
      // No history, no undo; the move itself already worked.
      error: () => this.dismiss(),
    });
  }

  undo(): void {
    const offer = this.offer();
    if (!offer) return;
    this.dismiss();
    this.api.revertStatusChange(offer.applicationId, offer.changeId).subscribe({
      next: (app) => this.reverted.next(app),
      error: (err: HttpErrorResponse) => {
        const message =
          err.status === 409 || err.status === 404
            ? 'Could not undo: the application changed since. It has been refreshed.'
            : 'Could not undo the move. Try again.';
        this.problem.set(message);
        this.arm(() => this.problem.set(null));
        this.stale.next(offer.applicationId);
      },
    });
  }

  dismiss(): void {
    clearTimeout(this.timer);
    this.offer.set(null);
    this.problem.set(null);
  }

  private show(offer: UndoOffer): void {
    this.problem.set(null);
    this.offer.set(offer);
    this.arm(() => this.offer.set(null));
  }

  private arm(expire: () => void): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(expire, UNDO_WINDOW_MS);
  }
}

function latestChange(history: StatusChange[]): StatusChange | undefined {
  return history.reduce<StatusChange | undefined>(
    (latest, c) => (!latest || c.id > latest.id ? c : latest),
    undefined,
  );
}

@Component({
  selector: 'app-undo-toast',
  template: `
    <div
      class="undo-region pointer-events-none fixed inset-x-0 bottom-0 z-[60] flex justify-center px-gutter pb-space-md"
      role="status"
      aria-live="polite"
    >
      @if (toasts.offer(); as offer) {
        <div
          class="undo-toast pointer-events-auto flex max-w-full items-center gap-space-md rounded-md border border-hairline bg-surface-container-highest px-space-md py-space-sm text-body-md text-on-surface shadow-lg"
        >
          <span class="min-w-0 break-words">{{ offer.message }}</span>
          <button
            type="button"
            class="undo-button shrink-0 cursor-pointer border-0 bg-transparent p-0 font-sans text-body-md font-semibold text-primary underline"
            (click)="toasts.undo()"
          >
            Undo
          </button>
        </div>
      } @else if (toasts.problem(); as problem) {
        <div
          class="undo-problem pointer-events-auto max-w-full rounded-md border border-hairline bg-surface-container-highest px-space-md py-space-sm text-body-md text-on-surface shadow-lg"
        >
          {{ problem }}
        </div>
      }
    </div>
  `,
})
export class UndoToast implements OnDestroy {
  protected readonly toasts = inject(UndoToasts);

  /** Ctrl+Z (Cmd+Z) undoes while the offer shows, unless the user is typing in a field. */
  @HostListener('document:keydown', ['$event'])
  protected onKey(event: KeyboardEvent): void {
    if (event.key.toLowerCase() !== 'z' || !(event.ctrlKey || event.metaKey) || event.shiftKey) {
      return;
    }
    if (!this.toasts.offer() || inTextField(event.target)) return;
    event.preventDefault();
    this.toasts.undo();
  }

  ngOnDestroy(): void {
    this.toasts.dismiss();
  }
}

function inTextField(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el?.tagName) return false;
  return el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName);
}
