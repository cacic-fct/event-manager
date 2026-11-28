import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { EMPTY } from 'rxjs';
import { EventApiService } from '../graphql/event-api.service';
import { RealtimeApiService } from '../graphql/realtime-api.service';
import { AdminOperationsApi } from './admin-operations/admin-operations-api.service';
import { operationSettings } from './admin-operations/admin-operations.fixtures';
import { McpApi } from './mcp-api.service';
import { McpInboxComponent } from './mcp-inbox.component';

describe('MCP review navigation', () => {
  it('resolves both proposal links, switches access scopes, and returns to the oldest-first inbox', async () => {
    const common = {
      settings: vi.fn().mockResolvedValue(operationSettings),
      delegations: vi.fn().mockResolvedValue([]),
    };
    const page = { items: [], hasMore: false };
    const events = { ...common, proposals: vi.fn().mockResolvedValue(page) };
    const operations = {
      ...common,
      proposals: vi.fn().mockResolvedValue(page),
      catalog: vi.fn().mockResolvedValue([]),
    };
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: 'mcp', component: McpInboxComponent },
          { path: 'mcp/operations', component: McpInboxComponent },
        ]),
        { provide: EventApiService, useValue: {} },
        { provide: McpApi, useValue: events },
        { provide: AdminOperationsApi, useValue: operations },
        { provide: RealtimeApiService, useValue: { watchMcpReviews: () => EMPTY } },
      ],
    });
    const harness = await RouterTestingHarness.create('/mcp/operations?proposal=first');
    await harness.fixture.whenStable();
    expect(operations.proposals).toHaveBeenLastCalledWith(0, 'first', undefined);
    await harness.navigateByUrl('/mcp/operations?proposal=second');
    await harness.fixture.whenStable();
    expect(operations.proposals).toHaveBeenLastCalledWith(0, 'second', undefined);
    await harness.navigateByUrl('/mcp?id=event');
    await harness.fixture.whenStable();
    expect(events.proposals).toHaveBeenLastCalledWith(0, 'event');
    await harness.navigateByUrl('/mcp?access=operations');
    await harness.fixture.whenStable();
    expect(harness.routeNativeElement?.querySelector('h1')?.textContent).toContain('Acesso administrativo');
    await harness.navigateByUrl('/mcp?access=events');
    await harness.fixture.whenStable();
    expect(harness.routeNativeElement?.querySelector('h1')?.textContent).toContain('Acesso aos eventos');
    await harness.navigateByUrl('/mcp');
    await harness.fixture.whenStable();
    expect(events.proposals).toHaveBeenLastCalledWith(0, null, 'oldest');
    expect(operations.proposals).toHaveBeenLastCalledWith(0, null, 'oldest');
  });
});
