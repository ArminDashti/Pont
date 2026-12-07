import { type JsonObject, asArray, asObject, isJsonObject } from './json.js';

function finishReason(stopReason: unknown): string {
  switch (stopReason) {
    case 'tool_use':
      return 'tool_calls';
    case 'max_tokens':
      return 'length';
    case 'refusal':
      return 'content_filter';
    case 'stop_sequence':
      return 'stop';
    default:
      return 'stop';
  }
}

function textOf(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }
  return asArray(content)
    .map((part) => asObject(part))
    .filter((part) => part.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text as string)
    .join('\n');
}

function convertAnthropicTools(tools: unknown): JsonObject[] | undefined {
  const converted = asArray(tools).map((tool) => {
    const item = asObject(tool);
    return {
      type: 'function',
      function: {
        name: item.name,
        ...(typeof item.description === 'string' ? { description: item.description } : {}),
        parameters: isJsonObject(item.input_schema) ? item.input_schema : { type: 'object', properties: {} },
      },
    };
  });
  return converted.length > 0 ? converted : undefined;
}

function convertAnthropicToolChoice(choice: unknown): JsonObject | undefined {
  if (!isJsonObject(choice)) {
    return undefined;
  }
  if (choice.type === 'auto') {
    return { type: 'function', function: { name: '*' } };
  }
  if (choice.type === 'any') {
    return { type: 'any' };
  }
  if (choice.type === 'tool' && typeof choice.name === 'string') {
    return { type: 'function', function: { name: choice.name } };
  }
  return undefined;
}

/** OpenAI-compatible reasoning controls from Anthropic `thinking` / `output_config`. */
function applyReasoning(request: JsonObject, body: JsonObject): void {
  const outputConfig = isJsonObject(body.output_config) ? body.output_config : undefined;
  const thinking = isJsonObject(body.thinking) ? body.thinking : undefined;
  const effort = outputConfig?.effort;
  if (typeof effort === 'string' && effort.trim()) {
    request.reasoning_effort = effort.trim();
  }
  if (thinking) {
    if (thinking.type === 'disabled') {
      request.reasoning = { ...asObject(request.reasoning), enabled: false };
    } else if (typeof thinking.budget_tokens === 'number' && thinking.budget_tokens > 0) {
      request.reasoning = {
        ...asObject(request.reasoning),
        enabled: true,
        max_tokens: thinking.budget_tokens,
      };
    } else if (thinking.type === 'enabled' || thinking.type === 'adaptive') {
      request.reasoning = { ...asObject(request.reasoning), enabled: true, ...(typeof effort === 'string' ? { effort } : {}) };
    }
  }
}

/** Anthropic `output_config.format` → OpenAI `response_format`. */
function applyResponseFormat(request: JsonObject, body: JsonObject): void {
  const outputConfig = isJsonObject(body.output_config) ? body.output_config : undefined;
  const format = isJsonObject(outputConfig?.format) ? outputConfig.format : undefined;
  if (format?.type === 'json_schema' && isJsonObject(format.schema)) {
    request.response_format = {
      type: 'json_schema',
      json_schema: { name: 'output', schema: format.schema },
    };
  }
}

