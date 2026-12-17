import './styles.css';

const API_BASE =
  (import.meta.env.VITE_PONT_API_BASE_URL as string | undefined) ?? 'http://127.0.0.1:9880/api';
const ORIGIN = /^https?:\/\//i.test(API_BASE)
  ? API_BASE.replace(/\/api\/?$/, '')
  : `${location.origin}${API_BASE.replace(/\/api\/?$/, '')}`;
const KEY_STORAGE = 'pont_gateway_key';

const app = document.querySelector<HTMLDivElement>('#app')!;

type Method = 'GET' | 'POST';
type Page = '/overview' | '/endpoints' | '/providers' | '/users' | '/groups' | '/logs' | '/docs';

interface RouteDef {
  id: string;
  method: Method;
  path: string;
  summary: string;
  body?: string;
}

interface Session {
  username: string;
  email: string;
  fullName: string;
}

interface OverviewData {
  users: number;
  requests: number;
  providersWithKeys: number;
}

interface ModelRow {
  provider: string;
  model: string;
  inputToken: string | null;
  inputCacheToken: string | null;
  outputToken: string | null;
  outputCacheToken: string | null;
  free: boolean;
}

interface KeyStatus {
  id: string;
  label: string;
  source: string;
  maskedKey?: string;
}

interface UserRow {
  username: string;
  fullName: string;
  email: string;
  calls: number;
  promptTokens: number;
  completionTokens: number;
  enabled: boolean;
  admin: boolean;
  groups?: Array<{ id: string; name: string }>;
  limits?: UsageLimits;
  usage?: UsageTotals;
}

interface GroupRow {
  id: string;
  name: string;
  description: string;
  createdAt: string;
  memberCount: number;
  usernames: string[];
  modelIds: string[];
  limits?: UsageLimits;
  usage?: UsageTotals;
}

interface UsageLimits {
  maxInputTokens: number | null;
  maxOutputTokens: number | null;
  maxInputCacheTokens: number | null;
  maxOutputCacheTokens: number | null;
  maxRequests: number | null;
  maxImageGenerationRequests: number | null;
  maxImageProcessingRequests: number | null;
}

interface UsageTotals {
  requests: number;
  inputTokens: number;
  outputTokens: number;
  inputCacheTokens: number;
  outputCacheTokens: number;
  imageGenerationRequests: number;
  imageProcessingRequests: number;
}

interface LimitsPayload {
  limits: UsageLimits;
  usage: UsageTotals;
}

interface LogRow {
  method: string;
  endpoint: string;
  model: string;
  username: string;
  ip: string;
  inputTokens: number;
  inputCacheTokens: number;
  outputTokens: number;
  outputCacheTokens: number;
  code: number;
  createdAt: string;
}

const SAMPLE_MODEL = 'ocg-kimi-k3';

const ROUTES: RouteDef[] = [
  { id: 'health', method: 'GET', path: '/health', summary: 'Liveness probe for the gateway process.' },
  { id: 'models', method: 'GET', path: '/api/v1/models', summary: 'Models from every provider that has a key.' },
  {
    id: 'chat',
    method: 'POST',
    path: '/api/v1/chat/completions',
    summary: 'OpenAI Chat Completions. The model prefix picks the provider.',
    body: `{
  "model": "${SAMPLE_MODEL}",
  "messages": [{ "role": "user", "content": "Say hi in five words." }]
}`,
  },
  {
    id: 'responses',
    method: 'POST',
    path: '/api/v1/responses',
    summary: 'OpenAI Responses API, bridged when the model needs it.',
    body: `{
  "model": "${SAMPLE_MODEL}",
  "input": "Say hi in five words."
}`,
  },
  {
    id: 'messages',
    method: 'POST',
    path: '/api/v1/messages',
    summary: 'Anthropic Messages API with matching stop reasons and usage.',
    body: `{
  "model": "${SAMPLE_MODEL}",
  "max_tokens": 64,
  "messages": [{ "role": "user", "content": "Say hi in five words." }]
}`,
  },
  {
    id: 'embeddings',
    method: 'POST',
    path: '/api/v1/embeddings',
    summary: 'OpenAI Embeddings, passed through to the routed provider.',
    body: `{
  "model": "or-openai-text-embedding-3-small",
  "input": "Pont is a gateway."
}`,
  },
];

const NAV: Array<{ path: Page; label: string; icon: string }> = [
  { path: '/overview', label: 'Overview', icon: 'overview' },
  { path: '/endpoints', label: 'Endpoints', icon: 'endpoints' },
  { path: '/providers', label: 'Providers', icon: 'providers' },
  { path: '/users', label: 'Users', icon: 'users' },
  { path: '/groups', label: 'Groups', icon: 'layers' },
  { path: '/logs', label: 'Logs', icon: 'logs' },
  { path: '/docs', label: 'Docs', icon: 'book' },
];

const ICON_PATHS: Record<string, string> = {
  overview: '<rect x="3" y="3" width="7" height="7" rx="2"/><rect x="14" y="3" width="7" height="7" rx="2"/><rect x="3" y="14" width="7" height="7" rx="2"/><rect x="14" y="14" width="7" height="7" rx="2"/>',
  endpoints: '<path d="m4 17 6-6-6-6"/><path d="M12 19h8"/>',
  providers: '<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  layers: '<path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z"/><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65"/><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65"/>',
  logs: '<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>',
  book: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  key: '<circle cx="7.5" cy="15.5" r="4.5"/><path d="m21 3-9.5 9.5"/><path d="m15.5 8.5 3 3"/>',
  copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  chevron: '<path d="m9 18 6-6-6-6"/>',
  arrowLeft: '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
  trash: '<path d="M3 6h18"/><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"/><path d="m19 6-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/>',
  mail: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="m22 7-10 6L2 7"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/>',
  eyeOff: '<path d="m3 3 18 18"/><path d="M10.6 6.1A10.9 10.9 0 0 1 12 6c6.5 0 10 6 10 6a18 18 0 0 1-3 3.6"/><path d="M6.4 6.6A18 18 0 0 0 2 12s3.5 6 10 6a10.7 10.7 0 0 0 5-.9"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
  check: '<path d="m20 6-11 11-5-5"/>',
  arrow: '<path d="M7 17 17 7"/><path d="M8 7h9v9"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  bolt: '<path d="M13 2 4 14h7l-1 8 9-12h-7l1-8z"/>',
  alert: '<path d="M10.3 3.9 1.9 18a2 2 0 0 0 1.7 3h16.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  code: '<path d="m16 18 6-6-6-6"/><path d="m8 6-6 6 6 6"/>',
  gauge: '<path d="M12 14a2 2 0 1 0 0-4 2 2 0 0 0 0 4z"/><path d="m13.4 10.6 4.3-4.3"/><path d="M20.8 18a9 9 0 1 0-17.6 0"/>',
};

function icon(name: string, size = 18): string {
  return `<svg class="ico" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON_PATHS[name] ?? ''}</svg>`;
}

/** Compact bridge mark derived from the Pont logo. */
function brandMark(size = 24): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 40 40" fill="none" stroke="currentColor" aria-hidden="true">
    <path d="M4.5 30.5C4.5 20.8 11.4 13 20 13s15.5 7.8 15.5 17.5" stroke-width="2.6" stroke-linecap="round"/>
    <path d="M2.5 30.5h35" stroke-width="2.2" stroke-linecap="round" opacity=".7"/>
    <path d="M12 30.5c0-5.4 3.6-9.5 8-9.5s8 4.1 8 9.5" stroke-width="1.5" stroke-linecap="round" opacity=".5"/>
  </svg>`;
}

function el(html: string): HTMLElement {
  const template = document.createElement('template');
  template.innerHTML = html.trim();
  return template.content.firstElementChild as HTMLElement;
}

function esc(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function route(): Page {
  // Public docs live on the real path /docs (see render()); console pages keep hash routing.
  if (/^\/docs\/?$/.test(location.pathname)) return '/docs';
  const hash = location.hash.replace(/^#/, '') || '/overview';
  const path = hash.split('?')[0];
  return NAV.some((item) => item.path === path) ? (path as Page) : '/overview';
}

function queryParam(name: string): string {
  const query = location.hash.split('?')[1] ?? '';
  return new URLSearchParams(query).get(name) ?? '';
}

function storedKey(): string {
  try {
    return localStorage.getItem(KEY_STORAGE) ?? '';
  } catch {
    return '';
  }
}

function saveKey(value: string): void {
  try {
    localStorage.setItem(KEY_STORAGE, value.trim());
  } catch {
    /* private mode */
  }
}

async function adminFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  return fetch(`/api/admin${path}`, { ...init, headers, credentials: 'include' });
}

function apiMessage(body: unknown, fallback: string): string {
  if (body && typeof body === 'object') {
    const record = body as Record<string, unknown>;
    const nested = record.error;
    if (nested && typeof nested === 'object' && typeof (nested as Record<string, unknown>).message === 'string') {
      return (nested as Record<string, unknown>).message as string;
    }
    const message = record.message;
    if (typeof message === 'string') return message;
    if (Array.isArray(message) && typeof message[0] === 'string') return message[0];
  }
  return fallback;
}

async function readJson<T>(response: Response): Promise<T | undefined> {
  try {
    return (await response.json()) as T;
  } catch {
    return undefined;
  }
}

function toast(message: string, tone: 'success' | 'error' = 'success'): void {
  let stack = document.querySelector<HTMLElement>('.toast-stack');
  if (!stack) {
    stack = el('<div class="toast-stack" role="status" aria-live="polite"></div>');
    document.body.append(stack);
  }
  const item = el(
    `<div class="toast ${tone}">${icon(tone === 'success' ? 'check' : 'alert', 16)}<span>${esc(message)}</span></div>`,
  );
  stack.append(item);
  window.setTimeout(() => {
    item.classList.add('leaving');
    window.setTimeout(() => item.remove(), 220);
  }, 3200);
}

function fmtNum(value: number): string {
  return new Intl.NumberFormat('en-US').format(value);
}

function tokens(count: number, cache: number): string {
  const main = count >= 1000 ? `${(count / 1000).toFixed(1)}k` : fmtNum(count);
  return cache > 0 ? `${main} · ${cache >= 1000 ? `${(cache / 1000).toFixed(1)}k` : fmtNum(cache)} cache` : main;
}

function priceCell(perToken: string | null, cache: string | null): string {
  if (!perToken) return '—';
  const main = Number(perToken) * 1_000_000;
  const cachePart = cache ? Number(cache) * 1_000_000 : 0;
  return Number(cachePart.toFixed(2)) > 0
    ? `$${main.toFixed(2)} · cache $${cachePart.toFixed(2)}`
    : `$${main.toFixed(2)}`;
}

function stamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`;
}

function relative(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const diff = Date.now() - date.getTime();
  const min = Math.round(diff / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min}m ago`;
  const hours = Math.round(min / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days}d ago`;
  return stamp(iso);
}

function initials(name: string, fallback: string): string {
  const source = (name || fallback || '?').trim();
  const parts = source.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return source.slice(0, 2).toUpperCase();
}

function providerClass(label: string): string {
  const key = label.toLowerCase();
  if (key.includes('openrouter')) return 'is-openrouter';
  if (key.includes('zen')) return 'is-zen';
  if (key.includes('go')) return 'is-go';
  return 'is-default';
}

function statusClass(code: number): string {
  if (code >= 200 && code < 300) return 'good';
  if (code >= 400 && code < 500) return 'warn';
  return 'bad';
}

function emptyState(title: string, body: string, iconName = 'gauge'): string {
  return `<div class="empty">${icon(iconName, 26)}<strong>${esc(title)}</strong><p>${esc(body)}</p></div>`;
}

interface ModalHandle {
  root: HTMLElement;
  body: HTMLElement;
  close: () => void;
}

function openModal(options: { title: string; subtitle?: string; wide?: boolean }): ModalHandle {
  const overlay = el(`
    <div class="modal-overlay">
      <div class="modal${options.wide ? ' modal-wide' : ''}" role="dialog" aria-modal="true" aria-labelledby="modal-title">
        <header class="modal-head">
          <div>
            <h2 id="modal-title">${esc(options.title)}</h2>
            ${options.subtitle ? `<p>${esc(options.subtitle)}</p>` : ''}
          </div>
          <button type="button" class="icon-btn" data-close aria-label="Close">${icon('x')}</button>
        </header>
        <div class="modal-body"></div>
      </div>
    </div>
  `);
  document.body.append(overlay);
  document.body.classList.add('modal-open');
  const close = () => {
    overlay.remove();
    document.body.classList.remove('modal-open');
    document.removeEventListener('keydown', onKey);
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.key === 'Escape') close();
  };
  document.addEventListener('keydown', onKey);
  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) close();
  });
  overlay.querySelector('[data-close]')?.addEventListener('click', close);
  const body = overlay.querySelector<HTMLElement>('.modal-body')!;
  return { root: overlay, body, close };
}

let session: Session | null = null;
let renderSeq = 0;

async function loadSession(): Promise<Session | null> {
  try {
    const response = await adminFetch('/session');
    if (!response.ok) return null;
    return (await readJson<Session>(response)) ?? null;
  } catch {
    return null;
  }
}

