import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { Subject } from 'rxjs';
import { EventApiService } from '../graphql/event-api.service';
import { RealtimeApiService } from '../graphql/realtime-api.service';
import { AdminOperationsApi } from './admin-operations/admin-operations-api.service';
import { operationSettings, sportsCommand } from './admin-operations/admin-operations.fixtures';
import { McpApi } from './mcp-api.service';
import { McpInboxComponent } from './mcp-inbox.component';

describe('MCP review navigation', () => {
  async function setup(url: string) {
    const common = {
      settings: vi.fn().mockResolvedValue(operationSettings),
      delegations: vi.fn().mockResolvedValue([]),
    };
    const page = { items: [], hasMore: false };
    const invalidations = new Subject<void>();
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
        { provide: RealtimeApiService, useValue: { watchMcpReviews: () => invalidations } },
      ],
    });
    const harness = await RouterTestingHarness.create(url);
    await harness.fixture.whenStable();
    return { harness, events, operations, invalidations };
  }

  it('resolves both proposal links, switches access scopes, and returns to the oldest-first inbox', async () => {
    const { harness, events, operations } = await setup('/mcp/operations?proposal=first');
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

  it('opens administrative authorizations by default and links individual-event access back to them', async () => {
    const { harness } = await setup('/mcp');
    const root = harness.routeNativeElement;
    const authorizations = Array.from(root?.querySelectorAll<HTMLAnchorElement>('nav a') ?? []).find((link) =>
      link.textContent.includes('Autorizações'),
    );
    expect(authorizations?.getAttribute('href')).toBe('/mcp?access=operations');

    await harness.navigateByUrl('/mcp?access=events');
    await harness.fixture.whenStable();
    const operationsLink = harness.routeNativeElement?.querySelector<HTMLAnchorElement>('.queue > p a');
    expect(operationsLink?.getAttribute('href')).toBe('/mcp?access=operations');
    expect(operationsLink?.textContent).toContain('Operações administrativas');
  });

  it('finishes pagination before applying a realtime invalidation to the new page', async () => {
    const { harness, operations, invalidations } = await setup('/mcp');
    const component: McpInboxComponent = harness.routeDebugElement?.componentInstance;
    const command = sportsCommand();
    operations.proposals.mockResolvedValueOnce({ items: [command], hasMore: true });
    await component.load(0);
    let finishPage!: (page: { items: ReturnType<typeof sportsCommand>[]; hasMore: boolean }) => void;
    operations.proposals.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishPage = resolve;
        }),
    );
    const cursor = `${command.createdAt}/${command.id}`;
    const nextPage = component.load(1);
    vi.useFakeTimers();
    try {
      invalidations.next();
      await vi.advanceTimersByTimeAsync(250);
      expect(operations.proposals.mock.calls.map(([, , position]) => position)).toEqual(['oldest', 'oldest', cursor]);
      finishPage({ items: [{ ...command, id: 'next' }], hasMore: false });
      await nextPage;
      expect(component.page()).toBe(1);
      expect(operations.proposals).toHaveBeenCalledTimes(4);
      expect(operations.proposals).toHaveBeenLastCalledWith(0, null, cursor);
    } finally {
      vi.useRealTimers();
    }
  });
});