/** Converts an Anthropic Messages request into an OpenAI chat/completions request. */
export function anthropicRequestToOpenAiChat(body: JsonObject): JsonObject {
  const messages: JsonObject[] = [];
  const systemBlocks = Array.isArray(body.system) ? body.system : undefined;
  const systemText = systemBlocks
    ? systemBlocks.map((block) => String(asObject(block).text ?? '')).join('\n\n')
    : textOf(body.system);
  if (systemText.length > 0) {
    messages.push({ role: 'system', content: systemText });
  }

  for (const entry of asArray(body.messages)) {
    const message = asObject(entry);
    const blocks = asArray(message.content).map((block) => asObject(block));
    const openAiParts: JsonObject[] = [];
    const toolCalls: JsonObject[] = [];
    const toolResults: JsonObject[] = [];
    const deferredParts: JsonObject[] = [];

    for (const block of blocks) {
      if (block.type === 'text' && typeof block.text === 'string') {
        const part: JsonObject = { type: 'text', text: block.text };
        if (isJsonObject(block.cache_control)) {
          part.cache_control = block.cache_control;
        }
        openAiParts.push(part);
      } else if (block.type === 'image') {
        const source = asObject(block.source);
        if (source.type === 'url' && typeof source.url === 'string') {
          openAiParts.push({ type: 'image_url', image_url: { url: source.url } });
        } else if (source.type === 'base64' && typeof source.data === 'string') {
          const media = typeof source.media_type === 'string' ? source.media_type : 'image/jpeg';
          openAiParts.push({ type: 'image_url', image_url: { url: `data:${media};base64,${source.data}` } });
        }
      } else if (block.type === 'tool_use') {
        toolCalls.push({
          id: block.id,
          type: 'function',
          function: { name: block.name, arguments: JSON.stringify(block.input ?? {}) },
        });
      } else if (block.type === 'tool_result') {
        const resultBlocks = asArray(block.content).map((part) => asObject(part));
        const text = textOf(block.content);
        toolResults.push({
          role: 'tool',
          tool_call_id: block.tool_use_id,
          content: text,
        });
        // Images and other non-text tool results have no OpenAI tool-message equivalent;
        // forward them as a follow-up user message so no content is lost.
        for (const part of resultBlocks) {
          if (part.type === 'image') {
            const source = asObject(part.source);
            if (source.type === 'url' && typeof source.url === 'string') {
              deferredParts.push({ type: 'image_url', image_url: { url: source.url } });
            } else if (source.type === 'base64' && typeof source.data === 'string') {
              const media = typeof source.media_type === 'string' ? source.media_type : 'image/jpeg';
              deferredParts.push({ type: 'image_url', image_url: { url: `data:${media};base64,${source.data}` } });
            }
          }
        }
      }
    }

    if (typeof message.content === 'string' && message.content.length > 0) {
      openAiParts.push({ type: 'text', text: message.content });
    }

    if (message.role === 'assistant') {
      const content =
        openAiParts.length === 0
          ? null
          : openAiParts.length === 1 && openAiParts[0].type === 'text'
            ? openAiParts[0].text
            : openAiParts;
      const row: JsonObject = { role: 'assistant', content };
      if (toolCalls.length > 0) {
        row.tool_calls = toolCalls;
      }
      messages.push(row);
      continue;
    }

    for (const toolMessage of toolResults) {
      messages.push(toolMessage);
    }
    if (deferredParts.length > 0) {
      messages.push({ role: 'user', content: deferredParts });
    }
    if (openAiParts.length > 0) {
      const content =
        openAiParts.length === 1 && openAiParts[0].type === 'text' ? openAiParts[0].text : openAiParts;
      messages.push({ role: 'user', content });
    }
  }

  const request: JsonObject = {
    model: body.model,
    messages,
    stream: body.stream === true,
    max_tokens: body.max_tokens,
  };
  if (typeof body.temperature === 'number') {
    request.temperature = body.temperature;
  }
  if (typeof body.top_p === 'number') {
    request.top_p = body.top_p;
  }
  if (typeof body.top_k === 'number') {
    request.top_k = body.top_k;
  }
  if (typeof body.service_tier === 'string') {
    request.service_tier = body.service_tier;
  }
  const stop = asArray(body.stop_sequences).filter((s) => typeof s === 'string');
  if (stop.length === 1) {
    request.stop = stop[0];
  } else if (stop.length > 1) {
    request.stop = stop;
  }
  const tools = convertAnthropicTools(body.tools);
  if (tools) {
    request.tools = tools;
    const toolChoice = convertAnthropicToolChoice(body.tool_choice);
    if (isJsonObject(body.tool_choice) && body.tool_choice.disable_parallel_tool_use === true) {
      request.parallel_tool_calls = false;
    }
    if (toolChoice) {
      if (toolChoice.type === 'function' && isJsonObject(toolChoice.function) && toolChoice.function.name === '*') {
        // OpenAI has no "auto" object; omit tool_choice to keep the default.
      } else if (toolChoice.type === 'any') {
        request.tool_choice = 'required';
      } else {
        request.tool_choice = toolChoice;
      }
    }
  }

  const metadata = isJsonObject(body.metadata) ? body.metadata : undefined;
  if (typeof metadata?.user_id === 'string' && metadata.user_id.trim()) {
    request.user = metadata.user_id.trim();
  } else if (typeof body.user === 'string' && body.user.trim()) {
    request.user = body.user.trim();
  }
  applyReasoning(request, body);
  applyResponseFormat(request, body);
  return request;
}

