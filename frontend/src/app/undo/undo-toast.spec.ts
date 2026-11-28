import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { anApplication } from '../applications/testing';
import { UNDO_WINDOW_MS, UndoToast, UndoToasts } from './undo-toast';

const change = (id: number, from: string | null, to: string) => ({
  id,
  fromStatus: from,
  toStatus: to,
  changedAt: '2026-10-20T12:00:00Z',
  source: 'USER',
  sourceEmailId: null,
  revertsChangeId: null,
});

describe('UndoToast', () => {
  let http: HttpTestingController;
  let toasts: UndoToasts;
  const acme = anApplication({ id: 'a1', company: 'Acme', role: 'Engineer', status: 'REJECTED' });

  beforeEach(() => {
    vi.useFakeTimers();
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    http = TestBed.inject(HttpTestingController);
    toasts = TestBed.inject(UndoToasts);
  });

  afterEach(() => {
    vi.useRealTimers();
    http.verify();
  });

  function offer(
    app = acme,
    changes = [change(1, null, 'SAVED'), change(2, 'APPLIED', 'REJECTED')],
  ) {
    toasts.offerFor(app);
    http.expectOne(`/api/applications/${app.id}/history`).flush(changes);
  }

  function render() {
    const fixture = TestBed.createComponent(UndoToast);
    fixture.detectChanges();
    return fixture;
  }

  it('announces the move politely, with an Undo button', () => {
    offer();
    const fixture = render();
    const el: HTMLElement = fixture.nativeElement;
    expect(el.querySelector('[aria-live="polite"]')).not.toBeNull();
    expect(el.querySelector('.undo-toast')?.textContent).toContain(
      'Moved Acme – Engineer to Rejected',
    );
    expect(el.querySelector<HTMLButtonElement>('.undo-button')).not.toBeNull();
  });

  it('reverts the latest change when Undo is clicked', () => {
    offer();
    const fixture = render();
    const reverted: unknown[] = [];
    toasts.reverted.subscribe((a) => reverted.push(a));
    (fixture.nativeElement as HTMLElement)
      .querySelector<HTMLButtonElement>('.undo-button')!
      .click();
    http
      .expectOne({ method: 'POST', url: '/api/applications/a1/history/2/revert' })
      .flush({ ...acme, status: 'APPLIED' });
    expect(reverted.length).toBe(1);
    expect(toasts.offer()).toBeNull();
  });

  it('goes away after the window', () => {
    offer();
    vi.advanceTimersByTime(UNDO_WINDOW_MS + 1);
    expect(toasts.offer()).toBeNull();
  });

  it('refers to the newest move only', () => {
    offer();
    offer(anApplication({ id: 'a2', company: 'Beta', role: 'Dev', status: 'OFFER' }), [
      change(9, 'INTERVIEWING', 'OFFER'),
    ]);
    expect(toasts.offer()?.message).toBe('Moved Beta – Dev to Offer');
    expect(toasts.offer()?.changeId).toBe(9);
  });

  it('undoes on Ctrl+Z, but not while typing in a field', () => {
    offer();
    render();
    const input = document.createElement('input');
    document.body.appendChild(input);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));
    http.expectNone('/api/applications/a1/history/2/revert');
    expect(toasts.offer()).not.toBeNull();
    input.remove();

    document.body.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true }),
    );
    http
      .expectOne({ method: 'POST', url: '/api/applications/a1/history/2/revert' })
      .flush({ ...acme });
  });

  it('on a 409 says so and signals a refresh', () => {
    offer();
    const fixture = render();
    const stale: string[] = [];
    toasts.stale.subscribe((id) => stale.push(id));
    toasts.undo();
    http
      .expectOne('/api/applications/a1/history/2/revert')
      .flush(null, { status: 409, statusText: 'Conflict' });
    fixture.detectChanges();
    expect(stale).toEqual(['a1']);
    expect(
      (fixture.nativeElement as HTMLElement).querySelector('.undo-problem')?.textContent,
    ).toContain('changed since');
  });
});