function renderLogin(errorText = ''): HTMLElement {
  const wrap = el(`
    <div class="auth">
      <div class="auth-aurora" aria-hidden="true"></div>
      <form class="auth-card" id="login-form" novalidate>
        <div class="auth-brand">
          <span class="brand-tile">${brandMark(26)}</span>
          <div class="auth-brand-text">
            <strong>Pont</strong>
            <span>Gateway console</span>
          </div>
        </div>
        <div class="auth-intro">
          <span class="eyebrow">Admin access</span>
          <h1>Welcome back</h1>
          <p>Sign in to manage credentials, accounts and gateway traffic.</p>
        </div>
        <label for="login-user">Email</label>
        <div class="input-wrap">
          ${icon('mail', 16)}
          <input id="login-user" type="email" autocomplete="username" placeholder="you@company.com" value="admin@pont.local" />
        </div>
        <label for="login-pass">Password</label>
        <div class="input-wrap">
          ${icon('lock', 16)}
          <input id="login-pass" type="password" autocomplete="current-password" placeholder="Enter your password" />
          <button type="button" class="input-action" id="toggle-pass" aria-label="Show password">${icon('eye', 16)}</button>
        </div>
        <p class="auth-error" id="login-error" ${errorText ? '' : 'hidden'}>${esc(errorText)}</p>
        <button type="submit" class="btn btn-primary btn-block" id="login-submit">Sign in ${icon('arrow', 16)}</button>
        <p class="auth-foot">
          <span class="dot-live"></span> Unified bridge to OpenCode Go and OpenRouter ·
          <a class="text-link" href="/docs">API documentation</a>
        </p>
      </form>
    </div>
  `);
  const password = wrap.querySelector<HTMLInputElement>('#login-pass')!;
  wrap.querySelector('#toggle-pass')!.addEventListener('click', (event) => {
    const button = event.currentTarget as HTMLButtonElement;
    const showing = password.type === 'text';
    password.type = showing ? 'password' : 'text';
    button.innerHTML = icon(showing ? 'eye' : 'eyeOff', 16);
    button.setAttribute('aria-label', showing ? 'Show password' : 'Hide password');
    password.focus();
  });
  const form = wrap.querySelector<HTMLFormElement>('#login-form')!;
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void (async () => {
      const email = wrap.querySelector<HTMLInputElement>('#login-user')!.value.trim();
      const pass = password.value;
      const error = wrap.querySelector<HTMLElement>('#login-error')!;
      const submit = wrap.querySelector<HTMLButtonElement>('#login-submit')!;
      if (!email || !pass) {
        error.hidden = false;
        error.textContent = 'Enter your email and password.';
        return;
      }
      submit.disabled = true;
      submit.innerHTML = 'Signing in…';
      error.hidden = true;
      try {
        const response = await adminFetch('/login', {
          method: 'POST',
          body: JSON.stringify({ username: email, password: pass }),
        });
        if (!response.ok) {
          const body = await readJson<unknown>(response);
          error.hidden = false;
          error.textContent = apiMessage(body, 'Sign in failed. Check your credentials.');
          submit.disabled = false;
          submit.innerHTML = `Sign in ${icon('arrow', 16)}`;
          return;
        }
        session = (await readJson<Session>(response)) ?? null;
        if (!session) {
          error.hidden = false;
          error.textContent = 'Unexpected response from the gateway.';
          submit.disabled = false;
          submit.innerHTML = `Sign in ${icon('arrow', 16)}`;
          return;
        }
        if (location.hash !== '#/overview') {
          location.hash = '#/overview';
        }
        await render();
      } catch {
        error.hidden = false;
        error.textContent = 'Cannot reach the gateway. Is the API running?';
        submit.disabled = false;
        submit.innerHTML = `Sign in ${icon('arrow', 16)}`;
      }
    })();
  });
  window.setTimeout(() => wrap.querySelector<HTMLInputElement>('#login-pass')?.focus(), 50);
  return wrap;
}

function renderShell(page: (typeof NAV)[number]): { shell: HTMLElement; main: HTMLElement } {
  const name = session?.fullName || session?.username || 'Admin';
  const meta = session?.email || session?.username || '';
  const shell = el(`
    <div class="shell">
      <aside class="sidebar">
        <a class="brand" href="#/overview" aria-label="Pont overview">
          <span class="brand-tile">${brandMark(24)}</span>
          <span class="brand-text"><strong>Pont</strong><span>Gateway</span></span>
        </a>
        <nav class="nav" aria-label="Main navigation">
          <span class="nav-label">Console</span>
          ${NAV.map(
            (item) => `
            <a class="nav-link${page.path === item.path ? ' active' : ''}" href="#${item.path}" title="${esc(item.label)}" aria-label="${esc(item.label)}">
              ${icon(item.icon, 17)}<span>${item.label}</span>
            </a>`,
          ).join('')}
        </nav>
        <div class="sidebar-foot">
          <div class="account">
            <span class="avatar">${esc(initials(name, 'A'))}</span>
            <span class="account-text"><strong>${esc(name)}</strong><span>${esc(meta)}</span></span>
          </div>
          <button type="button" class="icon-btn" id="logout" aria-label="Sign out" title="Sign out">${icon('logout', 17)}</button>
        </div>
      </aside>
      <div class="workspace">
        <main class="content" id="main"></main>
      </div>
    </div>
  `);
  shell.querySelector('#logout')?.addEventListener('click', () => {
    void (async () => {
      try {
        await adminFetch('/logout', { method: 'POST' });
      } catch {
        /* ignore */
      }
      session = null;
      toast('Signed out');
      await render();
    })();
  });
  return { shell, main: shell.querySelector<HTMLElement>('#main')! };
}

async function render(): Promise<void> {
  const seq = ++renderSeq;
  const path = route();
  // Docs are public reference material for pont_sk_ holders, who have no console login — no session check.
  if (path === '/docs') {
    document.title = 'Pont · API documentation';
    app.innerHTML = '';
    app.append(renderDocs());
    return;
  }
  document.title = 'Pont · Gateway console';
  if (!session) {
    session = await loadSession();
  }
  if (seq !== renderSeq) return;
  app.innerHTML = '';
  if (!session) {
    app.append(renderLogin());
    return;
  }
  const page = NAV.find((item) => item.path === path) ?? NAV[0];
  const { shell, main } = renderShell(page);
  app.append(shell);
  const loading = el(`<div class="loading-page"><span class="spinner"></span><p>Loading ${esc(page.label.toLowerCase())}…</p></div>`);
  main.append(loading);
  try {
    let content: HTMLElement;
    if (path === '/overview') content = await renderOverview();
    else if (path === '/endpoints') content = await renderEndpoints();
    else if (path === '/providers') content = await renderProviders();
    else if (path === '/users') {
      const manageUsername = queryParam('username');
      content = manageUsername ? await renderManageUser(manageUsername) : await renderUsers();
    }
    else if (path === '/groups') content = await renderGroups();
    else content = await renderLogs(queryParam('username'));
    if (seq !== renderSeq) return;
    loading.replaceWith(content);
  } catch (error) {
    if (seq !== renderSeq) return;
    loading.replaceWith(
      el(
        `<div class="panel error-panel">${icon('alert', 22)}<div><strong>Could not load this page</strong><p>${esc(error instanceof Error ? error.message : 'Unknown error')}</p></div><button class="btn btn-secondary" id="retry">Retry</button></div>`,
      ),
    );
    main.querySelector('#retry')?.addEventListener('click', () => void render());
  }
}

/* -------------------------------------------------------------------- docs */

const DOCS_BASE = `${location.origin}/v1`;

function docsCode(lang: string, code: string): string {
  return `<div class="docs-code"><div class="docs-code-head"><span>${esc(lang)}</span><button type="button" class="docs-copy" aria-label="Copy code example">${icon('copy', 14)}</button></div><pre>${esc(code)}</pre></div>`;
}

const DOCS_NAV: Array<{ group: string; links: Array<{ id: string; label: string }> }> = [
  {
    group: 'Getting started',
    links: [
      { id: 'introduction', label: 'Introduction' },
      { id: 'quickstart', label: 'Quickstart' },
      { id: 'authentication', label: 'Authentication' },
    ],
  },
  {
    group: 'API reference',
    links: [
      { id: 'models', label: 'Models' },
      { id: 'chat-completions', label: 'Chat Completions' },
      { id: 'responses', label: 'Responses' },
      { id: 'messages', label: 'Messages' },
      { id: 'embeddings', label: 'Embeddings' },
      { id: 'catalog', label: 'Catalog endpoints' },
    ],
  },
  {
    group: 'Concepts',
    links: [
      { id: 'sessions', label: 'Sessions & caching' },
      { id: 'errors', label: 'Errors' },
      { id: 'limits', label: 'Limits' },
    ],
  },
  {
    group: 'Client setup',
    links: [{ id: 'clients', label: 'SDKs & tools' }],
  },
];

function docsAnchor(id: string, label: string): string {
  return `<a href="#${id}" data-docs-anchor="${id}">${esc(label)}</a>`;
}