function chatUsageOf(usage: JsonObject): JsonObject {
  const input = typeof usage.input_tokens === 'number' ? usage.input_tokens : 0;
  const cacheRead =
    (typeof usage.cache_read_input_tokens === 'number' ? usage.cache_read_input_tokens : 0) +
    (typeof usage.cache_creation_input_tokens === 'number' ? usage.cache_creation_input_tokens : 0);
  const output = typeof usage.output_tokens === 'number' ? usage.output_tokens : 0;
  const prompt = input + cacheRead;
  const result: JsonObject = {
    prompt_tokens: prompt,
    completion_tokens: output,
    total_tokens: prompt + output,
  };
  if (cacheRead > 0) {
    result.prompt_tokens_details = { cached_tokens: cacheRead };
  }
  const reasoningTokens = isJsonObject(usage.output_tokens_details)
    ? usage.output_tokens_details.reasoning_tokens
    : undefined;
  if (typeof reasoningTokens === 'number' && reasoningTokens > 0) {
    result.completion_tokens_details = { reasoning_tokens: reasoningTokens };
  }
  return result;
}

/** Converts a non-streaming Anthropic Messages response into an OpenAI chat.completion object. */
export function anthropicMessageToOpenAiCompletion(message: JsonObject): JsonObject {
  const blocks = asArray(message.content).map((block) => asObject(block));
  const text = blocks
    .filter((block) => block.type === 'text')
    .map((block) => String(block.text ?? ''))
    .join('');
  const reasoning = blocks
    .filter((block) => block.type === 'thinking' && typeof block.thinking === 'string')
    .map((block) => block.thinking as string)
    .join('');
  const toolCalls = blocks
    .filter((block) => block.type === 'tool_use')
    .map((block) => ({
      id: block.id,
      type: 'function',
      function: { name: block.name, arguments: JSON.stringify(block.input ?? {}) },
    }));
  const assistant: JsonObject = { role: 'assistant', content: text.length > 0 ? text : null };
  if (reasoning.length > 0) {
    assistant.reasoning_content = reasoning;
  }
  if (toolCalls.length > 0) {
    assistant.tool_calls = toolCalls;
  }
  return {
    id: message.id,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: message.model,
    choices: [
      {
        index: 0,
        message: assistant,
        finish_reason: finishReason(message.stop_reason),
        native_finish_reason: message.stop_reason ?? null,
      },
    ],
    usage: chatUsageOf(asObject(message.usage)),
  };
}

interface ChatStreamState {
  buffer: string;
  id: string;
  model: string;
  created: number;
  inputTokens: number;
  cacheRead: number;
  cacheWrite: number;
  outputTokens: number;
  reasoningTokens: number;
  stopReason: unknown;
  nextToolIndex: number;
  toolIndexByBlock: Map<number, number>;
  blockKind: Map<number, 'text' | 'thinking' | 'tool'>;
  started: boolean;
  finished: boolean;
  failed: boolean;
}

/**
 * Stateful converter from Anthropic Messages SSE to OpenAI chat.completion.chunk SSE.
 * Emits OpenRouter's terminal shape: a finish chunk, a usage chunk that repeats the
 * finish reason, and `[DONE]`.
 */
