import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  captureException,
  generateTraceparent,
  initTelemetry,
  isTelemetryEnabled,
  parseSentryDsn,
  resetTelemetryForTest,
  scrubTelemetryData,
  type TelemetryEvent,
} from './telemetry';

afterEach(() => {
  resetTelemetryForTest();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('telemetry', () => {
  it('is a complete no-op with zero network calls when VITE_SENTRY_DSN is unset', () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    const cleanup = initTelemetry({ dsn: '' });
    expect(isTelemetryEnabled()).toBe(false);
    expect(captureException(new Error('boom'))).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();

    cleanup();
    expect(isTelemetryEnabled()).toBe(false);
  });

  it('ignores malformed DSN values safely without throwing', () => {
    expect(parseSentryDsn(undefined)).toBeNull();
    expect(parseSentryDsn('')).toBeNull();
    expect(parseSentryDsn('not-a-url')).toBeNull();
    expect(parseSentryDsn('https://example.com/123')).toBeNull();
    expect(parseSentryDsn('https://pub@example.com/not-numeric')).toBeNull();

    initTelemetry({ dsn: 'invalid-dsn' });
    expect(isTelemetryEnabled()).toBe(false);
  });

  it('parses a valid Sentry DSN and captures scrubbed errors when configured', () => {
    const parsed = parseSentryDsn('https://abc123@o1.ingest.sentry.io/42');
    expect(parsed).toEqual({
      endpoint: 'https://o1.ingest.sentry.io/api/42/envelope/?sentry_key=abc123&sentry_version=7',
      publicKey: 'abc123',
      projectId: '42',
    });

    const sent: Array<{ endpoint: string; payload: string; event: TelemetryEvent }> = [];
    const cleanup = initTelemetry({
      dsn: 'https://abc123@o1.ingest.sentry.io/42',
      environment: 'production',
      release: 'deadbeef',
      transport: (endpoint, payload, event) => {
        sent.push({ endpoint, payload, event });
      },
    });

    expect(isTelemetryEnabled()).toBe(true);
    const ok = captureException(new TypeError('bad state'), {
      tags: { route: '/items', token: 'secret-tag' },
      extra: {
        Authorization: 'Bearer top-secret',
        Cookie: 'pplus_session=xyz',
        'X-CSRF-Token': 'csrf-123',
        nested: { password: 'pw', totp_secret: 'otp', safe: 'ok' },
      },
    });

    expect(ok).toBe(true);
    expect(sent).toHaveLength(1);
    const first = sent[0]!;
    expect(first.endpoint).toContain('/api/42/envelope/');
    expect(first.event.environment).toBe('production');
    expect(first.event.release).toBe('deadbeef');
    expect(first.event.exception.values[0]).toEqual({ type: 'TypeError', value: 'bad state' });
    expect(first.event.tags).toEqual({ route: '/items', token: '[Filtered]' });
    expect(first.event.extra).toEqual({
      Authorization: '[Filtered]',
      Cookie: '[Filtered]',
      'X-CSRF-Token': '[Filtered]',
      nested: { password: '[Filtered]', totp_secret: '[Filtered]', safe: 'ok' },
    });
    expect(first.payload).not.toContain('top-secret');
    expect(first.payload).not.toContain('pplus_session=xyz');
    expect(first.payload).not.toContain('csrf-123');

    cleanup();
    expect(isTelemetryEnabled()).toBe(false);
  });

  it('captures unhandled window errors when enabled and detaches on cleanup', () => {
    const addSpy = vi.spyOn(window, 'addEventListener');
    const removeSpy = vi.spyOn(window, 'removeEventListener');
    const sent: TelemetryEvent[] = [];

    const cleanup = initTelemetry({
      dsn: 'https://abc123@o1.ingest.sentry.io/42',
      transport: (_ep, _payload, event) => {
        sent.push(event);
      },
    });

    const errorEntry = addSpy.mock.calls.find(([type]) => type === 'error');
    const rejectionEntry = addSpy.mock.calls.find(([type]) => type === 'unhandledrejection');
    expect(errorEntry).toBeDefined();
    expect(rejectionEntry).toBeDefined();

    const onError = errorEntry![1] as EventListener;
    const onRejection = rejectionEntry![1] as EventListener;
    onError(new ErrorEvent('error', { error: new Error('window crash'), message: 'window crash' }));
    onRejection({ reason: new Error('rejected promise') } as unknown as Event);

    expect(sent).toHaveLength(2);
    expect(sent[0]?.exception.values[0]?.value).toBe('window crash');
    expect(sent[1]?.exception.values[0]?.value).toBe('rejected promise');

    cleanup();
    expect(removeSpy).toHaveBeenCalledWith('error', onError);
    expect(removeSpy).toHaveBeenCalledWith('unhandledrejection', onRejection);
    expect(captureException(new Error('after cleanup'))).toBe(false);
    expect(sent).toHaveLength(2);
  });

  it('scrubs arrays and nested objects without losing safe fields', () => {
    expect(
      scrubTelemetryData([
        { safe: 1, api_key: 'k1' },
        { 'X-Preview-Secret': 'ps', 'X-Service-Secret': 'ss' },
      ]),
    ).toEqual([
      { safe: 1, api_key: '[Filtered]' },
      { 'X-Preview-Secret': '[Filtered]', 'X-Service-Secret': '[Filtered]' },
    ]);
  });

  it('generates valid W3C traceparent headers', () => {
    const tp = generateTraceparent();
    expect(tp).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
    expect(tp).not.toBe(generateTraceparent());
  });
});
