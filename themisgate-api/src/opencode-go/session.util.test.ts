import { describe, expect, it } from 'vitest';

import { resolveSession, stableSessionId, SESSION_HEADER } from './session.util.js';

const userTurn = { model: 'glm-5.4', messages: [{ role: 'user', content: 'Refactor the parser' }] };

describe('resolveSession', () => {
  it('passes through the client x-opencode-session header', () => {
    const result = resolveSession({ headers: { [SESSION_HEADER]: 'task-abc' }, body: userTurn });
    expect(result).toMatchObject({
      sessionId: 'task-abc',
      source: 'client',
      generated: false,
      sendOpencodeHeader: true,
    });
  });

  it.each([
    ['x-claude-code-session-id', 'claude-session'],
    ['session_id', 'codex-session'],
    ['session-id', 'dash-session'],
    ['x-session-id', 'x-session'],
    ['x-session-affinity', 'affinity'],
    ['x-conversation-id', 'conversation'],
  ])('preserves the native %s header without injecting x-opencode-session', (header, value) => {
    const result = resolveSession({ headers: { [header]: value }, body: userTurn });
    expect(result).toMatchObject({
      sessionId: value,
      source: 'native',
      sourceHeader: header,
      sendOpencodeHeader: false,
      generated: false,
    });
  });

  it('uses OpenRouter session_id or prompt_cache_key from the body', () => {
    expect(resolveSession({ headers: {}, body: { model: 'x', session_id: 's-body' } })).toMatchObject({
      sessionId: 's-body',
      source: 'body',
      sendOpencodeHeader: true,
    });
    expect(resolveSession({ headers: {}, body: { model: 'x', prompt_cache_key: 'cache-key' } })).toMatchObject({
      sessionId: 'cache-key',
      source: 'body',
    });
  });

  it("uses Claude Code's JSON metadata.user_id session id", () => {
    const result = resolveSession({
      headers: {},
      body: {
        model: 'claude-haiku-5-5',
        metadata: { user_id: JSON.stringify({ device_id: 'd', account_uuid: 'a', session_id: 'cc-session' }) },
      },
    });
    expect(result.sessionId).toBe('cc-session');
  });

  it('derives a stable id per conversation when no client session is present', () => {
    const first = resolveSession({ headers: {}, body: userTurn, username: 'armin' });
    const second = resolveSession({
      headers: {},
      body: {
        model: 'glm-5.4',
        messages: [
          { role: 'user', content: 'Refactor the parser' },
          { role: 'assistant', content: 'Sure' },
          { role: 'user', content: 'Again' },
        ],
      },
      username: 'armin',
    });

    expect(first).toMatchObject({ source: 'derived', generated: true, sendOpencodeHeader: true });
    expect(second.sessionId).toBe(first.sessionId);
    expect(first.sessionId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it('derives from responses input too', () => {
    const a = resolveSession({ headers: {}, body: { model: 'gpt-6-luna', input: 'Fix the tests' }, username: 'u' });
    const b = resolveSession({ headers: {}, body: { model: 'gpt-6-luna', input: 'Fix the tests' }, username: 'u' });
    expect(a.sessionId).toBe(b.sessionId);
  });

  it('separates sessions for different users', () => {
    const a = resolveSession({ headers: {}, body: userTurn, username: 'a' });
    const b = resolveSession({ headers: {}, body: userTurn, username: 'b' });
    expect(a.sessionId).not.toBe(b.sessionId);
  });

  it('falls back to a random uuid when the body is empty', () => {
    const result = resolveSession({ headers: {}, body: undefined });
    expect(result.source).toBe('generated');
    expect(result.sessionId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    expect(stableSessionId('x')).not.toBe(stableSessionId('y'));
  });
});
