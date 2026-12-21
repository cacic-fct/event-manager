import { TestBed } from '@angular/core/testing';
import { FormControl, FormGroup } from '@angular/forms';
import { Subject } from 'rxjs';
import { GraphqlHttpService } from '../graphql/graphql-http.service';
import { ScheduleImpactComponent } from './schedule-impact.component';

describe('ScheduleImpactComponent', () => {
  it('applies only the chosen time to the unsaved form and can undo it', () => {
    const fixture = TestBed.createComponent(ScheduleImpactComponent);
    const form = new FormGroup({
      startDate: new FormControl('2030-05-10T15:00'),
      endDate: new FormControl('2030-05-10T16:00'),
      name: new FormControl('Nome em edição'),
    });
    fixture.componentRef.setInput('targetId', 'event');
    fixture.componentRef.setInput('editor', form);
    fixture.componentRef.setInput('payload', () => form.getRawValue());
    fixture.detectChanges();
    const row = {
      startDate: '2030-05-10T15:00',
      endDate: '2030-05-10T16:00',
      conflicts: 18,
      rooms: [],
      speakers: [],
      newConflicts: 5,
      resolved: 0,
    };
    const alternative = { ...row, startDate: '2030-05-10T16:00', endDate: '2030-05-10T17:00', conflicts: 2 };
    const component = fixture.componentInstance;
    component.result.set({
      sessions: 1,
      participants: 20,
      scoped: false,
      warnings: [],
      pending: 0,
      scenarios: [row, { ...row, conflicts: 0, rooms: ['Ocupada'] }, alternative],
    });
    expect(component.ordered().map((option) => option.conflicts)).toEqual([0, 2, 18]);
    expect(component.best()).toEqual(alternative);
    component.apply(row, alternative);
    expect(form.getRawValue()).toMatchObject({ startDate: alternative.startDate, name: 'Nome em edição' });
    expect(component.previous()).toEqual(row);
    component.restore(row);
    expect(form.getRawValue()).toMatchObject({ startDate: row.startDate, endDate: row.endDate });
    expect(component.previous()).toBeNull();
  });

  it('discards a late response when the unsaved form has changed', async () => {
    const response = new Subject<unknown>();
    const request = vi.fn(() => response);
    TestBed.configureTestingModule({
      imports: [ScheduleImpactComponent],
      providers: [{ provide: GraphqlHttpService, useValue: { request } }],
    });
    const fixture = TestBed.createComponent(ScheduleImpactComponent);
    const control = new FormControl(15);
    fixture.componentRef.setInput('targetId', 'group');
    fixture.componentRef.setInput('group', true);
    fixture.componentRef.setInput('editor', control);
    fixture.componentRef.setInput('payload', () => ({ shouldIssuePartialCertificate: true }));
    fixture.detectChanges();
    const preview = fixture.componentInstance.preview();
    expect(request).toHaveBeenCalledWith(expect.stringContaining('previewGroupImpact'), {
      id: 'group',
      input: { shouldIssuePartialCertificate: true },
    });
    control.setValue(16);
    response.next({ impact: { participants: 42, scenarios: [] } });
    await preview;
    expect(fixture.componentInstance.result()).toBeNull();
    expect(fixture.componentInstance.loading()).toBe(false);
  });
});
