import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { By } from '@angular/platform-browser';
import type { EventCancellationPreview } from '@cacic-fct/event-manager-admin-contracts';
import { EventTargetPickerComponent } from '../../shared/event-target-picker.component';
import { EventCancellationDialog } from './event-cancellation-dialog';

const plan: EventCancellationPreview = {
  revision: 'first',
  name: 'Oficina A',
  replacementName: 'Oficina B',
  total: 7,
  moving: 5,
  blocked: [{ reason: 'Sem convite', count: 2 }],
};

function setup(canMove = true) {
  const dialog = { disableClose: false, close: vi.fn() };
  TestBed.configureTestingModule({
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      { provide: MAT_DIALOG_DATA, useValue: { id: 'source', name: plan.name, canMove } },
      { provide: MatDialogRef, useValue: dialog },
    ],
  });
  const fixture = TestBed.createComponent(EventCancellationDialog);
  const http = TestBed.inject(HttpTestingController);
  const root: HTMLElement = fixture.nativeElement;
  fixture.detectChanges();

  function button(label: string) {
    const match = [...root.querySelectorAll('button')].find((item) => item.textContent.trim() === label);
    if (!match) throw new Error('Botão ausente: ' + label);
    return match;
  }

  function toggle(label: string) {
    const boxes = root.querySelectorAll('mat-checkbox');
    const box = [...boxes].find((item) => item.textContent.trim() === label);
    const input = box?.querySelector('input');
    if (!input) throw new Error('Opção ausente: ' + label);
    input.click();
    fixture.detectChanges();
  }

  function choose(id: string, name: string) {
    const picker: EventTargetPickerComponent = fixture.debugElement.query(
      By.directive(EventTargetPickerComponent),
    ).componentInstance;
    picker.targetChange.emit({ id, name });
    fixture.detectChanges();
  }

  function request(operation: string, variables: Record<string, unknown>) {
    const req = http.expectOne('/api/graphql');
    expect(req.request.method).toBe('POST');
    expect(req.request.body.query).toContain(operation);
    expect(req.request.body.variables).toEqual(variables);
    return req;
  }

  return { button, choose, dialog, fixture, request, root, toggle };
}

describe('EventCancellationDialog', () => {
  afterEach(() => TestBed.inject(HttpTestingController).verify());

  it('requires a target, previews the capacity override and drops it when a different target is chosen', async () => {
    const { button, choose, dialog, fixture, request, root, toggle } = setup();
    toggle('Transferir inscrições');
    expect(button('Revisar cancelamento').disabled).toBe(true);
    await fixture.componentInstance.run();
    choose('target', 'Oficina B');
    toggle('Transferir mesmo sem vagas');
    button('Revisar cancelamento').click();
    expect(dialog.disableClose).toBe(true);
    await fixture.componentInstance.run();
    request('query PreviewEventCancellation', { id: 'source', replacementId: 'target', forceSlots: true }).flush({
      data: { result: plan },
    });
    await fixture.whenStable();

    expect(root.querySelector('[role="alert"]')?.textContent).toContain('exceder o limite');
    expect(root.textContent).toContain('Sem convite');
    expect(root.textContent).toContain('Oficina B');
    expect(document.activeElement).toBe(button('Confirmar cancelamento'));
    expect(dialog.disableClose).toBe(false);
    button('Voltar').click();
    await fixture.whenStable();
    expect(document.activeElement).toBe(button('Revisar cancelamento'));
    choose('different', 'Oficina C');
    button('Revisar cancelamento').click();
    request('query PreviewEventCancellation', { id: 'source', replacementId: 'different', forceSlots: false }).flush({
      errors: [{ message: 'Sem permissão neste evento.' }],
    });
    await fixture.whenStable();
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('Sem permissão neste evento.');
    expect(dialog.close).not.toHaveBeenCalled();
  });

  it('discards a stale approval, requires a new preview and submits its revision only once', async () => {
    const { button, choose, dialog, fixture, request, root, toggle } = setup();
    toggle('Transferir inscrições');
    choose('target', 'Oficina B');
    const variables = { id: 'source', replacementId: 'target', forceSlots: false };
    button('Revisar cancelamento').click();
    request('query PreviewEventCancellation', variables).flush({ data: { result: plan } });
    await fixture.whenStable();

    button('Confirmar cancelamento').click();
    request('mutation CancelEvent', { ...variables, revision: plan.revision }).flush({
      errors: [{ message: 'A lista mudou. Simule novamente.' }],
    });
    await fixture.whenStable();
    expect(root.textContent).not.toContain('Confirmar cancelamento');
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('A lista mudou');
    expect(dialog.close).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(button('Revisar cancelamento'));

    const fresh = { ...plan, revision: 'second', moving: 4, blocked: [{ reason: 'Sem vagas', count: 3 }] };
    button('Revisar cancelamento').click();
    request('query PreviewEventCancellation', variables).flush({ data: { result: fresh } });
    await fixture.whenStable();
    expect(root.textContent).toContain('Sem vagas');
    expect(root.textContent).not.toContain('Sem convite');
    button('Confirmar cancelamento').click();
    button('Confirmar cancelamento').click();
    expect(dialog.disableClose).toBe(true);
    request('mutation CancelEvent', { ...variables, revision: fresh.revision }).flush({ data: { result: fresh } });
    await fixture.whenStable();
    expect(dialog.close).toHaveBeenCalledExactlyOnceWith(fresh);
  });

  it('offers cancellation alone when the user cannot transfer registrations', async () => {
    const { button, dialog, fixture, request, root } = setup(false);
    expect(root.querySelector('mat-checkbox')).toBeNull();
    expect(root.textContent).toContain('Sem permissão para transferir');
    const noTransfer = { ...plan, moving: 0, replacementName: null, blocked: [{ reason: 'Sem substituto', count: 7 }] };
    button('Revisar cancelamento').click();
    request('query PreviewEventCancellation', { id: 'source', forceSlots: false }).flush({
      data: { result: noTransfer },
    });
    await fixture.whenStable();
    expect(root.textContent).toContain('Sem transferência');
    expect(root.textContent).not.toContain('Transferências automáticas');
    expect(dialog.close).not.toHaveBeenCalled();
    button('Confirmar cancelamento').click();
    request('mutation CancelEvent', { id: 'source', forceSlots: false, revision: plan.revision }).flush({
      data: { result: noTransfer },
    });
    await fixture.whenStable();
    expect(dialog.close).toHaveBeenCalledExactlyOnceWith(noTransfer);
  });
});
