import { describe, expect, it } from 'vitest';

import {
  bridgeStream,
  chatRequestTo,
  chatResponseTo,
  requestToChat,
  responseToChat,
  StreamChain,
  translateRequestBody,
  translateResponseBody,
} from './chat-bridge.js';

const chatRequest = {
  model: 'glm-5.4',
  messages: [
    { role: 'system', content: 'Be brief.' },
    { role: 'user', content: 'Hi' },
  ],
  max_tokens: 64,
};

const chatCompletion = {
  id: 'chatcmpl-1',
  model: 'glm-5.4',
  choices: [
    {
      index: 0,
      finish_reason: 'stop',
      message: { role: 'assistant', content: 'Hello' },
    },
  ],
  usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 },
};

const anthropicMessage = {
  id: 'msg_1',
  type: 'message',
  role: 'assistant',
  model: 'claude-haiku-5-5',
  content: [{ type: 'text', text: 'Hello' }],
  stop_reason: 'end_turn',
  usage: { input_tokens: 3, output_tokens: 1 },
};

const responsesResponse = {
  id: 'resp_1',
  model: 'grok-4.7',
  status: 'completed',
  output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Hello' }] }],
  usage: { input_tokens: 3, output_tokens: 1, total_tokens: 4 },
};

describe('protocol bridge pivot', () => {
  it('passes same-protocol bodies through untouched', () => {
    expect(translateRequestBody('messages', 'messages', chatRequest)).toBe(chatRequest);
    expect(translateResponseBody('responses', 'responses', responsesResponse)).toBe(responsesResponse);
  });

  it('converts requests into the chat pivot and out again', () => {
    const chatFromAnthropic = requestToChat('messages', {
      model: 'claude-haiku-5-5',
      max_tokens: 32,
      messages: [{ role: 'assistant', content: [{ type: 'text', text: 'Hello' }] }],
    });
    expect(chatFromAnthropic.messages).toEqual([{ role: 'assistant', content: 'Hello' }]);
    expect(chatRequestTo('responses', chatRequest)).toMatchObject({
      model: 'glm-5.4',
      input: [
        { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Hi' }] },
      ],
      instructions: 'Be brief.',
      max_output_tokens: 64,
    });
  });

  it('bridges messages → responses end to end on the chat pivot', () => {
    const upstream = translateRequestBody('messages', 'responses', {
      model: 'grok-4.7',
      max_tokens: 32,
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Weather?' }] }],
      tools: [{ name: 'weather', input_schema: { type: 'object' } }],
    });
    expect(upstream).toMatchObject({
      model: 'grok-4.7',
      max_output_tokens: 32,
      input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Weather?' }] }],
      tools: [{ type: 'function', name: 'weather' }],
    });

    const response = translateResponseBody('messages', 'responses', {
      ...responsesResponse,
      output: [
        {
          type: 'function_call',
          call_id: 'call_1',
          name: 'weather',
          arguments: '{"city":"Oslo"}',
        },
      ],
    });
    expect(response).toMatchObject({
      type: 'message',
      stop_reason: 'tool_use',
      content: [
        { type: 'tool_use', id: 'call_1', name: 'weather', input: { city: 'Oslo' } },
      ],
    });
  });

  it('bridges responses → messages end to end on the chat pivot', () => {
    const upstream = translateRequestBody('responses', 'messages', {
      model: 'claude-haiku-5-5',
      input: 'Hi',
      instructions: 'Be brief.',
    });
    expect(upstream).toMatchObject({
      model: 'claude-haiku-5-5',
      system: 'Be brief.',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
    });

    const response = translateResponseBody('responses', 'messages', anthropicMessage);
    expect(response).toMatchObject({
      object: 'response',
      status: 'completed',
      output_text: 'Hello',
      output: [{ type: 'message', content: [{ type: 'output_text', text: 'Hello' }] }],
    });
  });

  it('pipes streaming bytes through a decoder and encoder', () => {
    const chain = new StreamChain(
      {
        feed: (text) => text.toUpperCase(),
        flush: () => '!',
      },
      {
        feed: (text) => `[${text}]`,
        flush: () => '?',
      },
    );
    expect(chain.feed('ab')).toBe('[AB]');
    expect(chain.flush()).toBe('[!]?');
  });

  it('returns no stream converter for same-protocol calls', () => {
    expect(bridgeStream('chat', 'chat')).toBeUndefined();
    expect(bridgeStream('messages', 'chat')).toBeDefined();
    expect(bridgeStream('chat', 'messages')).toBeDefined();
    expect(bridgeStream('responses', 'chat')).toBeDefined();
    expect(bridgeStream('messages', 'responses')).toBeDefined();
  });

  it('translates a chat stream into Responses SSE events', () => {
    const converter = bridgeStream('responses', 'chat')!;
    const output =
      converter.feed(
        'data: {"id":"c1","model":"glm-5.4","choices":[{"index":0,"delta":{"role":"assistant","content":"Hi"},"finish_reason":null}]}\n\n' +
          'data: {"id":"c1","model":"glm-5.4","choices":[{"index":0,"delta":{"content":""},"finish_reason":"stop"}],"usage":{"prompt_tokens":2,"completion_tokens":1,"total_tokens":3}}\n\n' +
          'data: [DONE]\n\n',
      ) + converter.flush();

    expect(output).toContain('event: response.created');
    expect(output).toContain('event: response.output_text.delta');
    expect(output).toContain('"delta":"Hi"');
    expect(output).toContain('event: response.completed');
    expect(output).toContain('"input_tokens":2');
  });

  it('translates a chat stream into Anthropic SSE events', () => {
    const converter = bridgeStream('messages', 'chat')!;
    const output =
      converter.feed(
        'data: {"id":"c1","model":"glm-5.4","choices":[{"index":0,"delta":{"role":"assistant","content":"Hi"},"finish_reason":null}]}\n\n' +
          'data: {"id":"c1","model":"glm-5.4","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":2,"completion_tokens":1,"total_tokens":3}}\n\n' +
          'data: [DONE]\n\n',
      ) + converter.flush();

    expect(output).toContain('event: message_start');
    expect(output).toContain('"text_delta","text":"Hi"');
    expect(output).toContain('"stop_reason":"tool_use"');
    expect(output).toContain('event: message_stop');
  });

  it('translates an Anthropic stream into chat chunks', () => {
    const converter = bridgeStream('chat', 'messages')!;
    const output =
      converter.feed(
        'event: message_start\ndata: {"type":"message_start","message":{"id":"m","model":"claude-haiku-5-5","usage":{"input_tokens":5,"cache_read_input_tokens":2}}}\n\n' +
          'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hi"}}\n\n' +
          'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":1}}\n\n' +
          'event: message_stop\ndata: {"type":"message_stop"}\n\n',
      ) + converter.flush();

    expect(output).toContain('"content":"Hi"');
    expect(output).toContain('"finish_reason":"stop"');
    expect(output).toContain('"prompt_tokens":7');
    expect(output).toContain('"cached_tokens":2');
    expect(output).toContain('[DONE]');
  });

  it('translates a Responses stream into chat chunks', () => {
    const converter = bridgeStream('chat', 'responses')!;
    const output =
      converter.feed(
        'event: response.created\ndata: {"type":"response.created","response":{"id":"r1","model":"grok-4.7"}}\n\n' +
          'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"Hi"}\n\n' +
          'event: response.completed\ndata: {"type":"response.completed","response":{"id":"r1","model":"grok-4.7","status":"completed","usage":{"input_tokens":2,"output_tokens":1,"total_tokens":3}}}\n\n',
      ) + converter.flush();

    expect(output).toContain('"content":"Hi"');
    expect(output).toContain('"finish_reason":"stop"');
    expect(output).toContain('"prompt_tokens":2');
    expect(output).toContain('[DONE]');
  });

  it('translates a Responses stream into Anthropic events through the chat pivot', () => {
    const converter = bridgeStream('messages', 'responses')!;
    const output =
      converter.feed(
        'event: response.created\ndata: {"type":"response.created","response":{"id":"r1","model":"grok-4.7"}}\n\n' +
          'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"Hi"}\n\n' +
          'event: response.completed\ndata: {"type":"response.completed","response":{"id":"r1","model":"grok-4.7","status":"completed","usage":{"input_tokens":2,"output_tokens":1,"total_tokens":3}}}\n\n',
      ) + converter.flush();

    expect(output).toContain('event: message_start');
    expect(output).toContain('"text_delta","text":"Hi"');
    expect(output).toContain('event: message_stop');
  });

  it('maps response bodies back into the client protocol', () => {
    expect(chatResponseTo('messages', chatCompletion)).toMatchObject({
      type: 'message',
      stop_reason: 'end_turn',
      usage: { input_tokens: 3, output_tokens: 1 },
    });
    expect(responseToChat('responses', responsesResponse)).toMatchObject({
      object: 'chat.completion',
      choices: [{ message: { content: 'Hello' } }],
    });
  });
});
