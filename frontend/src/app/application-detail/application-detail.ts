import {
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { DatePipe, TitleCasePipe } from '@angular/common';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { HttpErrorResponse } from '@angular/common/http';
import { Router, RouterLink } from '@angular/router';
import { finalize, Observable } from 'rxjs';
import { ApplicationsApi } from '../applications/applications-api';
import {
  ApplicationResponse,
  ApplicationStatus,
  employerLabel,
  EMPLOYMENT_TYPE_LABELS,
  isForwardMove,
  orderedMoves,
} from '../applications/application.model';
import { attentionFor } from '../applications/attention';
import { ApplicationDocuments } from '../documents/application-documents';
import { DocumentsApi } from '../documents/documents-api';
import { DocumentResponse } from '../documents/document.model';
import { ApplicationPeople } from '../people/application-people';
import { ContactLog } from '../contacts/contact-log';
import { ApplicationInterviews } from '../interviews/application-interviews';
import { PossibleDuplicates } from '../contacts/possible-duplicates';
import { PostingPanel } from '../posting-view/posting-panel';
import { ApplicationTimeline } from '../timeline/application-timeline';
import { UndoToasts } from '../undo/undo-toast';
import { CoverLetterDrafter } from '../documents/cover-letter-drafter';
import { ApplicationFit } from '../fit/application-fit';
import { ApplicationResume } from '../tailoring/application-resume';
import { formatSalary } from '../postings/format';
import { durationBetween } from '../applications/durations';

@Component({
  selector: 'app-application-detail',
  imports: [
    DatePipe,
    TitleCasePipe,
    RouterLink,
    ApplicationDocuments,
    CoverLetterDrafter,
    PostingPanel,
    ApplicationPeople,
    ContactLog,
    PossibleDuplicates,
    ApplicationInterviews,
    ApplicationTimeline,
    ApplicationFit,
    ApplicationResume,
  ],
  templateUrl: './application-detail.html',
  styleUrl: './application-detail.css',
})
export class ApplicationDetail {
  private readonly api = inject(ApplicationsApi);
  protected readonly employerLabel = employerLabel;
  protected readonly isForward = isForwardMove;
  protected readonly moves = orderedMoves;
  protected readonly employmentTypeLabels = EMPLOYMENT_TYPE_LABELS;
  private readonly router = inject(Router);
  private readonly documentsApi = inject(DocumentsApi);
  private readonly undo = inject(UndoToasts);

  /** Bound from the `:id` route param. */
  readonly id = input.required<string>();

  protected readonly application = signal<ApplicationResponse | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly notice = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected readonly deleting = signal(false);

  protected readonly timeInStatus = computed(() => {
    const app = this.application();
    return app ? durationBetween(app.statusChangedAt, new Date()) : null;
  });

  protected readonly documents = viewChild(ApplicationDocuments);
  protected readonly people = viewChild(ApplicationPeople);
  protected readonly timeline = viewChild(ApplicationTimeline);
  protected readonly interviews = viewChild(ApplicationInterviews);
  protected readonly contactLog = viewChild(ContactLog);
  protected readonly documentList = signal<DocumentResponse[]>([]);
  private documentsLoaded = false;
  protected readonly panelOpen = signal(initialPanelOpen());

  /** The newest saved posting (documents arrive newest first), for the panel's PDF tab. */
  protected readonly postingPdfUrl = computed(() => {
    const posting = this.documentList().find(
      (d) => d.kind === 'POSTING' && d.contentType === 'application/pdf',
    );
    return posting ? this.documentsApi.contentUrl(posting) : null;
  });

  protected readonly salary = computed(() => {
    const app = this.application();
    return app ? formatSalary(app) : null;
  });

  protected readonly appliedAgo = computed(() => {
    const appliedAt = this.application()?.appliedAt;
    return appliedAt ? durationBetween(appliedAt, new Date()) : null;
  });

  protected readonly attention = computed(() => {
    const app = this.application();
    return app ? attentionFor(app, new Date()) : null;
  });

  constructor() {
    // The route reuses this page when going from one application to another (a
    // possible duplicate's link), so load whenever the id changes.
    effect(() => {
      this.id();
      untracked(() => this.load());
    });
    this.undo.reverted.pipe(takeUntilDestroyed()).subscribe((app) => {
      if (app.id === this.id()) this.onReverted(app);
    });
    this.undo.stale.pipe(takeUntilDestroyed()).subscribe((id) => {
      if (id === this.id()) this.refresh();
    });
  }

  protected togglePanel(): void {
    const open = !this.panelOpen();
    this.panelOpen.set(open);
    try {
      localStorage.setItem(PANEL_KEY, open ? 'open' : 'closed');
    } catch {
      // Storage can be unavailable (private windows); the toggle still works for this visit.
    }
  }

  protected move(app: ApplicationResponse, target: ApplicationStatus): void {
    this.write(this.api.changeStatus(app.id, target, app.version), 'move', (updated) => {
      this.timeline()?.reload();
      this.undo.offerFor(updated);
    });
  }

  /** The card is back where it was: show it and the new timeline entry. */
  protected onReverted(app: ApplicationResponse): void {
    this.application.set(app);
    this.timeline()?.reload();
  }

  /** The timeline's own Undo ran, or failed because the application changed since. */
  protected refresh(): void {
    this.load();
    this.timeline()?.reload();
  }

  /** A captured posting may have filled in the job description, which also bumps the version. */
  protected onCaptured(descriptionSaved: boolean): void {
    this.notice.set(
      descriptionSaved
        ? 'Posting saved, and its text is now the job description.'
        : 'Posting saved.',
    );
    this.load();
  }

  /** Empty input clears the follow-up. */
  protected scheduleFollowUp(app: ApplicationResponse, date: string): void {
    this.write(this.api.scheduleFollowUp(app.id, date || null, app.version), 'update');
  }

  private write(
    request: Observable<ApplicationResponse>,
    verb: string,
    afterSuccess?: (updated: ApplicationResponse) => void,
  ): void {
    this.busy.set(true);
    this.notice.set(null);

    request.pipe(finalize(() => this.busy.set(false))).subscribe({
      next: (updated) => {
        this.application.set(updated);
        afterSuccess?.(updated);
      },
      error: (err: HttpErrorResponse) => {
        if (err.status === 409) {
          this.notice.set('This application was changed somewhere else. It has been refreshed.');
          this.load();
        } else if (err.status === 404) {
          this.error.set('That application no longer exists.');
        } else {
          this.notice.set(`Could not ${verb} the application. Try again.`);
        }
      },
    });
  }

  protected remove(app: ApplicationResponse): void {
    if (!confirm(`Delete ${employerLabel(app)} – ${app.role}? This cannot be undone.`)) {
      return;
    }

    this.deleting.set(true);
    this.notice.set(null);

    this.api
      .delete(app.id)
      .pipe(finalize(() => this.deleting.set(false)))
      .subscribe({
        next: () => this.router.navigate(['/board']),
        error: (err: HttpErrorResponse) => {
          if (err.status === 404) {
            // Already gone, which is what the user wanted.
            this.router.navigate(['/board']);
          } else {
            this.notice.set('Could not delete the application. Try again.');
          }
        },
      });
  }

  /**
   * People changed: a recruiter's agency may now show for an undisclosed employer, and an
   * open interview or contact form picks from the application's people.
   */
  protected peopleChanged(): void {
    this.reloadApplication();
    this.timeline()?.reload();
    this.interviews()?.refreshPeople();
    this.contactLog()?.refreshChoices();
  }

  /** Documents changed: the posting PDF may be new, and the timeline lists documents. */
  protected documentsChanged(documents: DocumentResponse[]): void {
    // The first call is the list loading, which the timeline already covers.
    if (this.documentsLoaded) this.timeline()?.reload();
    this.documentsLoaded = true;
    this.documentList.set(documents);
  }

  protected reloadApplication(): void {
    this.api.getById(this.id()).subscribe((application) => this.application.set(application));
  }

  /** The next interview may have moved, and new interviewers are now on the application. */
  protected interviewsChanged(): void {
    this.reloadApplication();
    this.people()?.reload();
    this.timeline()?.reload();
  }

  /** Someone logged a contact, which can also put the person on the application. */
  protected contactLogged(): void {
    this.people()?.reload();
    this.timeline()?.reload();
    // A logged check-in email may have set the follow-up date.
    this.load();
  }

  private load(): void {
    this.api.getById(this.id()).subscribe({
      next: (application) => this.application.set(application),
      error: (err: HttpErrorResponse) =>
        this.error.set(
          err.status === 404
            ? 'That application no longer exists.'
            : 'Could not load the application. Is the API running?',
        ),
    });
  }
}

const PANEL_KEY = 'beacon.detail.postingPanel';

/** Remembers the user's last choice; otherwise open on screens wide enough for two columns. */
function initialPanelOpen(): boolean {
  try {
    const saved = localStorage.getItem(PANEL_KEY);
    if (saved) return saved === 'open';
  } catch {
    // Fall through to the screen-size default.
  }
  return typeof window !== 'undefined' && window.innerWidth >= 1100;
}