function renderDocs(): HTMLElement {
  const base = DOCS_BASE;
  const curl = (path: string, body: string) =>
    docsCode(
      'bash · curl',
      `curl ${base}${path} \\
  -H "Authorization: Bearer $PONT_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '${body}'`,
    );
  const endpointRows = ROUTES.map(
    (routeDef) => `<tr>
      <td><span class="method ${routeDef.method.toLowerCase()}">${routeDef.method}</span><code class="mono">${esc(routeDef.path.replace('/api/v1', '/v1'))}</code></td>
      <td>${esc(routeDef.summary)}</td>
    </tr>`,
  ).join('');

  const root = el(`
    <div class="docs">
      <div class="docs-layout">
        <aside class="docs-side">
          <div class="input-wrap small">
            ${icon('search', 15)}
            <input id="docs-search" type="search" placeholder="Search documentation…" aria-label="Search documentation" />
          </div>
          <nav aria-label="Documentation sections">
            ${DOCS_NAV.map(
              (section) => `<div class="docs-nav-group">
                <span class="nav-label">${esc(section.group)}</span>
                ${section.links.map((link) => docsAnchor(link.id, link.label)).join('')}
              </div>`,
            ).join('')}
          </nav>
        </aside>

        <article class="docs-main">
          <section class="docs-section docs-hero" id="introduction">
            <span class="eyebrow">Pont documentation</span>
            <h1>One gateway for OpenCode Go and OpenRouter</h1>
            <p class="docs-lead">
              Pont exposes the OpenCode Go and OpenRouter API standards on a single base URL with a per-user
              gateway key. Send standard requests, stream responses, and let the model id pick the provider —
              upstream keys never leave the server.
            </p>
            <div class="docs-card-grid">
              <div class="docs-card">
                <h3>Pass-through first</h3>
                <p>Same-protocol calls are forwarded unchanged — only the model id is rewritten. Status, headers, bodies and SSE keep-alive comments reach you as-is.</p>
              </div>
              <div class="docs-card">
                <h3>Bridge only when needed</h3>
                <p>An OpenCode Go model serves exactly one protocol. When your client speaks another, Pont translates Chat, Messages and Responses in both directions — streaming, tools, images, reasoning and usage included.</p>
              </div>
              <div class="docs-card">
                <h3>Api keys stay server-side</h3>
                <p>You authenticate with a <code>pont_sk_…</code> key issued from the Pont panel. Upstream account administration is never exposed.</p>
              </div>
            </div>
          </section>

          <section class="docs-section" id="quickstart">
            <h2>Quickstart</h2>
            <ol class="docs-steps">
              <li><strong>Get a gateway key</strong> — an admin issues your <code>pont_sk_…</code> key from the Pont panel (Users).</li>
              <li><strong>Point your client at Pont</strong> — set the base URL to <code class="mono">${esc(base)}</code>.</li>
              <li><strong>Pick a model from <code>GET /v1/models</code></strong> and make your first call:</li>
            </ol>
            ${curl('/chat/completions', `{\n  "model": "ocg-kimi-k3",\n  "messages": [{ "role": "user", "content": "Say hi in five words." }]\n}`)}
            <div class="docs-callout">
              <h3>Endpoint summary</h3>
              <div class="table-wrap"><table class="data-table"><tbody>${endpointRows}</tbody></table></div>
              <p>Every <code>/v1/…</code> route also works as <code>/api/v1/…</code>.</p>
            </div>
          </section>

          <section class="docs-section" id="authentication">
            <h2>Authentication</h2>
            <p>Send your gateway key as a bearer token. Anthropic-style clients may send <code>x-api-key</code> instead — Pont accepts both. Console session tokens are rejected on the gateway.</p>
            ${docsCode('http', `Authorization: Bearer pont_sk_…\n# or, for Anthropic SDKs:\nx-api-key: pont_sk_…`)}
            <p>Model access is per user, plus any models granted to groups you belong to: <code>GET /v1/models</code> only lists models an admin assigned to you, and calls to other models are rejected.</p>
          </section>

          <section class="docs-section" id="models">
            <h2>Models</h2>
            <p><code>GET /v1/models</code> merges every configured provider into one OpenRouter-shaped list and accepts the OpenRouter query language — <code>q</code>, <code>output_modalities</code>, <code>input_modalities</code>, <code>supported_parameters</code>, <code>context</code>, <code>min_price</code>, <code>max_price</code>, <code>sort</code>, <code>limit</code>, <code>offset</code>.</p>
            ${docsCode('bash · curl', `curl "${base}/models?supported_parameters=tools&limit=20" \\\n  -H "Authorization: Bearer $PONT_API_KEY"`)}
            <h3>Model ids</h3>
            <div class="table-wrap"><table class="data-table">
              <thead><tr><th>Style</th><th>Examples</th><th>Notes</th></tr></thead>
              <tbody>
                <tr><td>Pont ids</td><td class="mono">ocg-kimi-k3 · or-anthropic-claude-sonnet-4.5</td><td>Unambiguous across providers — recommended for client config.</td></tr>
                <tr><td>Native ids</td><td class="mono">kimi-k3 · anthropic/claude-sonnet-4.5</td><td>Matched against the cached catalogs; ids returned by <code>/models</code> always map back exactly.</td></tr>
              </tbody>
            </table></div>
            <p>Rows carry <code>supported_parameters</code> (for example <code>tools</code>), <code>architecture</code> modalities, context length and pricing — clients such as OpenClaw use these fields to decide tool and vision support.</p>
          </section>

          <section class="docs-section" id="chat-completions">
            <h2>Chat Completions</h2>
            <p><code>POST /v1/chat/completions</code> — the OpenAI Chat Completions surface used by most clients (<code>openai-completions</code> transports). Streaming (<code>"stream": true</code>), tools, structured outputs and vision are preserved; OpenCode Go models that natively speak Messages or Responses are bridged.</p>
            ${curl('/chat/completions', `{\n  "model": "ocg-kimi-k3",\n  "messages": [{ "role": "user", "content": "Say hi in five words." }],\n  "stream": true\n}`)}
          </section>

          <section class="docs-section" id="responses">
            <h2>Responses</h2>
            <p><code>POST /v1/responses</code> — the OpenAI Responses surface (<code>openai-responses</code> transports, e.g. Codex). Pont bridges to the model's declared upstream API when needed and translates errors into the Responses error shape.</p>
            ${curl('/responses', `{\n  "model": "ocg-kimi-k3",\n  "input": "Say hi in five words."\n}`)}
          </section>

          <section class="docs-section" id="messages">
            <h2>Messages</h2>
            <p><code>POST /v1/messages</code> — the Anthropic Messages surface (<code>anthropic-messages</code> transports, e.g. Claude Code). Stop reasons and usage/cache counters are preserved across the bridge, and errors use the Anthropic envelope.</p>
            ${curl('/messages', `{\n  "model": "ocg-kimi-k3",\n  "max_tokens": 64,\n  "messages": [{ "role": "user", "content": "Say hi in five words." }]\n}`)}
            <p><code>POST /v1/messages/count_tokens</code> is available for Messages-native OpenCode Go models; OpenRouter does not expose token counting.</p>
          </section>

          <section class="docs-section" id="embeddings">
            <h2>Embeddings</h2>
            <p><code>POST /v1/embeddings</code> — OpenAI-shaped embeddings for memory search and indexing. <code>input</code> accepts a string or an array of strings.</p>
            ${curl('/embeddings', `{\n  "model": "or-openai-text-embedding-3-small",\n  "input": "Pont is a gateway."\n}`)}
          </section>

          <section class="docs-section" id="catalog">
            <h2>Catalog endpoints</h2>
            <p>OpenRouter-shaped catalog routes, proxied with the server-side upstream key:</p>
            <div class="table-wrap"><table class="data-table"><tbody>
              <tr><td><span class="method get">GET</span><code class="mono">/v1/models/user</code></td><td>Same merged model list as <code>/v1/models</code>.</td></tr>
              <tr><td><span class="method get">GET</span><code class="mono">/v1/models/count</code></td><td>Number of models available to you.</td></tr>
              <tr><td><span class="method get">GET</span><code class="mono">/v1/models/{author}/{slug}/endpoints</code></td><td>Provider endpoints for one OpenRouter model.</td></tr>
              <tr><td><span class="method get">GET</span><code class="mono">/v1/providers</code></td><td>OpenRouter provider metadata.</td></tr>
              <tr><td><span class="method get">GET</span><code class="mono">/v1/endpoints/zdr</code></td><td>Zero-data-retention endpoints.</td></tr>
              <tr><td><span class="method get">GET</span><code class="mono">/v1/generation?id=…</code></td><td>Cost and token counts for one generation.</td></tr>
            </tbody></table></div>
          </section>

          <section class="docs-section" id="sessions">
            <h2>Sessions &amp; caching</h2>
            <p>OpenCode Go routes chat, responses and messages by conversation. Pont preserves your native session headers and attribution headers, and honors <code>session_id</code> / <code>prompt_cache_key</code> in the request body. Without any of these it derives a stable id from the conversation's first user message, so prompt caching keeps working.</p>
            ${docsCode('http', `x-opencode-session: <conversation-id>\n# native headers are preserved, never shadowed:\n# x-claude-code-session-id · session_id · x-session-id\n# x-session-affinity · x-conversation-id\n# OpenRouter attribution (forwarded):\n# HTTP-Referer · X-OpenRouter-Title · X-OpenRouter-Categories`)}
            <p>Your <code>User-Agent</code> is forwarded upstream; Pont's own user agent is only a fallback.</p>
          </section>

          <section class="docs-section" id="errors">
            <h2>Errors</h2>
            <p>Errors match the skin you called — status codes and upstream headers such as <code>Retry-After</code> and <code>X-Generation-Id</code> are preserved.</p>
            <div class="table-wrap"><table class="data-table">
              <thead><tr><th>Route skin</th><th>Shape</th></tr></thead>
              <tbody>
                <tr><td><code>Chat Completions · Embeddings · catalog</code></td><td class="mono">{ "error": { "code", "message", "metadata": { "error_type" } } }</td></tr>
                <tr><td><code>Responses</code></td><td class="mono">{ "error": { "code", "message", "error_type" } }</td></tr>
                <tr><td><code>Messages</code></td><td class="mono">{ "type": "error", "error": { "type", "message" }, "request_id" }</td></tr>
              </tbody>
            </table></div>
          </section>

          <section class="docs-section" id="limits">
            <h2>Limits</h2>
            <div class="docs-callout docs-callout-warn">
              <ul>
                <li>Upstream account administration (<code>/credits</code>, <code>/key(s)</code>, guardrails, BYOK, workspaces, batches, files) is deliberately not exposed — the gateway holds the admin's upstream credentials.</li>
                <li>Image, video and audio generation endpoints are not covered yet.</li>
                <li>Admins can cap each user and group on lifetime input tokens, output tokens, input/output cache tokens, total requests, image-generation requests and image-processing requests (Users / Groups pages). An exhausted cap rejects matching requests with <code>429</code> in your API skin; image caps only gate requests that actually generate or send images. The Overview page monitors every capped counter against its limit.</li>
                <li><code>/messages/count_tokens</code> only works for Messages-native OpenCode Go models.</li>
              </ul>
            </div>
          </section>

          <section class="docs-section" id="clients">
            <h2>SDKs &amp; tools</h2>
            <h3>OpenAI / OpenRouter SDKs</h3>
            ${docsCode('TypeScript', `import OpenAI from "openai";

const client = new OpenAI({ baseURL: "${base}", apiKey: process.env.PONT_API_KEY });
const result = await client.chat.completions.create({
  model: "anthropic/claude-sonnet-4.5", // any id from GET /v1/models
  messages: [{ role: "user", content: "Hi" }],
});`)}
            <h3>Claude Code (Anthropic Messages)</h3>
            ${docsCode('bash', `export ANTHROPIC_BASE_URL=${location.origin}\nexport ANTHROPIC_API_KEY=<your pont_sk_… key>\n# Use a Messages-native model, or a Pont id such as ocg-claude-haiku-5-5.`)}
            <h3>OpenCode (native OpenCode Go provider)</h3>
            ${docsCode('json', `{\n  "provider": {\n    "opencode-go": {\n      "npm": "@ai-sdk/openai-compatible",\n      "options": { "baseURL": "${base}", "apiKey": "{env:PONT_API_KEY}" }\n    }\n  },\n  "model": "opencode-go/kimi-k3"\n}`)}
            <h3>Codex (Responses API)</h3>
            ${docsCode('toml', `# ~/.codex/config.toml\nmodel = "grok-4.7"\nmodel_provider = "pont"\n\n[model_providers.pont]\nname = "Pont"\nbase_url = "${base}"\nenv_key = "PONT_API_KEY"\nwire_api = "responses"`)}
            <h3>OpenClaw (custom provider)</h3>
            ${docsCode('json5', `{\n  models: {\n    providers: {\n      pont: {\n        baseUrl: "${base}",\n        apiKey: "$PONT_API_KEY",\n        api: "openai-completions", // or "openai-responses" / "anthropic-messages"\n      },\n    },\n  },\n  agents: { defaults: { model: { primary: "pont/ocg-kimi-k3" } } },\n}`)}
          </section>

          <footer class="docs-foot">
            <p>Pont · Unified bridge to <a href="https://opencode.ai/docs/go" target="_blank" rel="noreferrer">OpenCode Go</a> and <a href="https://openrouter.ai/docs/api_reference/overview" target="_blank" rel="noreferrer">OpenRouter</a></p>
          </footer>
        </article>

        <aside class="docs-toc" aria-label="On this page">
          <span class="nav-label">On this page</span>
          ${DOCS_NAV.flatMap((section) => section.links).map((link) => docsAnchor(link.id, link.label)).join('')}
        </aside>
      </div>
    </div>
  `);

  root.querySelectorAll<HTMLAnchorElement>('[data-docs-anchor]').forEach((anchor) => {
    anchor.addEventListener('click', (event) => {
      event.preventDefault();
      const id = anchor.dataset.docsAnchor ?? '';
      document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      // Path stays /docs, so a reload or copy-paste keeps the reader on these docs, not the console router.
      history.replaceState(null, '', `/docs#${id}`);
    });
  });

  root.querySelectorAll<HTMLButtonElement>('.docs-copy').forEach((button) => {
    button.addEventListener('click', () => {
      const value =
        button.dataset.copyValue ?? button.closest('.docs-code')?.querySelector('pre')?.textContent ?? '';
      void navigator.clipboard?.writeText(value).then(() => toast('Copied to clipboard'));
    });
  });

  const search = root.querySelector<HTMLInputElement>('#docs-search')!;
  search.addEventListener('input', () => {
    const query = search.value.trim().toLowerCase();
    root.querySelectorAll<HTMLElement>('.docs-nav-group').forEach((group) => {
      let visible = 0;
      group.querySelectorAll<HTMLAnchorElement>('a').forEach((link) => {
        const show = !query || link.textContent.toLowerCase().includes(query);
        link.classList.toggle('hidden', !show);
        if (show) visible += 1;
      });
      group.classList.toggle('hidden', visible === 0);
    });
  });

  const spy = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        root.querySelectorAll(`[data-docs-anchor="${entry.target.id}"]`).forEach((link) => {
          root.querySelectorAll('[data-docs-anchor]').forEach((other) => other.classList.remove('active'));
          link.classList.add('active');
        });
      }
    },
    { rootMargin: '-25% 0px -65% 0px' },
  );
  root.querySelectorAll('.docs-section').forEach((section) => spy.observe(section));

  return root;
}

/* ------------------------------------------------------------------ overview */

