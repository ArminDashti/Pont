import { describe, expect, it } from 'vitest';

import { OpenAiToResponsesStream, openAiChatToResponsesRequest, openAiCompletionToResponsesResponse } from './openai-to-responses.js';
import {
  ResponsesToOpenAiStream,
  responsesRequestToOpenAiChat,
  responsesToOpenAiCompletion,
} from './responses-to-openai.js';

describe('responses bridge', () => {
  it('maps chat/completions to Responses input items, tools, and reasoning', () => {
    const request = openAiChatToResponsesRequest({
      model: 'grok-4.7',
      messages: [
        { role: 'system', content: 'Be brief.' },
        { role: 'user', content: [{ type: 'text', text: 'Weather?' }] },
        {
          role: 'assistant',
          content: null,
          tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'weather', arguments: '{"city":"Oslo"}' } }],
        },
        { role: 'tool', tool_call_id: 'call_1', content: '5C' },
      ],
      tools: [{ type: 'function', function: { name: 'weather', parameters: { type: 'object' } } }],
      tool_choice: 'required',
      max_tokens: 16,
      reasoning_effort: 'high',
      stream: true,
    });

    expect(request).toMatchObject({
      model: 'grok-4.7',
      instructions: 'Be brief.',
      input: [
        { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Weather?' }] },
        { type: 'function_call', call_id: 'call_1', name: 'weather', arguments: '{"city":"Oslo"}' },
        { type: 'function_call_output', call_id: 'call_1', output: '5C' },
      ],
      tools: [{ type: 'function', name: 'weather', parameters: { type: 'object' } }],
      tool_choice: 'required',
      max_output_tokens: 16,
      reasoning: { effort: 'high' },
      stream: true,
    });
  });

  it('maps a completed responses payload to chat.completion with tools and usage', () => {
    const completion = responsesToOpenAiCompletion({
      id: 'resp_1',
      model: 'grok-4.7',
      status: 'completed',
      output: [
        {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: 'OK' }],
        },
        { type: 'function_call', call_id: 'call_9', name: 'weather', arguments: '{"city":"Oslo"}' },
      ],
      usage: {
        input_tokens: 3,
        input_tokens_details: { cached_tokens: 1 },
        output_tokens: 1,
        output_tokens_details: { reasoning_tokens: 2 },
        total_tokens: 4,
      },
    });
    expect(completion.choices).toEqual([
      {
        index: 0,
        message: {
          role: 'assistant',
          content: 'OK',
          tool_calls: [
            { id: 'call_9', type: 'function', function: { name: 'weather', arguments: '{"city":"Oslo"}' } },
          ],
        },
        finish_reason: 'tool_calls',
      },
    ]);
    expect(completion.usage).toEqual({
      prompt_tokens: 3,
      completion_tokens: 1,
      total_tokens: 4,
      prompt_tokens_details: { cached_tokens: 1 },
      completion_tokens_details: { reasoning_tokens: 2 },
    });
  });

  it('maps a Responses request to chat messages', () => {
    expect(
      responsesRequestToOpenAiChat({
        model: 'grok-4.7',
        instructions: 'Be brief.',
        input: [
          { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Hi' }] },
          { type: 'function_call', call_id: 'c1', name: 'weather', arguments: '{}' },
          { type: 'function_call_output', call_id: 'c1', output: '5C' },
        ],
        max_output_tokens: 8,
        text: { format: { type: 'json_schema', name: 'out', schema: { type: 'object' } } },
      }),
    ).toMatchObject({
      model: 'grok-4.7',
      messages: [
        { role: 'system', content: 'Be brief.' },
        { role: 'user', content: 'Hi' },
        {
          role: 'assistant',
          content: null,
          tool_calls: [{ id: 'c1', type: 'function', function: { name: 'weather', arguments: '{}' } }],
        },
        { role: 'tool', tool_call_id: 'c1', content: '5C' },
      ],
      max_tokens: 8,
      response_format: { type: 'json_schema', json_schema: { name: 'out', schema: { type: 'object' } } },
    });
  });

  it('streams output_text deltas as chat chunks', () => {
    const converter = new ResponsesToOpenAiStream();
    const sse =
      'event: response.created\n' +
      'data: {"type":"response.created","response":{"id":"r1","model":"grok-4.7"}}\n\n' +
      'event: response.output_text.delta\n' +
      'data: {"type":"response.output_text.delta","delta":"OK"}\n\n' +
      'event: response.completed\n' +
      'data: {"type":"response.completed","response":{"id":"r1","model":"grok-4.7","usage":{"input_tokens":2,"output_tokens":1,"total_tokens":3}}}\n\n';
    const out = converter.feed(sse) + converter.flush();
    expect(out).toContain('"content":"OK"');
    expect(out).toContain('"finish_reason":"stop"');
    expect(out).toContain('"prompt_tokens":2');
    expect(out).toContain('[DONE]');
  });

  it('streams chat chunks as Responses events with tools', () => {
    const converter = new OpenAiToResponsesStream();
    const sse =
      'data: {"id":"c1","model":"glm-5.4","choices":[{"index":0,"delta":{"role":"assistant","content":"Hi"},"finish_reason":null}]}\n\n' +
      'data: {"id":"c1","model":"glm-5.4","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"weather","arguments":"{\\"city\\":"}}]},"finish_reason":null}]}\n\n' +
      'data: {"id":"c1","model":"glm-5.4","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"Oslo\\"}"}}]},"finish_reason":"tool_calls"}]}\n\n' +
      'data: [DONE]\n\n';
    const out = converter.feed(sse) + converter.flush();
    expect(out).toContain('event: response.created');
    expect(out).toContain('event: response.output_text.delta');
    expect(out).toContain('event: response.output_item.added');
    expect(out).toContain('"type":"function_call"');
    expect(out).toContain('event: response.completed');
    expect(out).toContain('"arguments":"{\\"city\\":\\"Oslo\\"}"');
  });

  it('builds a Responses object from a chat completion', () => {
    const response = openAiCompletionToResponsesResponse({
      id: 'chatcmpl-1',
      model: 'glm-5.4',
      created: 1700000000,
      choices: [{ index: 0, finish_reason: 'length', message: { role: 'assistant', content: 'partial' } }],
      usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 },
    });
    expect(response).toMatchObject({
      id: 'chatcmpl-1',
      object: 'response',
      status: 'incomplete',
      incomplete_details: { reason: 'max_output_tokens' },
      output_text: 'partial',
      usage: { input_tokens: 2, output_tokens: 3, total_tokens: 5 },
    });
  });
});
