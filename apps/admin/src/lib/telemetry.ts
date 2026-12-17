/**
 * Lightweight opt-in frontend error telemetry (`VITE_SENTRY_DSN`) and W3C `traceparent` helper.
 *
 * When `VITE_SENTRY_DSN` is unset or empty, this module is a complete no-op: no listeners are
 * attached, no Sentry bundle is loaded, and zero network requests are ever made.
 */

export interface ParsedSentryDsn {
  endpoint: string;
  publicKey: string;
  projectId: string;
}

export interface TelemetryEvent {
  event_id: string;
  timestamp: string;
  level: 'error' | 'warning' | 'info';
  platform: 'javascript';
  environment: string;
  release?: string;
  exception: {
    values: Array<{
      type: string;
      value: string;
      stacktrace?: { frames: Array<{ filename: string }> };
    }>;
  };
  tags?: Record<string, string>;
  extra?: Record<string, unknown>;
}

export type TelemetryTransport = (endpoint: string, payload: string, event: TelemetryEvent) => void;

export interface TelemetryOptions {
  dsn?: string;
  environment?: string;
  release?: string;
  transport?: TelemetryTransport;
}

export interface CaptureContext {
  tags?: Record<string, string>;
  extra?: Record<string, unknown>;
}

interface TelemetryState {
  dsn: ParsedSentryDsn;
  environment: string;
  release?: string;
  transport: TelemetryTransport;
}

const REDACTED = '[Filtered]';
const SENSITIVE_EXACT = new Set([
  'authorization',
  'cookie',
  'set-cookie',
  'x-csrf-token',
  'x-service-secret',
  'x-preview-secret',
  'password',
  'totp_secret',
  'token',
  'secret',
  'api_key',
  'apikey',
  'x-api-key',
]);
const SENSITIVE_SUFFIXES = ['_token', '-token', '_secret', '-secret', '_password', '-password'];

let activeState: TelemetryState | null = null;
let detachListeners: (() => void) | null = null;

function randomHex(bytes: number): string {
  const buf = new Uint8Array(bytes);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(buf);
  } else {
    for (let i = 0; i < bytes; i += 1) {
      buf[i] = Math.floor(Math.random() * 256);
    }
  }
  let out = '';
  for (const b of buf) {
    out += b.toString(16).padStart(2, '0');
  }
  return out;
}

/** Generate a W3C Trace Context `traceparent` header (`00-<32hex>-<16hex>-01`). */
export function generateTraceparent(flags = '01'): string {
  let traceId = randomHex(16);
  if (traceId === '0'.repeat(32)) traceId = `${'0'.repeat(31)}1`;
  let spanId = randomHex(8);
  if (spanId === '0'.repeat(16)) spanId = `${'0'.repeat(15)}1`;
  return `00-${traceId}-${spanId}-${flags}`;
}

/** Parse a Sentry DSN into its envelope endpoint, or return `null` if invalid/empty. */
export function parseSentryDsn(raw: string | undefined): ParsedSentryDsn | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const publicKey = url.username;
  const segments = url.pathname.split('/').filter(Boolean);
  const projectId = segments.pop();
  if (!publicKey || !projectId || !/^\d+$/.test(projectId)) return null;
  const pathPrefix = segments.length > 0 ? `/${segments.join('/')}` : '';
  const endpoint = `${url.protocol}//${url.host}${pathPrefix}/api/${projectId}/envelope/?sentry_key=${encodeURIComponent(publicKey)}&sentry_version=7`;
  return { endpoint, publicKey, projectId };
}

function isSensitiveKey(key: string): boolean {
  const low = key.trim().toLowerCase();
  const normalized = low.replaceAll('-', '_');
  return (
    SENSITIVE_EXACT.has(low) ||
    SENSITIVE_EXACT.has(normalized) ||
    SENSITIVE_SUFFIXES.some((suffix) => low.endsWith(suffix))
  );
}

/** Recursively strip sensitive keys (tokens, cookies, passwords, secrets) before reporting. */
export function scrubTelemetryData(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => scrubTelemetryData(item));
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      out[key] = isSensitiveKey(key) ? REDACTED : scrubTelemetryData(entry);
    }
    return out;
  }
  return value;
}