async function renderOverview(): Promise<HTMLElement> {
  const [overview, keys, logs, models, usersPayload, groupsPayload] = await Promise.all([
    adminFetch('/overview').then((r) => readJson<OverviewData>(r)),
    adminFetch('/provider-keys').then((r) => readJson<KeyStatus[]>(r)),
    adminFetch('/logs?limit=8').then((r) => readJson<{ total: number; items: LogRow[] }>(r)),
    adminFetch('/models').then((r) => readJson<{ rows: ModelRow[] }>(r)),
    adminFetch('/users').then((r) => readJson<{ users: UserRow[] }>(r)),
    adminFetch('/groups').then((r) => readJson<{ groups: GroupRow[] }>(r)),
  ]);
  const data = overview ?? { users: 0, requests: 0, providersWithKeys: 0 };
  const keyRows = keys ?? [];
  const connected = keyRows.filter((key) => key.source !== 'none').length;
  const rows = logs?.items ?? [];
  const modelCount = models?.rows.length ?? 0;
  const monitored: Array<CappedCounter & { scope: string; name: string }> = [
    ...(usersPayload?.users ?? []).flatMap((user) =>
      cappedCounters(user.limits, user.usage).map((counter) => ({ ...counter, scope: 'User', name: user.username })),
    ),
    ...(groupsPayload?.groups ?? []).flatMap((group) =>
      cappedCounters(group.limits, group.usage).map((counter) => ({ ...counter, scope: 'Group', name: group.name })),
    ),
  ].sort((a, b) => b.ratio - a.ratio);
  const atRisk = monitored.filter((counter) => counter.ratio >= 0.8).length;

  const stats = [
    { label: 'Requests', value: fmtNum(data.requests), hint: 'all time', icon: 'logs' },
    { label: 'Users', value: fmtNum(data.users), hint: 'with gateway access', icon: 'users' },
    { label: 'Providers', value: `${connected}<span class="stat-of">/${keyRows.length}</span>`, hint: 'connected upstreams', icon: 'providers' },
    { label: 'Models', value: fmtNum(modelCount), hint: 'available to route', icon: 'bolt' },
  ];

  return el(`
    <div class="page">
      <section class="stat-grid">
        ${stats
          .map(
            (stat) => `
          <article class="stat-card">
            <span class="stat-icon">${icon(stat.icon, 18)}</span>
            <span class="stat-label">${esc(stat.label)}</span>
            <span class="stat-value">${stat.value}</span>
            <span class="stat-hint">${esc(stat.hint)}</span>
          </article>`,
          )
          .join('')}
      </section>

      <div class="overview-grid">
        <section class="panel">
          <div class="panel-head">
            <div><h2>Recent activity</h2><p>Latest calls through the gateway</p></div>
            <a class="text-link" href="#/logs">View all ${icon('chevron', 14)}</a>
          </div>
          ${
            rows.length
              ? `<div class="table-wrap"><table class="data-table activity-table">
                  <thead><tr><th>Status</th><th>Endpoint</th><th>Model</th><th>User</th><th class="num">Tokens</th><th class="num">When</th></tr></thead>
                  <tbody>
                    ${rows
                      .map(
                        (row) => `<tr>
                        <td><span class="pill ${statusClass(row.code)}">${esc(row.code)}</span></td>
                        <td><span class="method ${row.method === 'GET' ? 'get' : 'post'}">${esc(row.method)}</span><span class="mono ellipsis">${esc(row.endpoint)}</span></td>
                        <td class="mono ellipsis">${esc(row.model || '—')}</td>
                        <td>${esc(row.username)}</td>
                        <td class="num mono">${esc(tokens(row.inputTokens + row.outputTokens, row.inputCacheTokens + row.outputCacheTokens))}</td>
                        <td class="num dim" title="${esc(stamp(row.createdAt))}">${esc(relative(row.createdAt))}</td>
                      </tr>`,
                      )
                      .join('')}
                  </tbody>
                </table></div>`
              : emptyState('No requests yet', 'Send a test call from the Endpoints page to see traffic here.', 'logs')
          }
        </section>

        <div class="stack">
          <section class="panel">
            <div class="panel-head">
              <div><h2>Providers</h2><p>Credential status</p></div>
              <a class="text-link" href="#/providers">Manage ${icon('chevron', 14)}</a>
            </div>
            <ul class="provider-list">
              ${keyRows
                .map(
                  (key) => `<li>
                    <span class="status-dot ${key.source !== 'none' ? 'on' : 'off'}"></span>
                    <span class="provider-name">${esc(key.label)}</span>
                    <span class="dim mono">${esc(key.maskedKey ?? (key.source === 'none' ? 'not set' : 'env'))}</span>
                  </li>`,
                )
                .join('')}
            </ul>
          </section>

          <section class="panel quick-panel">
            <div class="panel-head"><div><h2>Quick actions</h2><p>Common admin tasks</p></div></div>
            <a class="quick-link" href="#/endpoints">${icon('bolt', 16)}<span>Send a test request</span>${icon('chevron', 14)}</a>
            <a class="quick-link" href="#/users">${icon('users', 16)}<span>Manage user access</span>${icon('chevron', 14)}</a>
            <a class="quick-link" href="#/groups">${icon('layers', 16)}<span>Manage user groups</span>${icon('chevron', 14)}</a>
            <a class="quick-link" href="#/providers">${icon('key', 16)}<span>Update provider keys</span>${icon('chevron', 14)}</a>
          </section>
        </div>
      </div>

      <section class="panel">
        <div class="panel-head">
          <div><h2>Usage limits</h2><p>${monitored.length ? `${monitored.length} capped counter${monitored.length === 1 ? '' : 's'}${atRisk ? ` · <span class="pill ${monitored.some((c) => c.ratio >= 1) ? 'bad' : 'warn'}">${atRisk} at or near limit</span>` : ''}` : 'Live usage against every user and group cap'}</p></div>
          <a class="text-link" href="#/users">Users ${icon('chevron', 14)}</a>
        </div>
        ${
          monitored.length
            ? `<div class="table-wrap"><table class="data-table monitor-table">
                <thead><tr><th>Scope</th><th>Counter</th><th class="num">Used</th><th class="num">Limit</th><th>Utilization</th><th>Status</th></tr></thead>
                <tbody>
                  ${monitored
                    .map(
                      (counter) => `<tr>
                      <td><span class="dim">${esc(counter.scope)}</span> ${esc(counter.name)}</td>
                      <td>${esc(counter.label)}</td>
                      <td class="num mono">${fmtNum(counter.used)}</td>
                      <td class="num mono">${fmtNum(counter.limit)}</td>
                      <td><span class="usage-bar"><span class="${counter.ratio >= 1 ? 'bad' : counter.ratio >= 0.8 ? 'warn' : ''}" style="width:${Math.min(100, Math.round(counter.ratio * 100))}%"></span></span></td>
                      <td>${counter.ratio >= 1 ? '<span class="pill bad">Limit reached</span>' : counter.ratio >= 0.8 ? '<span class="pill warn">Near limit</span>' : `<span class="dim">${Math.round(counter.ratio * 100)}%</span>`}</td>
                    </tr>`,
                    )
                    .join('')}
                </tbody>
              </table></div>`
            : emptyState('No limits set', 'Caps on tokens, requests and image usage can be set per user or group from the Users and Groups pages.', 'gauge')
        }
      </section>
    </div>
  `);
}

/* ----------------------------------------------------------------- endpoints */

async function renderEndpoints(): Promise<HTMLElement> {
  const catalog = await adminFetch('/models')
    .then((r) => readJson<{ rows: ModelRow[] }>(r))
    .catch(() => undefined);
  const sample = catalog?.rows[0]?.model ?? SAMPLE_MODEL;

  const wrap = el(`
    <div class="page">
      <div class="endpoint-layout">
        <section class="endpoint-list">
          ${ROUTES.map(
            (item) => `
            <button type="button" class="endpoint-card${item === ROUTES[0] ? ' selected' : ''}" data-id="${esc(item.id)}">
              <div class="endpoint-card-top">
                <span class="method ${item.method === 'GET' ? 'get' : 'post'}">${esc(item.method)}</span>
                <span class="mono endpoint-path">${esc(item.path)}</span>
                ${icon('chevron', 15)}
              </div>
              <p>${esc(item.summary)}</p>
            </button>`,
          ).join('')}
        </section>
        <section class="panel tester" id="tester"></section>
      </div>
    </div>
  `);

  let selected = ROUTES[0];
  const tester = wrap.querySelector<HTMLElement>('#tester')!;

  const draw = () => {
    const needsKey = selected.path !== '/health';
    const hasBody = selected.method !== 'GET';
    const body = selected.body ? selected.body.replaceAll(SAMPLE_MODEL, sample) : '';
    tester.innerHTML = `
      <div class="panel-head">
        <div><h2>Request tester</h2><p>${esc(selected.summary)}</p></div>
        <span class="method ${selected.method === 'GET' ? 'get' : 'post'}">${esc(selected.method)}</span>
      </div>
      <label for="ep-url">Endpoint</label>
      <div class="input-row">
        <input id="ep-url" class="mono" value="${esc(ORIGIN + selected.path)}" readonly />
        <button type="button" class="btn btn-secondary icon-text" id="copy-url">${icon('copy', 15)} Copy</button>
      </div>
      <div id="ep-key-wrap" ${needsKey ? '' : 'hidden'}>
        <label for="ep-key">Gateway key</label>
        <input id="ep-key" class="mono" type="password" placeholder="pont_sk_…" value="${esc(storedKey())}" autocomplete="off" />
      </div>
      <label for="ep-body">Body${hasBody ? ' · JSON' : ''}</label>
      ${
        hasBody
          ? `<textarea id="ep-body" spellcheck="false" class="mono">${esc(body)}</textarea>`
          : `<div class="no-body">${icon('code', 15)} This endpoint has no request body.</div>`
      }
      <div class="tester-actions">
        <button type="button" class="btn btn-primary" id="ep-send">${icon('bolt', 15)} Send request</button>
        <span class="dim" id="ep-hint">${needsKey ? 'The key is remembered in this browser.' : 'No key required.'}</span>
      </div>
      <div id="ep-result"></div>
    `;
    const keyInput = tester.querySelector<HTMLInputElement>('#ep-key');
    keyInput?.addEventListener('change', () => saveKey(keyInput.value));
    tester.querySelector('#copy-url')?.addEventListener('click', () => {
      void navigator.clipboard?.writeText((tester.querySelector('#ep-url') as HTMLInputElement).value);
      toast('Endpoint copied');
    });
    tester.querySelector('#ep-send')?.addEventListener('click', () => void send());
  };

  const send = async () => {
    const url = (tester.querySelector('#ep-url') as HTMLInputElement).value.trim();
    const body = (tester.querySelector<HTMLTextAreaElement>('#ep-body')?.value ?? '').trim();
    const out = tester.querySelector<HTMLElement>('#ep-result')!;
    const headers: Record<string, string> = {};
    if (selected.path !== '/health') {
      const key = (tester.querySelector<HTMLInputElement>('#ep-key') as HTMLInputElement).value.trim();
      saveKey(key);
      if (!key) {
        out.innerHTML = `<div class="inline-alert">${icon('alert', 15)} Paste a gateway key first.</div>`;
        return;
      }
      headers.Authorization = `Bearer ${key}`;
    }
    if (selected.method !== 'GET') headers['Content-Type'] = 'application/json';
    const started = performance.now();
    out.innerHTML = `<div class="result-waiting">${icon('refresh', 15)} Sending…</div>`;
    try {
      const response = await fetch(url, {
        method: selected.method,
        headers,
        body: selected.method === 'GET' ? undefined : body || undefined,
      });
      const text = await response.text();
      const duration = Math.round(performance.now() - started);
      out.replaceChildren(
        el(`<div class="response-meta">
            <span class="pill ${statusClass(response.status)}">${response.status}</span>
            <span class="dim">${duration} ms</span>
            <span class="dim mono">${esc(response.headers.get('content-type') ?? '')}</span>
          </div>`),
      );
      const pre = document.createElement('pre');
      pre.className = 'response';
      pre.textContent = pretty(text) || '(empty body)';
      out.append(pre);
    } catch (error) {
      out.innerHTML = `<div class="inline-alert">${icon('alert', 15)} ${esc(error instanceof Error ? error.message : 'Request failed')}</div>`;
    }
  };

  wrap.querySelector('.endpoint-list')!.addEventListener('click', (event) => {
    const id = (event.target as HTMLElement).closest<HTMLElement>('[data-id]')?.dataset.id;
    const next = ROUTES.find((item) => item.id === id);
    if (!next) return;
    selected = next;
    wrap.querySelectorAll('.endpoint-card').forEach((card) => {
      card.classList.toggle('selected', (card as HTMLElement).dataset.id === next.id);
    });
    draw();
  });

  draw();
  return wrap;
}

function pretty(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return '';
  try {
    return JSON.stringify(JSON.parse(trimmed), null, 2);
  } catch {
    return trimmed;
  }
}

/* ----------------------------------------------------------------- providers */

