import { type JsonObject, asArray, asObject, isJsonObject } from '../anthropic-bridge/json.js';

function textOf(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }
  return asArray(content)
    .map((part) => asObject(part))
    .filter((part) => (part.type === 'text' || part.type === 'input_text' || part.type === 'output_text') && typeof part.text === 'string')
    .map((part) => part.text as string)
    .join('\n');
}

function convertResponsesTools(tools: unknown): JsonObject[] | undefined {
  const converted = asArray(tools)
    .map((tool) => asObject(tool))
    .filter((tool) => tool.type === 'function' && typeof tool.name === 'string')
    .map((tool) => ({
      type: 'function',
      function: {
        name: tool.name,
        ...(typeof tool.description === 'string' ? { description: tool.description } : {}),
        parameters: isJsonObject(tool.parameters) ? tool.parameters : { type: 'object', properties: {} },
      },
    }));
  return converted.length > 0 ? converted : undefined;
}

function convertResponsesToolChoice(choice: unknown): unknown {
  if (choice === 'auto' || choice === 'none' || choice === 'required') {
    return choice;
  }
  if (isJsonObject(choice) && choice.type === 'function' && typeof choice.name === 'string') {
    return { type: 'function', function: { name: choice.name } };
  }
  return undefined;
}

function messageContent(content: unknown): JsonObject[] {
  const parts: JsonObject[] = [];
  for (const part of asArray(content)) {
    const item = asObject(part);
    if ((item.type === 'input_text' || item.type === 'output_text' || item.type === 'text') && typeof item.text === 'string') {
      parts.push({ type: 'text', text: item.text });
    } else if (item.type === 'input_image' && typeof item.image_url === 'string') {
      parts.push({ type: 'image_url', image_url: { url: item.image_url } });
    }
  }
  return parts;
}

/** Converts a Responses API request into an OpenAI chat/completions request. */
export function responsesRequestToOpenAiChat(body: JsonObject): JsonObject {
  const messages: JsonObject[] = [];
  if (typeof body.instructions === 'string' && body.instructions.trim()) {
    messages.push({ role: 'system', content: body.instructions });
  }
  const input = body.input;
  if (typeof input === 'string') {
    messages.push({ role: 'user', content: input });
  } else {
    for (const entry of asArray(input)) {
      const item = asObject(entry);
      if (typeof item.role === 'string') {
        const parts = messageContent(item.content);
        const content =
          parts.length === 0
            ? ''
            : parts.length === 1 && parts[0].type === 'text'
              ? String(parts[0].text ?? '')
              : parts;
        messages.push({ role: item.role, content });
      } else if (item.type === 'function_call' || item.type === 'function_call_output') {
        if (item.type === 'function_call') {
          const row: JsonObject = { role: 'assistant', content: null, tool_calls: [
            {
              id: item.call_id,
              type: 'function',
              function: {
                name: item.name,
                arguments: typeof item.arguments === 'string' ? item.arguments : JSON.stringify(item.arguments ?? {}),
              },
            },
          ] };
          messages.push(row);
        } else {
          messages.push({ role: 'tool', tool_call_id: item.call_id, content: textOf(item.output) });
        }
      }
    }
  }

  const request: JsonObject = { model: body.model, messages, stream: body.stream === true };
  if (typeof body.max_output_tokens === 'number') {
    request.max_tokens = body.max_output_tokens;
  }
  if (typeof body.temperature === 'number') {
    request.temperature = body.temperature;
  }
  if (typeof body.top_p === 'number') {
    request.top_p = body.top_p;
  }
  if (typeof body.top_k === 'number') {
    request.top_k = body.top_k;
  }
  if (typeof body.parallel_tool_calls === 'boolean') {
    request.parallel_tool_calls = body.parallel_tool_calls;
  }
  if (typeof body.service_tier === 'string') {
    request.service_tier = body.service_tier;
  }
  if (isJsonObject(body.metadata)) {
    request.metadata = body.metadata;
  }
  if (typeof body.safety_identifier === 'string' && body.safety_identifier.trim()) {
    request.user = body.safety_identifier.trim();
  }
  for (const key of ['prompt_cache_key', 'session_id']) {
    if (body[key] !== undefined) {
      request[key] = body[key];
    }
  }
  const reasoning = isJsonObject(body.reasoning) ? body.reasoning : undefined;
  if (typeof reasoning?.effort === 'string') {
    request.reasoning_effort = reasoning.effort;
  } else if (typeof reasoning?.max_tokens === 'number') {
    request.reasoning = { max_tokens: reasoning.max_tokens };
  }
  const format = isJsonObject(body.text) && isJsonObject(body.text.format) ? body.text.format : undefined;
  if (format?.type === 'json_schema' && isJsonObject(format.schema)) {
    request.response_format = {
      type: 'json_schema',
      json_schema: {
        name: typeof format.name === 'string' ? format.name : 'output',
        schema: format.schema,
        ...(typeof format.strict === 'boolean' ? { strict: format.strict } : {}),
      },
    };
  }
  const tools = convertResponsesTools(body.tools);
  if (tools) {
    request.tools = tools;
    if (body.tool_choice !== undefined) {
      const choice = convertResponsesToolChoice(body.tool_choice);
      if (choice !== undefined) {
        request.tool_choice = choice;
      }
    }
  }
  return request;
}