export class AnthropicToOpenAiStream {
  private readonly state: ChatStreamState = {
    buffer: '',
    id: '',
    model: '',
    created: Math.floor(Date.now() / 1000),
    inputTokens: 0,
    cacheRead: 0,
    cacheWrite: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    stopReason: 'end_turn',
    nextToolIndex: 0,
    toolIndexByBlock: new Map(),
    blockKind: new Map(),
    started: false,
    finished: false,
    failed: false,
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
    let event: JsonObject;
    try {
      event = asObject(JSON.parse(dataLine.slice('data:'.length).trim()));
    } catch {
      return '';
    }
    if (this.state.failed) {
      return '';
    }
    switch (event.type) {
      case 'message_start': {
        const message = asObject(event.message);
        this.state.id = String(message.id ?? '');
        this.state.model = String(message.model ?? '');
        const usage = asObject(message.usage);
        this.state.inputTokens = Number(usage.input_tokens ?? 0);
        this.state.cacheRead = Number(usage.cache_read_input_tokens ?? 0);
        this.state.cacheWrite = Number(usage.cache_creation_input_tokens ?? 0);
        this.state.started = true;
        return this.chunk({ role: 'assistant', content: '' });
      }
      case 'content_block_start': {
        const block = asObject(event.content_block);
        const blockIndex = Number(event.index ?? 0);
        if (block.type === 'tool_use') {
          const index = this.state.nextToolIndex++;
          this.state.toolIndexByBlock.set(blockIndex, index);
          this.state.blockKind.set(blockIndex, 'tool');
          return this.chunk({
            tool_calls: [
              {
                index,
                id: block.id,
                type: 'function',
                function: { name: block.name, arguments: '' },
              },
            ],
          });
        }
        this.state.blockKind.set(blockIndex, block.type === 'thinking' ? 'thinking' : 'text');
        return '';
      }
      case 'content_block_delta': {
        const delta = asObject(event.delta);
        if (delta.type === 'text_delta' && typeof delta.text === 'string') {
          return this.chunk({ content: delta.text });
        }
        if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string') {
          return this.chunk({ reasoning_content: delta.thinking });
        }
        if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
          const index = this.state.toolIndexByBlock.get(Number(event.index));
          if (index === undefined) {
            return '';
          }
          return this.chunk({ tool_calls: [{ index, function: { arguments: delta.partial_json } }] });
        }
        return '';
      }
      case 'message_delta': {
        const delta = asObject(event.delta);
        if (delta.stop_reason !== undefined) {
          this.state.stopReason = delta.stop_reason;
        }
        const usage = asObject(event.usage);
        this.state.outputTokens = Number(usage.output_tokens ?? this.state.outputTokens);
        if (Number(usage.input_tokens) > 0) {
          this.state.inputTokens = Number(usage.input_tokens);
        }
        const details = asObject(usage.output_tokens_details);
        if (Number(details.reasoning_tokens) > 0) {
          this.state.reasoningTokens = Number(details.reasoning_tokens);
        }
        return '';
      }
      case 'message_stop':
        return this.finish();
      case 'error': {
        this.state.failed = true;
        const error = asObject(event.error);
        const message = typeof error.message === 'string' ? error.message : 'Upstream generation failed';
        return (
          `data: ${JSON.stringify({
            id: this.state.id,
            object: 'chat.completion.chunk',
            created: this.state.created,
            model: this.state.model,
            error: { code: 502, message, metadata: { error_type: 'provider_unavailable' } },
            choices: [{ index: 0, delta: { content: '' }, finish_reason: 'error' }],
          })}\n\ndata: [DONE]\n\n`
        );
      }
      default:
        return '';
    }
  }

  private usage(): JsonObject {
    const prompt = this.state.inputTokens + this.state.cacheRead + this.state.cacheWrite;
    const usage: JsonObject = {
      prompt_tokens: prompt,
      completion_tokens: this.state.outputTokens,
      total_tokens: prompt + this.state.outputTokens,
    };
    if (this.state.cacheRead > 0 || this.state.cacheWrite > 0) {
      usage.prompt_tokens_details = {
        cached_tokens: this.state.cacheRead,
        ...(this.state.cacheWrite > 0 ? { cache_write_tokens: this.state.cacheWrite } : {}),
      };
    }
    if (this.state.reasoningTokens > 0) {
      usage.completion_tokens_details = { reasoning_tokens: this.state.reasoningTokens };
    }
    return usage;
  }

  private finish(): string {
    if (this.state.finished || this.state.failed) {
      return '';
    }
    this.state.finished = true;
    const reason = finishReason(this.state.stopReason);
    const final = this.envelope({ content: '', role: 'assistant' }, reason);
    const usage = {
      id: this.state.id,
      object: 'chat.completion.chunk',
      created: this.state.created,
      model: this.state.model,
      choices: [{ index: 0, delta: { content: '', role: 'assistant' }, finish_reason: reason, native_finish_reason: this.state.stopReason ?? null }],
      usage: this.usage(),
    };
    return `data: ${JSON.stringify(final)}\n\ndata: ${JSON.stringify(usage)}\n\ndata: [DONE]\n\n`;
  }

  private chunk(delta: JsonObject): string {
    return `data: ${JSON.stringify(this.envelope(delta, null))}\n\n`;
  }

  private envelope(delta: JsonObject, reason: string | null): JsonObject {
    return {
      id: this.state.id,
      object: 'chat.completion.chunk',
      created: this.state.created,
      model: this.state.model,
      choices: [{ index: 0, delta, finish_reason: reason, native_finish_reason: reason ? this.state.stopReason ?? null : undefined }],
    };
  }
}