async function renderProviders(): Promise<HTMLElement> {
  const [keys, models] = await Promise.all([
    adminFetch('/provider-keys').then((r) => readJson<KeyStatus[]>(r)),
    adminFetch('/models').then((r) => readJson<{ rows: ModelRow[] }>(r)),
  ]);
  const keyRows = keys ?? [];
  const rows = models?.rows ?? [];

  const wrap = el(`
    <div class="page">
      <div class="page-toolbar">
        <span class="chip">${icon('providers', 15)} ${keyRows.filter((k) => k.source !== 'none').length} of ${keyRows.length} connected</span>
        <span class="chip">${icon('bolt', 15)} ${rows.length} models</span>
      </div>
      <section class="provider-grid">
        ${keyRows
          .map(
            (key) => `
          <article class="provider-card${key.source !== 'none' ? ' connected' : ''}">
            <div class="provider-card-head">
              <div>
                <h2>${esc(key.label)}</h2>
                <p class="mono">${esc(key.maskedKey ?? 'No key configured')}</p>
              </div>
              <span class="status-tag ${key.source !== 'none' ? 'on' : 'off'}">
                <span class="status-dot ${key.source !== 'none' ? 'on' : 'off'}"></span>
                ${key.source === 'none' ? 'Not set' : key.source === 'env' ? 'From env' : 'Saved'}
              </span>
            </div>
            <div class="input-row">
              <input type="password" class="mono" id="key-${esc(key.id)}" placeholder="${key.source === 'none' ? 'Paste API key' : 'Replace key'}" autocomplete="off" />
              <button type="button" class="btn btn-secondary" data-save="${esc(key.id)}">Save</button>
              ${key.source !== 'none' ? `<button type="button" class="btn btn-ghost" data-clear="${esc(key.id)}">Clear</button>` : ''}
            </div>
          </article>`,
          )
          .join('')}
      </section>

      <section class="panel">
        <div class="panel-head catalog-head">
          <div><h2>Model catalog</h2><p>Pricing per million tokens, pulled from connected providers</p></div>
          <div class="filters">
            <div class="input-wrap small">
              ${icon('search', 15)}
              <input id="model-search" placeholder="Search models" autocomplete="off" />
            </div>
            <select id="provider-filter" class="select">
              <option value="">All providers</option>
              ${[...new Set(rows.map((row) => row.provider))]
                .map((provider) => `<option value="${esc(provider)}">${esc(provider)}</option>`)
                .join('')}
            </select>
          </div>
        </div>
        <div id="catalog-body"></div>
      </section>
    </div>
  `);

  const save = async (id: string, value: string) => {
    const response = await adminFetch(`/provider-keys/${id}`, {
      method: 'PUT',
      body: JSON.stringify({ apiKey: value }),
    });
    if (!response.ok) {
      toast(apiMessage(await readJson(response), 'Could not save key'), 'error');
      return;
    }
    toast(value ? 'Provider key saved' : 'Provider key cleared');
    await render();
  };

  wrap.querySelectorAll<HTMLButtonElement>('[data-save]').forEach((button) => {
    button.addEventListener('click', () => {
      const id = button.dataset.save!;
      const input = wrap.querySelector<HTMLInputElement>(`#key-${CSS.escape(id)}`)!;
      void save(id, input.value.trim());
    });
  });
  wrap.querySelectorAll<HTMLButtonElement>('[data-clear]').forEach((button) => {
    button.addEventListener('click', () => void save(button.dataset.clear!, ''));
  });

  const body = wrap.querySelector<HTMLElement>('#catalog-body')!;
  const search = wrap.querySelector<HTMLInputElement>('#model-search')!;
  const filter = wrap.querySelector<HTMLSelectElement>('#provider-filter')!;

  const drawCatalog = () => {
    const query = search.value.trim().toLowerCase();
    const provider = filter.value;
    const visible = rows.filter(
      (row) =>
        (!provider || row.provider === provider) &&
        (!query || row.model.toLowerCase().includes(query) || row.provider.toLowerCase().includes(query)),
    );
    body.innerHTML = visible.length
      ? `<div class="table-wrap"><table class="data-table catalog-table">
          <thead><tr><th>Provider</th><th>Model</th><th class="num">Input · cache / 1M</th><th class="num">Output · cache / 1M</th><th>Tier</th></tr></thead>
          <tbody>
            ${visible
              .map(
                (row) => `<tr>
                  <td><span class="provider-chip ${providerClass(row.provider)}">${esc(row.provider)}</span></td>
                  <td class="mono">${esc(row.model)}</td>
                  <td class="num mono">${esc(priceCell(row.inputToken, row.inputCacheToken))}</td>
                  <td class="num mono">${esc(priceCell(row.outputToken, row.outputCacheToken))}</td>
                  <td>${row.free ? '<span class="pill good">Free</span>' : '<span class="dim">Paid</span>'}</td>
                </tr>`,
              )
              .join('')}
          </tbody>
        </table></div>`
      : emptyState(
          rows.length ? 'No matching models' : 'No models yet',
          rows.length ? 'Try a different search or provider.' : 'Add a provider key above to load its catalog.',
          'bolt',
        );
  };
  search.addEventListener('input', drawCatalog);
  filter.addEventListener('change', drawCatalog);
  drawCatalog();
  return wrap;
}

/* -------------------------------------------------------------------- limits */

const LIMIT_FIELDS: Array<{ key: keyof UsageLimits; label: string; usageKey: keyof UsageTotals; short: string }> = [
  { key: 'maxInputTokens', label: 'Max input tokens', usageKey: 'inputTokens', short: 'in' },
  { key: 'maxOutputTokens', label: 'Max output tokens', usageKey: 'outputTokens', short: 'out' },
  { key: 'maxInputCacheTokens', label: 'Max input cache tokens', usageKey: 'inputCacheTokens', short: 'in cache' },
  { key: 'maxOutputCacheTokens', label: 'Max output cache tokens', usageKey: 'outputCacheTokens', short: 'out cache' },
  { key: 'maxRequests', label: 'Max requests', usageKey: 'requests', short: 'req' },
  { key: 'maxImageGenerationRequests', label: 'Max image generation requests', usageKey: 'imageGenerationRequests', short: 'img gen' },
  { key: 'maxImageProcessingRequests', label: 'Max image processing requests', usageKey: 'imageProcessingRequests', short: 'img in' },
];

interface CappedCounter {
  label: string;
  used: number;
  limit: number;
  ratio: number;
}

function cappedCounters(limits: UsageLimits | undefined, usage: UsageTotals | undefined): CappedCounter[] {
  if (!limits || !usage) return [];
  return LIMIT_FIELDS.filter((field) => limits[field.key] !== null).map((field) => {
    const limit = limits[field.key] as number;
    const used = usage[field.usageKey];
    return { label: field.label.replace(/^Max /, ''), used, limit, ratio: limit === 0 ? 1 : used / limit };
  });
}

/** Worst-cap status for a pill: reached (>=100%) beats near (>=80%). */
function limitStatus(limits: UsageLimits | undefined, usage: UsageTotals | undefined): { label: string; tone: 'warn' | 'bad' } | undefined {
  const counters = cappedCounters(limits, usage);
  if (counters.some((counter) => counter.ratio >= 1)) return { label: 'Limit reached', tone: 'bad' };
  if (counters.some((counter) => counter.ratio >= 0.8)) return { label: 'Near limit', tone: 'warn' };
  return undefined;
}

function limitStatusPill(limits: UsageLimits | undefined, usage: UsageTotals | undefined): string {
  const status = limitStatus(limits, usage);
  return status ? `<span class="pill ${status.tone} cell-sub">${status.label}</span>` : '';
}

function limitsSummary(limits: UsageLimits | undefined): string {
  if (!limits) return 'Unlimited';
  const parts = LIMIT_FIELDS.filter((field) => limits[field.key] !== null).map(
    (field) => `${tokens(limits[field.key] as number, 0)} ${field.short}`,
  );
  return parts.length ? parts.join(' · ') : 'Unlimited';
}

function limitsSectionHtml(prefix: string, payload: LimitsPayload, blurb: string): string {
  return `
  <section class="manage-section">
    <div class="manage-head"><h3>Usage limits</h3><p>${esc(blurb)}</p></div>
    <div class="form-grid">
      ${LIMIT_FIELDS.map(
        (field) => `<div class="field">
          <label for="${prefix}-${field.key}">${esc(field.label)}</label>
          <input id="${prefix}-${field.key}" type="number" min="0" step="1" inputmode="numeric" placeholder="Unlimited" value="${payload.limits[field.key] ?? ''}" />
          <span class="dim">Used ${fmtNum(payload.usage[field.usageKey])}</span>
        </div>`,
      ).join('')}
    </div>
    <p class="form-note">Lifetime totals. Empty = unlimited, 0 blocks. The most restrictive of the user and group limits applies; exceeded caps return 429.</p>
    <div class="manage-actions"><button type="button" class="btn btn-primary btn-sm" id="${prefix}-save-limits">Save limits</button></div>
  </section>`;
}

function defaultLimitsPayload(payload?: Partial<LimitsPayload>): LimitsPayload {
  const emptyTotals: UsageTotals = {
    requests: 0,
    inputTokens: 0,
    outputTokens: 0,
    inputCacheTokens: 0,
    outputCacheTokens: 0,
    imageGenerationRequests: 0,
    imageProcessingRequests: 0,
  };
  const emptyLimits: UsageLimits = {
    maxInputTokens: null,
    maxOutputTokens: null,
    maxInputCacheTokens: null,
    maxOutputCacheTokens: null,
    maxRequests: null,
    maxImageGenerationRequests: null,
    maxImageProcessingRequests: null,
  };
  return {
    limits: { ...emptyLimits, ...(payload?.limits ?? {}) },
    usage: { ...emptyTotals, ...(payload?.usage ?? {}) },
  };
}

function readLimitsForm(root: HTMLElement, prefix: string): UsageLimits | undefined {
  const limits: UsageLimits = {
    maxInputTokens: null,
    maxOutputTokens: null,
    maxInputCacheTokens: null,
    maxOutputCacheTokens: null,
    maxRequests: null,
    maxImageGenerationRequests: null,
    maxImageProcessingRequests: null,
  };
  for (const field of LIMIT_FIELDS) {
    const raw = root.querySelector<HTMLInputElement>(`#${prefix}-${field.key}`)?.value.trim() ?? '';
    if (!raw) continue;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < 0) {
      toast(`"${field.label}" must be a non-negative whole number or empty`, 'error');
      return undefined;
    }
    limits[field.key] = value;
  }
  return limits;
}

async function saveLimits(root: HTMLElement, prefix: string, path: string): Promise<boolean> {
  const limits = readLimitsForm(root, prefix);
  if (!limits) return false;
  const response = await adminFetch(path, { method: 'PUT', body: JSON.stringify(limits) });
  if (!response.ok) {
    toast(apiMessage(await readJson(response), 'Could not save limits'), 'error');
    return false;
  }
  toast('Usage limits saved');
  return true;
}

/* --------------------------------------------------------------------- users */

async function renderUsers(): Promise<HTMLElement> {
  const payload = await adminFetch('/users').then((r) => readJson<{ users: UserRow[] }>(r));
  const users = payload?.users ?? [];
  const wrap = el(`
    <div class="page">
      <div class="page-toolbar">
        <span class="chip">${icon('users', 15)} ${users.length} ${users.length === 1 ? 'account' : 'accounts'}</span>
        <div class="toolbar-actions">
          <button type="button" class="btn btn-secondary" id="refresh-users">${icon('refresh', 15)} Refresh</button>
          <button type="button" class="btn btn-primary" id="add-user">${icon('plus', 15)} Add user</button>
        </div>
      </div>
      <section class="panel panel-flush">
        ${
          users.length
            ? `<div class="table-wrap"><table class="data-table users-table">
                <thead><tr><th>Full name</th><th>Username</th><th>Email</th><th class="num">Calls</th><th class="num">Input tokens</th><th class="num">Output tokens</th><th class="right">Actions</th></tr></thead>
                <tbody>
                  ${users
                    .map((user) => {
                      const isSelf = user.username === session?.username;
                      return `<tr>
                      <td>
                        <div class="user-cell">
                          <div class="user-cell-text">
                            <strong>${esc(user.fullName || user.username)}${user.admin ? '<span class="mini-tag">Admin</span>' : ''}</strong>
                          </div>
                        </div>
                      </td>
                      <td class="mono">${esc(user.username)}</td>
                      <td>${esc(user.email || '—')}</td>
                      <td class="num mono">${fmtNum(user.calls)}</td>
                      <td class="num mono">${esc(fmtNum(user.promptTokens))}</td>
                      <td class="num mono">${esc(fmtNum(user.completionTokens))}</td>
                      <td class="right">
                        <div class="row-actions">
                          <button type="button" class="btn btn-secondary btn-sm" data-action="api-key" data-username="${esc(user.username)}">API Key</button>
                          <button type="button" class="btn btn-secondary btn-sm" data-action="edit" data-username="${esc(user.username)}">Edit</button>
                          <button type="button" class="btn btn-secondary btn-sm" data-action="models" data-username="${esc(user.username)}">Models</button>
                          <button type="button" class="btn btn-secondary btn-sm" data-action="limits" data-username="${esc(user.username)}">Limits</button>
                          <button type="button" class="btn btn-secondary btn-sm" data-action="logs" data-username="${esc(user.username)}">Logs</button>
                          <button type="button" class="btn btn-secondary btn-sm" data-action="reset-stats" data-username="${esc(user.username)}" data-name="${esc(user.fullName || user.username)}">Reset stats</button>
                          <button type="button" class="btn btn-secondary btn-sm" data-action="toggle" data-username="${esc(user.username)}" ${isSelf ? 'disabled' : ''}>${user.enabled ? 'Disable' : 'Enable'}</button>
                          <button type="button" class="btn btn-danger btn-sm" data-action="delete" data-username="${esc(user.username)}" data-name="${esc(user.fullName || user.username)}" ${isSelf ? 'disabled' : ''}>Delete</button>
                        </div>
                      </td>
                    </tr>`;
                    })
                    .join('')}
                </tbody>
              </table></div>`
            : emptyState('No users yet', 'Add a user to issue a gateway key and model access.', 'users')
        }
      </section>
    </div>
  `);

  wrap.querySelector('#add-user')?.addEventListener('click', () => openAddUser());
  wrap.querySelector<HTMLButtonElement>('#refresh-users')?.addEventListener('click', (event) => {
    const button = event.currentTarget as HTMLButtonElement;
    button.disabled = true;
    button.classList.add('is-loading');
    void render();
  });

  wrap.querySelectorAll<HTMLButtonElement>('[data-action]').forEach((button) => {
    button.addEventListener('click', () => {
      const username = button.dataset.username!;
      const action = button.dataset.action!;
      if (action === 'api-key') void openUserApiKeyModal(username);
      else if (action === 'edit') void openEditUserModal(button);
      else if (action === 'models') void openUserModelsModal(username);
      else if (action === 'limits') void openUserLimitsModal(username);
      else if (action === 'logs') location.hash = `#/logs?username=${encodeURIComponent(username)}`;
      else if (action === 'reset-stats') void resetUserStatsFromRow(button);
      else if (action === 'toggle') void toggleUserEnabled(button);
      else if (action === 'delete') void deleteUserFromRow(button);
    });
  });

  return wrap;
}

