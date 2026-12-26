import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { createAdminEventFormResults } from '../testing/admin-entity-fixtures';
import { FORM_RESULTS_ECHARTS_FACTORY, FormResultsComponent } from './form-results.component';

const echartsSetOptionMock = vi.fn();
const echartsInitMock = vi.fn((element: HTMLElement) => ({
  dispose: vi.fn(),
  getDom: () => element,
  resize: vi.fn(),
  setOption: echartsSetOptionMock,
}));
const echartsMock = { init: echartsInitMock, setOption: echartsSetOptionMock };

describe('FormResultsComponent', () => {
  let chartWidth = 320;
  let chartHeight = 220;
  let resizeCallbacks: Array<() => void> = [];
  let originalClientWidth: PropertyDescriptor | undefined;
  let originalClientHeight: PropertyDescriptor | undefined;
  const originalResizeObserver = globalThis.ResizeObserver;

  beforeEach(async () => {
    echartsMock.init.mockClear();
    echartsMock.setOption.mockClear();
    resizeCallbacks = [];
    chartWidth = 320;
    chartHeight = 220;
    originalClientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
    originalClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      get() {
        return this instanceof HTMLElement && this.classList.contains('chart') ? chartWidth : 0;
      },
    });
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get() {
        return this instanceof HTMLElement && this.classList.contains('chart') ? chartHeight : 0;
      },
    });
    globalThis.ResizeObserver = class {
      constructor(callback: () => void) {
        resizeCallbacks.push(callback);
      }

      observe(): void {
        return;
      }

      unobserve(): void {
        return;
      }

      disconnect(): void {
        return;
      }
    } as unknown as typeof ResizeObserver;

    await TestBed.configureTestingModule({
      imports: [FormResultsComponent],
      providers: [{ provide: FORM_RESULTS_ECHARTS_FACTORY, useValue: echartsMock }],
    }).compileComponents();
  });

  afterEach(() => {
    if (originalClientWidth) {
      Object.defineProperty(HTMLElement.prototype, 'clientWidth', originalClientWidth);
    }
    if (originalClientHeight) {
      Object.defineProperty(HTMLElement.prototype, 'clientHeight', originalClientHeight);
    }
    globalThis.ResizeObserver = originalResizeObserver;
  });

  it('renders choice summaries as charts with readable answer counts', () => {
    const fixture = TestBed.createComponent(FormResultsComponent);
    fixture.componentRef.setInput('results', choiceResults());
    fixture.detectChanges();

    const element = fixture.nativeElement as HTMLElement;
    const chart = element.querySelector<HTMLElement>('.chart');

    expect(chart?.getAttribute('aria-label')).toBe('Você irá participar do coffee break? Sim: 1');
    expect(element.textContent).toContain('Você irá participar do coffee break?');
    expect(element.textContent).toContain('1 resposta');
    expect(element.textContent).toContain('Sim');
    expect(echartsMock.init).toHaveBeenCalledWith(chart, undefined, { renderer: 'canvas' });
    expect(echartsMock.setOption).toHaveBeenCalledWith(
      expect.objectContaining({
        color: [expect.not.stringContaining('light-dark(')],
        tooltip: expect.objectContaining({ renderMode: 'richText', trigger: 'axis' }),
        series: [
          expect.objectContaining({
            itemStyle: expect.objectContaining({ color: expect.not.stringContaining('light-dark(') }),
          }),
        ],
      }),
    );
  });

  it('renders once and ignores queued resize callbacks after destruction', async () => {
    const fixture = TestBed.createComponent(FormResultsComponent);
    fixture.componentRef.setInput('results', choiceResults());
    fixture.detectChanges();
    await fixture.whenStable();

    expect(echartsMock.setOption).toHaveBeenCalledOnce();
    const chart = echartsMock.init.mock.results[0].value;
    fixture.destroy();
    resizeCallbacks.forEach((callback) => callback());

    expect(chart.dispose).toHaveBeenCalledOnce();
    expect(echartsMock.init).toHaveBeenCalledOnce();
  });

  it('waits for hidden chart containers to receive dimensions before creating ECharts instances', () => {
    chartWidth = 0;
    chartHeight = 0;
    const fixture = TestBed.createComponent(FormResultsComponent);
    fixture.componentRef.setInput('results', choiceResults());
    fixture.detectChanges();

    expect(echartsMock.init).not.toHaveBeenCalled();

    chartWidth = 320;
    chartHeight = 220;
    resizeCallbacks.forEach((callback) => callback());

    expect(echartsMock.init).toHaveBeenCalledTimes(1);
  });
});

function choiceResults() {
  return createAdminEventFormResults({
    responseCount: 1,
    summaryJson: JSON.stringify({
      questions: [
        {
          elementId: 'coffee-break',
          title: 'Você irá participar do coffee break?',
          type: 'singleChoice',
          answeredCount: 1,
          buckets: [{ label: 'Sim', value: 1 }],
          textAnswers: [],
        },
      ],
    }),
  });
}