function defaultTransport(endpoint: string, payload: string): void {
  if (typeof globalThis.fetch !== 'function') return;
  void globalThis
    .fetch(endpoint, {
      method: 'POST',
      body: payload,
      headers: { 'Content-Type': 'application/x-sentry-envelope' },
      keepalive: true,
    })
    .catch(() => {
      // Telemetry failures must never disrupt the application.
    });
}

function readEnv(key: string): string | undefined {
  const env = (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env;
  return env?.[key];
}

function buildEnvelope(event: TelemetryEvent, dsn: ParsedSentryDsn): string {
  const header = JSON.stringify({
    event_id: event.event_id,
    sent_at: event.timestamp,
    dsn: `${new URL(dsn.endpoint).origin}/${dsn.projectId}`,
  });
  const itemHeader = JSON.stringify({ type: 'event' });
  const body = JSON.stringify(event);
  return `${header}\n${itemHeader}\n${body}`;
}

function normalizeError(error: unknown): { type: string; value: string } {
  if (error instanceof Error) {
    return { type: error.name || 'Error', value: error.message || String(error) };
  }
  if (typeof error === 'string') {
    return { type: 'Error', value: error };
  }
  return { type: 'Error', value: String(error) };
}

/** True when opt-in telemetry has been initialized with a valid DSN. */
export function isTelemetryEnabled(): boolean {
  return activeState !== null;
}

/**
 * Initialize opt-in frontend error telemetry from `VITE_SENTRY_DSN` (or `options.dsn`).
 * Returns a cleanup callback; when DSN is unset, attaches no listeners and makes no requests.
 */
export function initTelemetry(options: TelemetryOptions = {}): () => void {
  if (detachListeners) {
    detachListeners();
    detachListeners = null;
  }

  const parsed = parseSentryDsn(options.dsn ?? readEnv('VITE_SENTRY_DSN'));
  if (!parsed) {
    activeState = null;
    return () => {};
  }

  const release = options.release ?? readEnv('VITE_GIT_SHA');
  activeState = {
    dsn: parsed,
    environment: options.environment ?? readEnv('VITE_APP_ENV') ?? readEnv('MODE') ?? 'development',
    release: release?.trim() || undefined,
    transport: options.transport ?? defaultTransport,
  };

  if (typeof globalThis.window === 'undefined') {
    return () => {
      activeState = null;
    };
  }

  const onError = (ev: ErrorEvent) => {
    captureException(ev.error ?? new Error(ev.message || 'Unhandled error'));
  };
  const onRejection = (ev: PromiseRejectionEvent) => {
    captureException(ev.reason ?? new Error('Unhandled promise rejection'));
  };

  globalThis.window.addEventListener('error', onError);
  globalThis.window.addEventListener('unhandledrejection', onRejection);

  const cleanup = () => {
    globalThis.window.removeEventListener('error', onError);
    globalThis.window.removeEventListener('unhandledrejection', onRejection);
    activeState = null;
    if (detachListeners === cleanup) detachListeners = null;
  };
  detachListeners = cleanup;
  return cleanup;
}

/** Capture an error when telemetry is enabled; safe no-op when `VITE_SENTRY_DSN` is unset. */
export function captureException(error: unknown, context: CaptureContext = {}): boolean {
  if (!activeState) return false;
  const normalized = normalizeError(error);
  const scrubbedExtra = context.extra
    ? (scrubTelemetryData(context.extra) as Record<string, unknown>)
    : undefined;
  const scrubbedTags = context.tags
    ? (scrubTelemetryData(context.tags) as Record<string, string>)
    : undefined;

  const event: TelemetryEvent = {
    event_id: randomHex(16),
    timestamp: new Date().toISOString(),
    level: 'error',
    platform: 'javascript',
    environment: activeState.environment,
    ...(activeState.release ? { release: activeState.release } : {}),
    exception: { values: [{ type: normalized.type, value: normalized.value }] },
    ...(scrubbedTags ? { tags: scrubbedTags } : {}),
    ...(scrubbedExtra ? { extra: scrubbedExtra } : {}),
  };

  const payload = buildEnvelope(event, activeState.dsn);
  activeState.transport(activeState.dsn.endpoint, payload, event);
  return true;
}

/** Reset module state between unit tests. */
export function resetTelemetryForTest(): void {
  if (detachListeners) {
    detachListeners();
    detachListeners = null;
  }
  activeState = null;
}