function openEditUserModal(button: HTMLButtonElement): void {
  const username = button.dataset.username!;
  const modal = openModal({ title: 'Edit user', subtitle: 'Update profile details or set a new password.' });
  modal.body.innerHTML = `
    <form id="edit-user" novalidate>
      <div class="form-grid">
        <div class="field"><label for="edit-full-name">Full name</label><input id="edit-full-name" autocomplete="off" /></div>
        <div class="field"><label for="edit-email">Email</label><input id="edit-email" type="email" autocomplete="off" /></div>
        <div class="field"><label for="edit-username">Username</label><input id="edit-username" autocomplete="off" /></div>
        <div class="field"><label for="edit-password">New password (optional)</label><input id="edit-password" type="password" placeholder="At least 8 characters" autocomplete="new-password" /></div>
      </div>
      <div class="modal-actions">
        <button type="button" class="btn btn-ghost" data-cancel>Cancel</button>
        <button type="submit" class="btn btn-primary" id="edit-submit">Save changes</button>
      </div>
    </form>
  `;
  const fullNameInput = modal.body.querySelector<HTMLInputElement>('#edit-full-name')!;
  const emailInput = modal.body.querySelector<HTMLInputElement>('#edit-email')!;
  const usernameInput = modal.body.querySelector<HTMLInputElement>('#edit-username')!;
  const passwordInput = modal.body.querySelector<HTMLInputElement>('#edit-password')!;
  modal.body.querySelector('[data-cancel]')?.addEventListener('click', modal.close);
  void (async () => {
    const response = await adminFetch('/users');
    const payload = await readJson<{ users: UserRow[] }>(response);
    const user = (payload?.users ?? []).find((row) => row.username === username);
    fullNameInput.value = user?.fullName ?? '';
    emailInput.value = user?.email ?? '';
    usernameInput.value = user?.username ?? username;
  })();
  const form = modal.body.querySelector<HTMLFormElement>('#edit-user')!;
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void (async () => {
      const fullName = fullNameInput.value.trim();
      const email = emailInput.value.trim();
      const nextUsername = usernameInput.value.trim();
      const password = passwordInput.value;
      if (!nextUsername) {
        toast('Username is required', 'error');
        return;
      }
      if (password && password.length < 8) {
        toast('Password must be at least 8 characters', 'error');
        return;
      }
      const submit = modal.body.querySelector<HTMLButtonElement>('#edit-submit')!;
      submit.disabled = true;
      const response = await adminFetch(`/users/${encodeURIComponent(username)}`, {
        method: 'PATCH',
        body: JSON.stringify({ fullName, email, username: nextUsername }),
      });
      if (!response.ok) {
        submit.disabled = false;
        toast(apiMessage(await readJson(response), 'Could not save profile'), 'error');
        return;
      }
      if (password) {
        const passwordResponse = await adminFetch(`/users/${encodeURIComponent(nextUsername)}/password`, {
          method: 'POST',
          body: JSON.stringify({ password }),
        });
        if (!passwordResponse.ok) {
          submit.disabled = false;
          toast(apiMessage(await readJson(passwordResponse), 'Profile saved, but password failed'), 'error');
          return;
        }
      }
      if (username === session?.username) {
        const sessionResponse = await adminFetch('/session');
        if (sessionResponse.ok) {
          const nextSession = await readJson<Session>(sessionResponse);
          if (nextSession) session = nextSession;
        }
      }
      modal.close();
      toast('User updated');
      await render();
    })();
  });
}

async function resetUserStatsFromRow(button: HTMLButtonElement): Promise<void> {
  const username = button.dataset.username!;
  const name = button.dataset.name || username;
  if (!window.confirm(`Reset stats for ${name}? Their request history and usage counters will be cleared.`)) return;
  button.disabled = true;
  const response = await adminFetch(`/users/${encodeURIComponent(username)}/stats`, { method: 'DELETE' });
  if (!response.ok) {
    button.disabled = false;
    toast(apiMessage(await readJson(response), 'Could not reset stats'), 'error');
    return;
  }
  toast('User stats reset');
  await render();
}

async function toggleUserEnabled(button: HTMLButtonElement): Promise<void> {
  const username = button.dataset.username!;
  const enabling = button.textContent?.trim() === 'Enable';
  button.disabled = true;
  const response = await adminFetch(`/users/${encodeURIComponent(username)}`, {
    method: 'PATCH',
    body: JSON.stringify({ enabled: enabling }),
  });
  if (!response.ok) {
    button.disabled = false;
    toast(apiMessage(await readJson(response), 'Could not update user'), 'error');
    return;
  }
  toast(enabling ? 'User enabled' : 'User disabled');
  await render();
}

async function deleteUserFromRow(button: HTMLButtonElement): Promise<void> {
  const username = button.dataset.username!;
  const name = button.dataset.name || username;
  if (!window.confirm(`Delete ${name}? This cannot be undone.`)) return;
  button.disabled = true;
  const response = await adminFetch(`/users/${encodeURIComponent(username)}`, { method: 'DELETE' });
  if (!response.ok) {
    button.disabled = false;
    toast(apiMessage(await readJson(response), 'Could not delete user'), 'error');
    return;
  }
  toast('User deleted');
  await render();
}

async function openUserApiKeyModal(username: string): Promise<void> {
  const response = await adminFetch(`/users/${encodeURIComponent(username)}/api-key`);
  const payload = await readJson<{ gatewayApiKey?: string; message?: string }>(response);
  if (!response.ok) {
    toast(apiMessage(payload, 'Could not load API key'), 'error');
    return;
  }
  const key = payload?.gatewayApiKey ?? '';
  const modal = openModal({ title: `API Key · ${username}`, subtitle: 'Gateway key for this account. Keep it secret.' });
  modal.body.innerHTML = key
    ? `<div class="secret-row"><code class="mono">${esc(key)}</code>
         <button type="button" class="btn btn-secondary btn-sm" id="copy-api-key">${icon('copy', 14)} Copy</button></div>`
    : `<div class="secret-row"><span class="dim">No stored key. Rotate from the account page to issue one.</span></div>`;
  modal.body.querySelector('#copy-api-key')?.addEventListener('click', () => {
    void navigator.clipboard?.writeText(key);
    toast('API key copied');
  });
}

async function openUserModelsModal(username: string): Promise<void> {
  const [catalogResponse, grantsResponse] = await Promise.all([
    adminFetch('/models'),
    adminFetch(`/users/${encodeURIComponent(username)}/models`),
  ]);
  const catalogPayload = await readJson<{ rows: ModelRow[]; message?: string }>(catalogResponse);
  const grantsPayload = await readJson<{ modelIds: string[]; customized: boolean; groupModelIds?: string[]; message?: string }>(grantsResponse);
  if (!catalogResponse.ok || !grantsResponse.ok) {
    toast(apiMessage(grantsPayload?.message ? grantsPayload : catalogPayload, 'Could not load model access'), 'error');
    return;
  }
  const catalog = catalogPayload?.rows ?? [];
  const customized = grantsPayload?.customized ?? false;
  const groupModelIds = grantsPayload?.groupModelIds ?? [];
  const grants = new Set(customized ? grantsPayload?.modelIds ?? [] : catalog.map((row) => row.model));
  const modal = openModal({ title: `Models · ${username}`, subtitle: 'Choose which models this account may call.', wide: true });
  modal.body.innerHTML = `
    <p class="form-note">${customized ? 'Custom allowlist for this account.' : 'Inheriting every eligible model. Unchecking models creates a custom allowlist.'}${groupModelIds.length ? ` Also granted via groups: <span class="mono">${esc(groupModelIds.join(', '))}</span>.` : ''}</p>
    ${catalog.length ? `${modelGroupsHtml(catalog, grants)}
      <div class="modal-actions">
        <button type="button" class="btn btn-ghost" data-cancel>Cancel</button>
        <button type="button" class="btn btn-primary" id="save-user-models">Save model access</button>
      </div>` : emptyState('No catalog models', 'Configure a provider key first.', 'bolt')}
  `;
  modal.body.querySelector('[data-cancel]')?.addEventListener('click', modal.close);
  modal.body.querySelector('#save-user-models')?.addEventListener('click', (event) => {
    const saveButton = event.currentTarget as HTMLButtonElement;
    void (async () => {
      const modelIds = [...modal.body.querySelectorAll<HTMLInputElement>('.model-list input:checked')].map((input) => input.value);
      saveButton.disabled = true;
      const response = await adminFetch(`/users/${encodeURIComponent(username)}/models`, {
        method: 'PUT',
        body: JSON.stringify({ modelIds }),
      });
      if (!response.ok) {
        saveButton.disabled = false;
        toast(apiMessage(await readJson(response), 'Could not save model access'), 'error');
        return;
      }
      modal.close();
      toast(`${modelIds.length} model${modelIds.length === 1 ? '' : 's'} granted`);
    })();
  });
}

async function openUserLimitsModal(username: string): Promise<void> {
  const response = await adminFetch(`/users/${encodeURIComponent(username)}/limits`);
  const payload = await readJson<LimitsPayload & { message?: string }>(response);
  if (!response.ok) {
    toast(apiMessage(payload, 'Could not load usage limits'), 'error');
    return;
  }
  const prefix = 'ul';
  const modal = openModal({ title: `Limits · ${username}`, subtitle: 'Caps on lifetime input/output and cache tokens, requests, and image requests.' });
  modal.body.innerHTML = limitsSectionHtml(prefix, defaultLimitsPayload(payload), 'Empty = unlimited, 0 blocks.');
  modal.body.querySelector(`#${prefix}-save-limits`)?.addEventListener('click', () => {
    void (async () => {
      const saved = await saveLimits(modal.body, prefix, `/users/${encodeURIComponent(username)}/limits`);
      if (saved) modal.close();
    })();
  });
}

function openAddUser(): void {
  const modal = openModal({ title: 'Add user', subtitle: 'Create a gateway account with its own API key.' });
  modal.body.innerHTML = `
    <form id="create-user" novalidate>
      <div id="create-fields" class="form-grid">
        <div class="field"><label for="new-full-name">Full name</label><input id="new-full-name" placeholder="Ada Lovelace" autocomplete="off" /></div>
        <div class="field"><label for="new-email">Email</label><input id="new-email" type="email" placeholder="ada@company.com" autocomplete="off" /></div>
        <div class="field"><label for="new-username">Username</label><input id="new-username" placeholder="ada" autocomplete="off" /></div>
        <div class="field"><label for="new-password">Password</label><input id="new-password" type="password" placeholder="At least 8 characters" autocomplete="new-password" /></div>
      </div>
      <p class="form-note">The gateway API key is generated once and shown after creation.</p>
      <div class="modal-actions" id="create-actions">
        <button type="button" class="btn btn-ghost" data-cancel>Cancel</button>
        <button type="submit" class="btn btn-primary" id="create-submit">Create user</button>
      </div>
      <div id="create-result"></div>
    </form>
  `;
  modal.body.querySelector('[data-cancel]')?.addEventListener('click', modal.close);
  const form = modal.body.querySelector<HTMLFormElement>('#create-user')!;
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void (async () => {
      const fullName = modal.body.querySelector<HTMLInputElement>('#new-full-name')!.value.trim();
      const email = modal.body.querySelector<HTMLInputElement>('#new-email')!.value.trim();
      const username = modal.body.querySelector<HTMLInputElement>('#new-username')!.value.trim();
      const password = modal.body.querySelector<HTMLInputElement>('#new-password')!.value;
      const space = fullName.indexOf(' ');
      const payload = {
        username,
        email,
        password,
        firstName: space === -1 ? fullName : fullName.slice(0, space),
        lastName: space === -1 ? '' : fullName.slice(space + 1).trim(),
        enabled: true,
        admin: false,
      };
      if (!username || !password) {
        toast('Username and password are required', 'error');
        return;
      }
      if (!email) {
        toast('Email is required', 'error');
        return;
      }
      const submit = modal.body.querySelector<HTMLButtonElement>('#create-submit')!;
      submit.disabled = true;
      submit.textContent = 'Creating…';
      const response = await adminFetch('/users', { method: 'POST', body: JSON.stringify(payload) });
      const body = await readJson<{ gatewayApiKey?: string; message?: string }>(response);
      if (!response.ok) {
        toast(apiMessage(body, 'Could not create user'), 'error');
        submit.disabled = false;
        submit.textContent = 'Create user';
        return;
      }
      modal.body.querySelector('#create-fields')!.classList.add('hidden');
      modal.body.querySelector('#create-actions')!.classList.add('hidden');
      const result = modal.body.querySelector<HTMLElement>('#create-result')!;
      result.innerHTML = `
        <div class="success-block">
          <div class="success-head">${icon('check', 16)} User created</div>
          <p>Copy the gateway key now — it is only shown once.</p>
          <div class="secret-row"><code class="mono">${esc(body?.gatewayApiKey ?? '')}</code><button type="button" class="btn btn-secondary btn-sm" id="copy-created">${icon('copy', 14)} Copy</button></div>
          <button type="button" class="btn btn-primary" id="done-created">Done</button>
        </div>`;
      result.querySelector('#copy-created')?.addEventListener('click', () => {
        void navigator.clipboard?.writeText(body?.gatewayApiKey ?? '');
        toast('API key copied');
      });
      result.querySelector('#done-created')?.addEventListener('click', () => {
        modal.close();
        void render();
      });
    })();
  });
}