function numberOrZero(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function textFromResponse(response: JsonObject): string {
  if (typeof response.output_text === 'string' && response.output_text.length > 0) {
    return response.output_text;
  }
  const parts = asArray(response.output).flatMap((item) => {
    const block = asObject(item);
    if (block.type !== 'message') {
      return [];
    }
    return asArray(block.content).flatMap((part) => {
      const content = asObject(part);
      return content.type === 'output_text' && typeof content.text === 'string' ? [content.text] : [];
    });
  });
  return parts.join('');
}

function reasoningFromResponse(response: JsonObject): string {
  const parts: string[] = [];
  for (const item of asArray(response.output)) {
    const block = asObject(item);
    if (block.type !== 'reasoning') {
      continue;
    }
    for (const summary of asArray(block.summary)) {
      const text = asObject(summary).text;
      if (typeof text === 'string') {
        parts.push(text);
      }
    }
  }
  return parts.join('');
}

function toolCallsFromResponse(response: JsonObject): JsonObject[] {
  return asArray(response.output).flatMap((item) => {
    const block = asObject(item);
    if (block.type !== 'function_call') {
      return [];
    }
    return [
      {
        id: block.call_id ?? block.id,
        type: 'function',
        function: {
          name: block.name,
          arguments: typeof block.arguments === 'string' ? block.arguments : JSON.stringify(block.arguments ?? {}),
        },
      },
    ];
  });
}

function usageOf(response: JsonObject): JsonObject {
  const usage = asObject(response.usage);
  const prompt = numberOrZero(usage.input_tokens);
  const completion = numberOrZero(usage.output_tokens);
  const result: JsonObject = {
    prompt_tokens: prompt,
    completion_tokens: completion,
    total_tokens: numberOrZero(usage.total_tokens) || prompt + completion,
  };
  const cached = numberOrZero(asObject(usage.input_tokens_details).cached_tokens);
  if (cached > 0) {
    result.prompt_tokens_details = { cached_tokens: cached };
  }
  const reasoning = numberOrZero(asObject(usage.output_tokens_details).reasoning_tokens);
  if (reasoning > 0) {
    result.completion_tokens_details = { reasoning_tokens: reasoning };
  }
  return result;
}

function finishReasonOf(response: JsonObject, toolCalls: JsonObject[]): string {
  const status = typeof response.status === 'string' ? response.status : 'completed';
  const incomplete = asObject(response.incomplete_details);
  if (status === 'incomplete') {
    return incomplete.reason === 'content_filter' ? 'content_filter' : 'length';
  }
  if (status === 'failed') {
    return 'error';
  }
  if (toolCalls.length > 0) {
    return 'tool_calls';
  }
  return 'stop';
}

/** Converts a non-streaming Responses API payload into an OpenAI chat.completion object. */
export function responsesToOpenAiCompletion(response: JsonObject): JsonObject {
  const text = textFromResponse(response);
  const reasoning = reasoningFromResponse(response);
  const toolCalls = toolCallsFromResponse(response);
  const assistant: JsonObject = { role: 'assistant', content: text.length > 0 ? text : null };
  if (reasoning.length > 0) {
    assistant.reasoning_content = reasoning;
  }
  if (toolCalls.length > 0) {
    assistant.tool_calls = toolCalls;
  }
  const completion: JsonObject = {
    id: response.id,
    object: 'chat.completion',
    created: Number(response.created_at) || Math.floor(Date.now() / 1000),
    model: response.model,
    choices: [{ index: 0, message: assistant, finish_reason: finishReasonOf(response, toolCalls) }],
    usage: usageOf(response),
  };
  if (isJsonObject(response.error)) {
    completion.error = response.error;
  }
  return completion;
}

function chunk(
  id: string,
  model: string,
  created: number,
  delta: JsonObject,
  finishReason?: string,
): string {
  const choice: JsonObject = { index: 0, delta };
  if (finishReason) {
    choice.finish_reason = finishReason;
  }
  const payload: JsonObject = {
    id,
    object: 'chat.completion.chunk',
    created,
    model,
    choices: [choice],
  };
  return `data: ${JSON.stringify(payload)}\n\n`;
}

interface ResponsesToChatState {
  buffer: string;
  id: string;
  model: string;
  created: number;
  started: boolean;
  finished: boolean;
  failed: boolean;
  usage: JsonObject;
  text: string;
  reasoning: string;
  nextToolIndex: number;
  toolIndexByItem: Map<string, number>;
  toolNameByItem: Map<string, string>;
  stopReason: string;
}

/** Stateful converter from Responses SSE to OpenAI chat.completion.chunk SSE. */
export class ResponsesToOpenAiStream {
  private readonly state: ResponsesToChatState = {
    buffer: '',
    id: '',
    model: '',
    created: Math.floor(Date.now() / 1000),
    started: false,
    finished: false,
    failed: false,
    usage: {},
    text: '',
    reasoning: '',
    nextToolIndex: 0,
    toolIndexByItem: new Map(),
    toolNameByItem: new Map(),
    stopReason: 'stop',
  };

  feed(text: string): string {
    this.state.buffer += text;
    let output = '';
    let boundary = this.state.buffer.indexOf('\n\n');
    while (boundary !== -1) {
      const raw = this.state.buffer.slice(0, boundary);
      this.state.buffer = this.state.buffer.slice(boundary + 2);
      output += this.convertEvent(raw);
      boundary = this.state.buffer.indexOf('\n\n');
    }
    return output;
  }

  flush(): string {
    const pending = this.state.buffer.trim().length > 0 ? this.convertEvent(this.state.buffer) : '';
    this.state.buffer = '';
    return pending + this.finish();
  }

  private convertEvent(rawEvent: string): string {
    const dataLine = rawEvent.split('\n').find((line) => line.startsWith('data:'));
    if (!dataLine) {
      return '';
    }
    const payload = dataLine.slice('data:'.length).trim();
    if (!payload || payload === '[DONE]') {
      return payload === '[DONE]' ? this.finish() : '';
    }
    let event: JsonObject;
    try {
      event = asObject(JSON.parse(payload));
    } catch {
      return '';
    }
    if (this.state.failed) {
      return '';
    }
    const response = asObject(event.response);
    if (event.type === 'response.created' || event.type === 'response.in_progress') {
      this.state.id = String(response.id ?? this.state.id);
      this.state.model = String(response.model ?? this.state.model);
      if (!this.state.started) {
        this.state.started = true;
        return chunk(this.state.id, this.state.model, this.state.created, { role: 'assistant', content: '' });
      }
      return '';
    }
    if (event.type === 'response.output_text.delta' && typeof event.delta === 'string' && event.delta.length > 0) {
      this.state.text += event.delta;
      return chunk(this.state.id, this.state.model, this.state.created, { content: event.delta });
    }
    if (
      (event.type === 'response.reasoning_summary_text.delta' || event.type === 'response.reasoning_text.delta') &&
      typeof event.delta === 'string' &&
      event.delta.length > 0
    ) {
      this.state.reasoning += event.delta;
      return chunk(this.state.id, this.state.model, this.state.created, { reasoning_content: event.delta });
    }
    if (event.type === 'response.output_item.added') {
      const item = asObject(event.item);
      if (item.type === 'function_call') {
        const itemId = String(item.id ?? `fc_${this.state.nextToolIndex}`);
        const index = this.state.nextToolIndex++;
        this.state.toolIndexByItem.set(itemId, index);
        this.state.toolNameByItem.set(itemId, String(item.name ?? ''));
        return chunk(this.state.id, this.state.model, this.state.created, {
          tool_calls: [
            {
              index,
              id: item.call_id ?? itemId,
              type: 'function',
              function: { name: item.name, arguments: '' },
            },
          ],
        });
      }
      return '';
    }
    if (event.type === 'response.function_call_arguments.delta' && typeof event.delta === 'string') {
      const itemId = String(event.item_id ?? '');
      const index = this.state.toolIndexByItem.get(itemId);
      if (index === undefined) {
        return '';
      }
      return chunk(this.state.id, this.state.model, this.state.created, {
        tool_calls: [{ index, function: { arguments: event.delta } }],
      });
    }
    if (event.type === 'response.completed' || event.type === 'response.incomplete') {
      this.state.id = String(response.id ?? this.state.id);
      this.state.model = String(response.model ?? this.state.model);
      this.state.usage = asObject(response.usage);
      const toolCalls = toolCallsFromResponse(response);
      this.state.stopReason = finishReasonOf(response, toolCalls);
      return this.finish();
    }
    if (event.type === 'response.failed') {
      const error = asObject(response.error);
      this.state.failed = true;
      return (
        `data: ${JSON.stringify({
          id: this.state.id,
          object: 'chat.completion.chunk',
          created: this.state.created,
          model: this.state.model,
          error: { code: 502, message: String(error.message ?? 'Upstream generation failed'), metadata: { error_type: 'provider_unavailable' } },
          choices: [{ index: 0, delta: { content: '' }, finish_reason: 'error' }],
        })}\n\ndata: [DONE]\n\n`
      );
    }
    if (event.type === 'error') {
      this.state.failed = true;
      return (
        `data: ${JSON.stringify({
          id: this.state.id,
          object: 'chat.completion.chunk',
          created: this.state.created,
          model: this.state.model,
          error: { code: 502, message: String(event.message ?? 'Upstream generation failed'), metadata: { error_type: 'provider_unavailable' } },
          choices: [{ index: 0, delta: { content: '' }, finish_reason: 'error' }],
        })}\n\ndata: [DONE]\n\n`
      );
    }
    return '';
  }

  private finish(): string {
    if (this.state.finished || this.state.failed) {
      return '';
    }
    this.state.finished = true;
    const reason = this.state.stopReason;
    const final = chunk(this.state.id, this.state.model, this.state.created, { content: '', role: 'assistant' }, reason);
    const usage = {
      id: this.state.id,
      object: 'chat.completion.chunk',
      created: this.state.created,
      model: this.state.model,
      choices: [{ index: 0, delta: { content: '', role: 'assistant' }, finish_reason: reason }],
      usage: usageOf({ usage: this.state.usage }),
    };
    return final + `data: ${JSON.stringify(usage)}\n\ndata: [DONE]\n\n`;
  }
}