async function renderManageUser(targetUsername: string): Promise<HTMLElement> {
  const [usersPayload, catalogPayload, grantsPayload, limitsPayload] = await Promise.all([
    adminFetch('/users').then((r) => readJson<{ users: UserRow[] }>(r)),
    adminFetch('/models').then((r) => readJson<{ rows: ModelRow[] }>(r)),
    adminFetch(`/users/${encodeURIComponent(targetUsername)}/models`).then((r) =>
      readJson<{ modelIds: string[]; customized: boolean; groupModelIds?: string[] }>(r),
    ),
    adminFetch(`/users/${encodeURIComponent(targetUsername)}/limits`).then((r) => readJson<LimitsPayload>(r)),
  ]);
  const user = (usersPayload?.users ?? []).find((row) => row.username === targetUsername);
  if (!user) {
    return el(`
      <div class="page">
        <a class="text-link" href="#/users">${icon('arrowLeft', 14)} All users</a>
        <section class="panel">${emptyState('User not found', `No account named "${targetUsername}" exists. It may have been deleted.`, 'users')}</section>
      </div>`);
  }
  const isSelf = user.username === session?.username;
  const displayName = user.fullName || user.username;
  document.title = `Pont · ${displayName}`;
  const catalog = catalogPayload?.rows ?? [];
  const customized = grantsPayload?.customized ?? false;
  const groupModelIds = grantsPayload?.groupModelIds ?? [];
  const grants = new Set(
    customized ? grantsPayload?.modelIds ?? [] : catalog.map((row) => row.model),
  );
  const grouped = new Map<string, ModelRow[]>();
  for (const row of catalog) {
    const list = grouped.get(row.provider) ?? [];
    list.push(row);
    grouped.set(row.provider, list);
  }

  const wrap = el(`
    <div class="page">
      <a class="text-link" href="#/users">${icon('arrowLeft', 14)} All users</a>
      <section class="panel">
        <div class="panel-head">
          <div><h2>${esc(displayName)}${user.admin ? '<span class="mini-tag">Admin</span>' : ''}</h2><p>${esc(user.email || user.username)}</p></div>
        </div>
        <div class="manage">
      <section class="manage-section">
        <div class="manage-head"><h3>Profile</h3><p>Name, sign-in email and username.</p></div>
        <div class="form-grid">
          <div class="field"><label for="m-full">Full name</label><input id="m-full" value="${esc(user.fullName)}" /></div>
          <div class="field"><label for="m-email">Email</label><input id="m-email" type="email" value="${esc(user.email)}" /></div>
          <div class="field"><label for="m-username">Username</label><input id="m-username" value="${esc(user.username)}" /></div>
        </div>
        <div class="manage-actions"><button type="button" class="btn btn-primary btn-sm" id="save-profile">Save profile</button></div>
      </section>

      <section class="manage-section">
        <div class="manage-head"><h3>Groups</h3><p>Membership is managed on the Groups page. Models granted to these groups are added on top of this user's own access.</p></div>
        ${(user.groups?.length ?? 0) > 0 ? `<div class="group-tags">${(user.groups ?? []).map((group) => `<span class="group-tag">${esc(group.name)}</span>`).join('')}</div>` : '<span class="dim">No groups</span>'}
      </section>

      <section class="manage-section manage-row">
        <div><h3>Access</h3><p>${user.enabled ? 'This account can call the gateway.' : 'Sign-in and gateway calls are blocked.'}</p></div>
        <label class="switch"><input type="checkbox" class="switch-input" id="m-enabled" ${user.enabled ? 'checked' : ''} ${isSelf ? 'disabled' : ''} /><span class="switch-track"></span></label>
      </section>

      ${limitsSectionHtml('m', defaultLimitsPayload(limitsPayload), 'Caps on this account\u2019s lifetime input/output and cache tokens, requests, and image requests.')}

      <section class="manage-section">
        <div class="manage-head"><h3>Gateway key</h3><p>Bearer token used against <span class="mono">/api/v1</span>.</p></div>
        <div id="key-box"><div class="dim">Loading key…</div></div>
      </section>

      <section class="manage-section">
        <div class="manage-head"><h3>Model access</h3><p>${customized ? 'Custom allowlist for this account.' : 'Inheriting every eligible model. Unchecking models creates a custom allowlist.'}${groupModelIds.length ? ` Also granted via groups: <span class="mono">${esc(groupModelIds.join(', '))}</span>.` : ''}</p></div>
        ${
          catalog.length
            ? `<div class="model-grid">${[...grouped.entries()]
                .map(
                  ([provider, rows]) => `<div class="model-group">
                    <span class="provider-chip ${providerClass(provider)}">${esc(provider)}</span>
                    <div class="model-list">
                      ${rows
                        .map(
                          (row) => `<label class="check"><input type="checkbox" value="${esc(row.model)}" ${grants.has(row.model) ? 'checked' : ''} /><span>${esc(row.model)}</span></label>`,
                        )
                        .join('')}
                    </div>
                  </div>`,
                )
                .join('')}</div>
              <div class="manage-actions"><button type="button" class="btn btn-primary btn-sm" id="save-models">Save model access</button></div>`
            : emptyState('No catalog models', 'Configure a provider key first.', 'bolt')
        }
      </section>

      <section class="manage-section">
        <div class="manage-head"><h3>Reset password</h3><p>At least 8 characters.</p></div>
        <div class="input-row">
          <input type="password" id="m-password" placeholder="New password" autocomplete="new-password" />
          <button type="button" class="btn btn-secondary" id="set-password">Update password</button>
        </div>
      </section>

      <section class="manage-section danger-zone">
        <div><h3>Delete account</h3><p>${isSelf ? 'You cannot delete the account you are signed in with.' : 'Removes the user, their key and model grants. This cannot be undone.'}</p></div>
        <button type="button" class="btn btn-danger btn-sm" id="delete-user" ${isSelf ? 'disabled' : ''}>${icon('trash', 14)} Delete user</button>
      </section>
        </div>
      </section>
    </div>
  `);

  const body = wrap;
  body.querySelector('#save-profile')?.addEventListener('click', () => {
    void (async () => {
      const fullName = body.querySelector<HTMLInputElement>('#m-full')!.value.trim();
      const email = body.querySelector<HTMLInputElement>('#m-email')!.value.trim();
      const username = body.querySelector<HTMLInputElement>('#m-username')!.value.trim();
      const response = await adminFetch(`/users/${encodeURIComponent(user.username)}`, {
        method: 'PATCH',
        body: JSON.stringify({ fullName, email, username }),
      });
      if (!response.ok) {
        toast(apiMessage(await readJson(response), 'Could not save profile'), 'error');
        return;
      }
      if (isSelf && session) {
        session = { ...session, fullName, email, username };
      }
      toast('Profile updated');
      if (username !== user.username) {
        location.hash = `#/users?username=${encodeURIComponent(username)}`;
      } else {
        await render();
      }
    })();
  });

  body.querySelector<HTMLInputElement>('#m-enabled')?.addEventListener('change', (event) => {
    const input = event.currentTarget as HTMLInputElement;
    void (async () => {
      const response = await adminFetch(`/users/${encodeURIComponent(user.username)}`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled: input.checked }),
      });
      if (!response.ok) {
        input.checked = !input.checked;
        toast(apiMessage(await readJson(response), 'Could not update access'), 'error');
        return;
      }
      toast(input.checked ? 'Account enabled' : 'Account disabled');
    })();
  });

  const keyBox = body.querySelector<HTMLElement>('#key-box')!;
  const drawKey = (key: string | null) => {
    keyBox.innerHTML = key
      ? `<div class="secret-row"><code class="mono">${esc(key)}</code>
           <button type="button" class="btn btn-secondary btn-sm" id="copy-key">${icon('copy', 14)} Copy</button>
           <button type="button" class="btn btn-ghost btn-sm" id="rotate-key">Rotate</button></div>`
      : `<div class="secret-row"><span class="dim">No stored key. Rotate to issue one.</span>
           <button type="button" class="btn btn-secondary btn-sm" id="rotate-key">Rotate</button></div>`;
    keyBox.querySelector('#copy-key')?.addEventListener('click', () => {
      void navigator.clipboard?.writeText(key ?? '');
      toast('API key copied');
    });
    keyBox.querySelector('#rotate-key')?.addEventListener('click', () => {
      void (async () => {
        const response = await adminFetch(`/users/${encodeURIComponent(user.username)}/api-key`, { method: 'POST' });
        const data = await readJson<{ gatewayApiKey?: string; message?: string }>(response);
        if (!response.ok || !data?.gatewayApiKey) {
          toast(apiMessage(data, 'Could not rotate key'), 'error');
          return;
        }
        drawKey(data.gatewayApiKey);
        toast('Gateway key rotated');
      })();
    });
  };
  void (async () => {
    const response = await adminFetch(`/users/${encodeURIComponent(user.username)}/api-key`);
    if (response.ok) {
      const data = await readJson<{ gatewayApiKey?: string }>(response);
      drawKey(data?.gatewayApiKey ?? null);
    } else {
      drawKey(null);
    }
  })();

  body.querySelector('#save-models')?.addEventListener('click', () => {
    void (async () => {
      const modelIds = [...body.querySelectorAll<HTMLInputElement>('.model-list input:checked')].map(
        (input) => input.value,
      );
      const response = await adminFetch(`/users/${encodeURIComponent(user.username)}/models`, {
        method: 'PUT',
        body: JSON.stringify({ modelIds }),
      });
      if (!response.ok) {
        toast(apiMessage(await readJson(response), 'Could not save model access'), 'error');
        return;
      }
      toast(`${modelIds.length} model${modelIds.length === 1 ? '' : 's'} granted`);
    })();
  });

  body.querySelector('#m-save-limits')?.addEventListener('click', () => {
    void saveLimits(body, 'm', `/users/${encodeURIComponent(user.username)}/limits`);
  });

  body.querySelector('#set-password')?.addEventListener('click', () => {
    void (async () => {
      const input = body.querySelector<HTMLInputElement>('#m-password')!;
      const password = input.value;
      if (password.length < 8) {
        toast('Password must be at least 8 characters', 'error');
        return;
      }
      const response = await adminFetch(`/users/${encodeURIComponent(user.username)}/password`, {
        method: 'POST',
        body: JSON.stringify({ password }),
      });
      if (!response.ok) {
        toast(apiMessage(await readJson(response), 'Could not update password'), 'error');
        return;
      }
      input.value = '';
      toast('Password updated');
    })();
  });

  body.querySelector('#delete-user')?.addEventListener('click', () => {
    if (isSelf) return;
    void (async () => {
      if (!window.confirm(`Delete ${displayName}? This cannot be undone.`)) return;
      const response = await adminFetch(`/users/${encodeURIComponent(user.username)}`, { method: 'DELETE' });
      if (!response.ok) {
        toast(apiMessage(await readJson(response), 'Could not delete user'), 'error');
        return;
      }
      toast('User deleted');
      location.hash = '#/users';
    })();
  });

  return wrap;
}

/* --------------------------------------------------------------------- groups */

function modelGroupsHtml(catalog: ModelRow[], checked: Set<string>): string {
  const grouped = new Map<string, ModelRow[]>();
  for (const row of catalog) {
    const list = grouped.get(row.provider) ?? [];
    list.push(row);
    grouped.set(row.provider, list);
  }
  return `<div class="model-grid">${[...grouped.entries()]
    .map(
      ([provider, rows]) => `<div class="model-group">
        <span class="provider-chip ${providerClass(provider)}">${esc(provider)}</span>
        <div class="model-list">
          ${rows
            .map(
              (row) => `<label class="check"><input type="checkbox" value="${esc(row.model)}" ${checked.has(row.model) ? 'checked' : ''} /><span>${esc(row.model)}</span></label>`,
            )
            .join('')}
        </div>
      </div>`,
    )
    .join('')}</div>`;
}

function memberChecklistHtml(users: UserRow[], checked: Set<string>): string {
  if (!users.length) return '<span class="dim">No users yet.</span>';
  return `<div class="model-list">${users
    .map(
      (user) => `<label class="check"><input type="checkbox" value="${esc(user.username)}" ${checked.has(user.username) ? 'checked' : ''} /><span>${esc(user.fullName || user.username)} <span class="dim">(${esc(user.username)})</span></span></label>`,
    )
    .join('')}</div>`;
}

async function renderGroups(): Promise<HTMLElement> {
  const [groupsPayload, usersPayload, modelsPayload] = await Promise.all([
    adminFetch('/groups').then((r) => readJson<{ groups: GroupRow[] }>(r)),
    adminFetch('/users').then((r) => readJson<{ users: UserRow[] }>(r)),
    adminFetch('/models').then((r) => readJson<{ rows: ModelRow[] }>(r)),
  ]);
  const groups = groupsPayload?.groups ?? [];
  const users = usersPayload?.users ?? [];
  const catalog = modelsPayload?.rows ?? [];
  const userByUsername = new Map(users.map((user) => [user.username, user]));
  const memberLabel = (username: string) => userByUsername.get(username)?.fullName || username;

  const wrap = el(`
    <div class="page">
      <div class="page-toolbar">
        <span class="chip">${icon('layers', 15)} ${groups.length} ${groups.length === 1 ? 'group' : 'groups'}</span>
        <button type="button" class="btn btn-primary" id="add-group">${icon('plus', 15)} Add group</button>
      </div>
      <section class="panel panel-flush">
        ${
          groups.length
            ? `<div class="table-wrap"><table class="data-table groups-table">
                <thead><tr><th>Group</th><th>Members</th><th>Model grants</th><th>Usage limits</th><th class="right">Actions</th></tr></thead>
                <tbody>
                  ${groups
                    .map(
                      (group) => `<tr>
                      <td>
                        <div class="user-cell-text">
                          <strong>${esc(group.name)}</strong>
                          <span>${esc(group.description || group.id)}</span>
                        </div>
                      </td>
                      <td>${group.usernames.length ? esc(group.usernames.slice(0, 3).map(memberLabel).join(', ')) : '<span class="dim">No members</span>'}${group.usernames.length > 3 ? `<span class="dim"> +${group.usernames.length - 3}</span>` : ''}</td>
                      <td>${group.modelIds.length ? `<span class="mono">${group.modelIds.length} model${group.modelIds.length === 1 ? '' : 's'}</span>` : '<span class="dim">None</span>'}</td>
                      <td><span class="mono">${esc(limitsSummary(group.limits))}</span>${group.usage ? `<span class="dim cell-sub">${fmtNum(group.usage.requests)} req · ${esc(tokens(group.usage.inputTokens + group.usage.outputTokens, group.usage.inputCacheTokens + group.usage.outputCacheTokens))} used</span>` : ''}${limitStatusPill(group.limits, group.usage)}</td>
                      <td class="right">
                        <button type="button" class="btn btn-secondary btn-sm" data-manage-group="${esc(group.id)}">Manage ${icon('chevron', 13)}</button>
                      </td>
                    </tr>`,
                    )
                    .join('')}
                </tbody>
              </table></div>`
            : emptyState('No groups yet', 'Create a group to collect users and grant them models together.', 'layers')
        }
      </section>
    </div>
  `);

  wrap.querySelector('#add-group')?.addEventListener('click', () => openAddGroup(users, catalog));
  wrap.querySelectorAll<HTMLButtonElement>('[data-manage-group]').forEach((button) => {
    button.addEventListener('click', () => {
      const group = groups.find((row) => row.id === button.dataset.manageGroup);
      if (group) openManageGroup(group, users, catalog);
    });
  });
  return wrap;
}

function openAddGroup(users: UserRow[], catalog: ModelRow[]): void {
  const modal = openModal({ title: 'Add group', subtitle: 'Collect users and grant them models together.' });
  modal.body.innerHTML = `
    <form id="create-group" novalidate>
      <div class="form-grid">
        <div class="field"><label for="new-group-name">Name</label><input id="new-group-name" placeholder="Dev Team" autocomplete="off" /></div>
        <div class="field"><label for="new-group-desc">Description</label><input id="new-group-desc" placeholder="Optional" autocomplete="off" /></div>
      </div>
      <label>Members</label>
      <div id="new-group-members">${memberChecklistHtml(users, new Set())}</div>
      <label>Model grants</label>
      <div id="new-group-models">${catalog.length ? modelGroupsHtml(catalog, new Set()) : emptyState('No catalog models', 'Configure a provider key first.', 'bolt')}</div>
      <p class="form-note">Group model grants are added on top of each member's own access.</p>
      <div class="modal-actions">
        <button type="button" class="btn btn-ghost" data-cancel>Cancel</button>
        <button type="submit" class="btn btn-primary" id="create-group-submit">Create group</button>
      </div>
    </form>
  `;
  modal.body.querySelector('[data-cancel]')?.addEventListener('click', modal.close);
  const form = modal.body.querySelector<HTMLFormElement>('#create-group')!;
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void (async () => {
      const name = modal.body.querySelector<HTMLInputElement>('#new-group-name')!.value.trim();
      const description = modal.body.querySelector<HTMLInputElement>('#new-group-desc')!.value.trim();
      if (!name) {
        toast('Group name is required', 'error');
        return;
      }
      const submit = modal.body.querySelector<HTMLButtonElement>('#create-group-submit')!;
      submit.disabled = true;
      submit.textContent = 'Creating…';
      const response = await adminFetch('/groups', {
        method: 'POST',
        body: JSON.stringify({
          name,
          description,
          usernames: [...modal.body.querySelectorAll<HTMLInputElement>('#new-group-members input:checked')].map((input) => input.value),
          modelIds: [...modal.body.querySelectorAll<HTMLInputElement>('#new-group-models input:checked')].map((input) => input.value),
        }),
      });
      const body = await readJson<unknown>(response);
      if (!response.ok) {
        toast(apiMessage(body, 'Could not create group'), 'error');
        submit.disabled = false;
        submit.textContent = 'Create group';
        return;
      }
      toast('Group created');
      modal.close();
      void render();
    })();
  });
}

function openManageGroup(group: GroupRow, users: UserRow[], catalog: ModelRow[]): void {
  const modal = openModal({ title: group.name, subtitle: group.description || group.id, wide: true });
  modal.body.innerHTML = `
    <div class="manage">
      <section class="manage-section">
        <div class="manage-head"><h3>Profile</h3><p>Group name and description.</p></div>
        <div class="form-grid">
          <div class="field"><label for="g-name">Name</label><input id="g-name" value="${esc(group.name)}" /></div>
          <div class="field"><label for="g-desc">Description</label><input id="g-desc" value="${esc(group.description)}" placeholder="Optional" /></div>
        </div>
        <div class="manage-actions"><button type="button" class="btn btn-primary btn-sm" id="save-group">Save profile</button></div>
      </section>

      <section class="manage-section">
        <div class="manage-head"><h3>Members</h3><p>Users in this group${group.modelIds.length ? ` inherit its ${group.modelIds.length} model grant${group.modelIds.length === 1 ? '' : 's'}` : ''}.</p></div>
        <div id="group-members">${memberChecklistHtml(users, new Set(group.usernames))}</div>
        <div class="manage-actions"><button type="button" class="btn btn-primary btn-sm" id="save-members">Save members</button></div>
      </section>

      <section class="manage-section">
        <div class="manage-head"><h3>Model grants</h3><p>Added on top of each member's own access; never removes models a member already has.</p></div>
        ${catalog.length ? `<div id="group-models">${modelGroupsHtml(catalog, new Set(group.modelIds))}</div><div class="manage-actions"><button type="button" class="btn btn-primary btn-sm" id="save-group-models">Save model grants</button></div>` : emptyState('No catalog models', 'Configure a provider key first.', 'bolt')}
      </section>

      ${limitsSectionHtml('g', defaultLimitsPayload({ limits: group.limits, usage: group.usage }), 'Caps on the summed lifetime usage of this group\u2019s members.')}

      <section class="manage-section danger-zone">
        <div><h3>Delete group</h3><p>Removes the group and its memberships and model grants. Users are not deleted.</p></div>
        <button type="button" class="btn btn-danger btn-sm" id="delete-group">${icon('trash', 14)} Delete group</button>
      </section>
    </div>
  `;

  const body = modal.body;
  body.querySelector('#save-group')?.addEventListener('click', () => {
    void (async () => {
      const name = body.querySelector<HTMLInputElement>('#g-name')!.value.trim();
      const description = body.querySelector<HTMLInputElement>('#g-desc')!.value.trim();
      const response = await adminFetch(`/groups/${encodeURIComponent(group.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ name, description }),
      });
      if (!response.ok) {
        toast(apiMessage(await readJson(response), 'Could not save group'), 'error');
        return;
      }
      toast('Group updated');
      modal.close();
      await render();
    })();
  });

  body.querySelector('#save-members')?.addEventListener('click', () => {
    void (async () => {
      const usernames = [...body.querySelectorAll<HTMLInputElement>('#group-members input:checked')].map((input) => input.value);
      const response = await adminFetch(`/groups/${encodeURIComponent(group.id)}/members`, {
        method: 'PUT',
        body: JSON.stringify({ usernames }),
      });
      if (!response.ok) {
        toast(apiMessage(await readJson(response), 'Could not save members'), 'error');
        return;
      }
      toast(`${usernames.length} member${usernames.length === 1 ? '' : 's'} saved`);
    })();
  });

  body.querySelector('#save-group-models')?.addEventListener('click', () => {
    void (async () => {
      const modelIds = [...body.querySelectorAll<HTMLInputElement>('#group-models input:checked')].map((input) => input.value);
      const response = await adminFetch(`/groups/${encodeURIComponent(group.id)}/models`, {
        method: 'PUT',
        body: JSON.stringify({ modelIds }),
      });
      if (!response.ok) {
        toast(apiMessage(await readJson(response), 'Could not save model grants'), 'error');
        return;
      }
      toast(`${modelIds.length} model grant${modelIds.length === 1 ? '' : 's'} saved`);
    })();
  });

  body.querySelector('#g-save-limits')?.addEventListener('click', () => {
    void saveLimits(body, 'g', `/groups/${encodeURIComponent(group.id)}/limits`);
  });

  body.querySelector('#delete-group')?.addEventListener('click', () => {
    void (async () => {
      if (!window.confirm(`Delete ${group.name}? Members keep their own access.`)) return;
      const response = await adminFetch(`/groups/${encodeURIComponent(group.id)}`, { method: 'DELETE' });
      if (!response.ok) {
        toast(apiMessage(await readJson(response), 'Could not delete group'), 'error');
        return;
      }
      toast('Group deleted');
      modal.close();
      await render();
    })();
  });
}

/* ---------------------------------------------------------------------- logs */

async function renderLogs(preselect: string): Promise<HTMLElement> {
  const [payload, usersPayload] = await Promise.all([
    adminFetch('/logs?limit=500').then((r) => readJson<{ total: number; items: LogRow[] }>(r)),
    adminFetch('/users').then((r) => readJson<{ users: UserRow[] }>(r)),
  ]);
  const all = payload?.items ?? [];
  const users = usersPayload?.users ?? [];
  const wrap = el(`
    <div class="page">
      <section class="panel">
        <div class="panel-head logs-head">
          <div><h2>All requests</h2><p><span id="log-count">${fmtNum(payload?.total ?? all.length)}</span> total requests</p></div>
          <div class="filters">
            <select id="log-user" class="select">
              <option value="">All users</option>
              ${users.map((user) => `<option value="${esc(user.username)}" ${user.username === preselect ? 'selected' : ''}>${esc(user.username)}</option>`).join('')}
            </select>
            <select id="log-status" class="select">
              <option value="">Any status</option>
              <option value="good">2xx success</option>
              <option value="warn">4xx client</option>
              <option value="bad">5xx error</option>
            </select>
            <div class="input-wrap small">
              ${icon('search', 15)}
              <input id="log-search" placeholder="Search endpoint or model" autocomplete="off" />
            </div>
          </div>
        </div>
        <div id="log-body"></div>
      </section>
    </div>
  `);
  const body = wrap.querySelector<HTMLElement>('#log-body')!;
  const userFilter = wrap.querySelector<HTMLSelectElement>('#log-user')!;
  const statusFilter = wrap.querySelector<HTMLSelectElement>('#log-status')!;
  const search = wrap.querySelector<HTMLInputElement>('#log-search')!;

  const draw = () => {
    const query = search.value.trim().toLowerCase();
    const user = userFilter.value;
    const status = statusFilter.value;
    const visible = all.filter(
      (row) =>
        (!user || row.username === user) &&
        (!status || statusClass(row.code) === status) &&
        (!query ||
          row.endpoint.toLowerCase().includes(query) ||
          row.model.toLowerCase().includes(query) ||
          row.username.toLowerCase().includes(query)),
    );
    if (!visible.length) {
      body.innerHTML = emptyState(
        all.length ? 'No matching requests' : 'No requests yet',
        all.length ? 'Adjust the filters to widen the search.' : 'Gateway calls will appear here as they happen.',
        'logs',
      );
      return;
    }
    body.innerHTML = `<div class="table-wrap"><table class="data-table logs-table">
      <thead><tr><th>Status</th><th>Endpoint</th><th>Model</th><th>User</th><th>IP</th><th class="num">In</th><th class="num">Out</th><th class="num">When</th></tr></thead>
      <tbody>
        ${visible
          .map(
            (row) => `<tr>
              <td><span class="pill ${statusClass(row.code)}">${esc(row.code)}</span></td>
              <td><span class="method ${row.method === 'GET' ? 'get' : 'post'}">${esc(row.method)}</span><span class="mono ellipsis">${esc(row.endpoint)}</span></td>
              <td class="mono ellipsis">${esc(row.model || '—')}</td>
              <td>${esc(row.username)}</td>
              <td class="mono dim">${esc(row.ip || '—')}</td>
              <td class="num mono">${esc(tokens(row.inputTokens, row.inputCacheTokens))}</td>
              <td class="num mono">${esc(tokens(row.outputTokens, row.outputCacheTokens))}</td>
              <td class="num dim" title="${esc(stamp(row.createdAt))}">${esc(relative(row.createdAt))}</td>
            </tr>`,
          )
          .join('')}
      </tbody>
    </table></div>`;
  };
  userFilter.addEventListener('change', () => {
    if (userFilter.value) {
      location.hash = `#/logs?username=${encodeURIComponent(userFilter.value)}`;
    }
    draw();
  });
  statusFilter.addEventListener('change', draw);
  search.addEventListener('input', draw);
  draw();
  return wrap;
}

window.addEventListener('hashchange', () => void render());
void render();
