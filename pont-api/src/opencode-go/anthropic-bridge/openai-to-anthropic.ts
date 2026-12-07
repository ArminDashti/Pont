import { type JsonObject, asArray, asObject, isJsonObject } from './json.js';

/** Anthropic Messages requires max_tokens; OpenAI clients often omit it. */
const DEFAULT_MAX_TOKENS = 4096;

/** Claude models on OpenCode Go only accept the Anthropic Messages protocol. */
export function isAnthropicModel(model: unknown): boolean {
  return typeof model === 'string' && model.startsWith('claude-');
}

function textOf(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }
  return asArray(content)
    .map((part) => asObject(part))
    .filter((part) => (part.type === 'text' || part.type === 'input_text') && typeof part.text === 'string')
    .map((part) => part.text as string)
    .join('\n');
}

function cacheControlOf(part: JsonObject): JsonObject | undefined {
  return isJsonObject(part.cache_control) ? part.cache_control : undefined;
}

function imageBlock(url: string, cacheControl?: JsonObject): JsonObject {
  const dataUrl = /^data:([^;]+);base64,(.*)$/s.exec(url);
  const block = dataUrl
    ? { type: 'image', source: { type: 'base64', media_type: dataUrl[1], data: dataUrl[2] } }
    : { type: 'image', source: { type: 'url', url } };
  return cacheControl ? { ...block, cache_control: cacheControl } : block;
}

function contentBlocks(content: unknown): JsonObject[] {
  if (typeof content === 'string') {
    return content.length > 0 ? [{ type: 'text', text: content }] : [];
  }
  const blocks: JsonObject[] = [];
  for (const part of asArray(content)) {
    const item = asObject(part);
    if ((item.type === 'text' || item.type === 'input_text') && typeof item.text === 'string' && item.text.length > 0) {
      const cacheControl = cacheControlOf(item);
      blocks.push({ type: 'text', text: item.text, ...(cacheControl ? { cache_control: cacheControl } : {}) });
    } else if (item.type === 'image_url') {
      const image = asObject(item.image_url);
      if (typeof image.url === 'string') {
        blocks.push(imageBlock(image.url, cacheControlOf(item)));
      }
    }
  }
  return blocks;
}

function toolResultContent(content: unknown): string | JsonObject[] {
  if (typeof content === 'string') {
    return content;
  }
  const blocks = contentBlocks(content);
  return blocks.length > 0 && blocks.every((block) => block.type === 'text')
    ? blocks.map((block) => String(block.text ?? '')).join('\n')
    : blocks;
}

function parseArguments(raw: unknown): JsonObject {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return isJsonObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** Appends blocks to the last message when roles match, because Anthropic expects alternating turns. */
function appendBlocks(messages: JsonObject[], role: 'user' | 'assistant', blocks: JsonObject[]): void {
  if (blocks.length === 0) {
    return;
  }
  const last = messages.at(-1);
  if (last && last.role === role) {
    (last.content as JsonObject[]).push(...blocks);
    return;
  }
  messages.push({ role, content: [...blocks] });
}

function convertTools(tools: unknown): JsonObject[] | undefined {
  const converted = asArray(tools)
    .map((tool) => asObject(tool))
    .filter((tool) => tool.type === 'function' && isJsonObject(tool.function))
    .map((tool) => {
      const fn = asObject(tool.function);
      return {
        name: fn.name,
        ...(typeof fn.description === 'string' ? { description: fn.description } : {}),
        input_schema: isJsonObject(fn.parameters) ? fn.parameters : { type: 'object', properties: {} },
      };
    });
  return converted.length > 0 ? converted : undefined;
}

function convertToolChoice(choice: unknown, parallelToolCalls: unknown): JsonObject | undefined {
  let converted: JsonObject | undefined;
  if (choice === 'auto') {
    converted = { type: 'auto' };
  } else if (choice === 'required') {
    converted = { type: 'any' };
  } else if (isJsonObject(choice) && isJsonObject(choice.function) && typeof choice.function.name === 'string') {
    converted = { type: 'tool', name: choice.function.name };
  }
  if (converted && parallelToolCalls === false) {
    converted.disable_parallel_tool_use = true;
  }
  return converted;
}

/** Anthropic effort levels, from OpenRouter's Messages `output_config.effort`. */
const EFFORT_LEVELS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);

function effortOf(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const lower = value.toLowerCase();
  if (lower === 'minimal') {
    return 'low';
  }
  if (lower === 'none') {
    return undefined;
  }
  return EFFORT_LEVELS.has(lower) ? lower : undefined;
}

/**
 * Maps OpenAI-style reasoning controls onto Anthropic `thinking` / `output_config.effort`:
 * `reasoning.max_tokens` → extended thinking budget, `reasoning.effort` or
 * `reasoning_effort` → effort.
 */
function applyReasoning(request: JsonObject, body: JsonObject): void {
  const reasoning = isJsonObject(body.reasoning) ? body.reasoning : undefined;
  if (reasoning?.enabled === false) {
    request.thinking = { type: 'disabled' };
    return;
  }
  const budget = reasoning?.max_tokens;
  if (typeof budget === 'number' && budget > 0) {
    request.thinking = { type: 'enabled', budget_tokens: budget };
  }
  const effort = effortOf(reasoning?.effort) ?? effortOf(body.reasoning_effort);
  if (effort) {
    request.output_config = { ...asObject(request.output_config), effort };
  }
}

function applyResponseFormat(request: JsonObject, body: JsonObject): void {
  const format = body.response_format;
  if (!isJsonObject(format)) {
    return;
  }
  if (format.type === 'json_schema' && isJsonObject(format.json_schema) && isJsonObject(format.json_schema.schema)) {
    request.output_config = {
      ...asObject(request.output_config),
      format: { type: 'json_schema', schema: format.json_schema.schema },
    };
  }
}

/** Converts an OpenAI Chat Completions request body into an Anthropic Messages request body. */
export function openAiChatToAnthropicRequest(body: JsonObject): JsonObject {
  const systemParts: string[] = [];
  const systemBlocks: JsonObject[] = [];
  const messages: JsonObject[] = [];

  for (const entry of asArray(body.messages)) {
    const message = asObject(entry);
    if (message.role === 'system' || message.role === 'developer') {
      const blocks = contentBlocks(message.content);
      for (const block of blocks) {
        if (block.type === 'text') {
          systemParts.push(String(block.text));
          systemBlocks.push(block);
        }
      }
    } else if (message.role === 'tool' || message.role === 'function') {
      appendBlocks(messages, 'user', [
        { type: 'tool_result', tool_use_id: message.tool_call_id, content: toolResultContent(message.content) },
      ]);
    } else if (message.role === 'assistant') {
      const toolUses = asArray(message.tool_calls).map((call) => {
        const item = asObject(call);
        const fn = asObject(item.function);
        return { type: 'tool_use', id: item.id, name: fn.name, input: parseArguments(fn.arguments) };
      });
      appendBlocks(messages, 'assistant', [...contentBlocks(message.content), ...toolUses]);
    } else {
      appendBlocks(messages, 'user', contentBlocks(message.content));
    }
  }

  const request: JsonObject = {
    model: body.model,
    max_tokens: body.max_completion_tokens ?? body.max_tokens ?? DEFAULT_MAX_TOKENS,
    messages,
    stream: body.stream === true,
  };
  if (systemParts.length > 0) {
    // Messages sent with cache_control keep block form so prompt caching survives the bridge.
    const usesCacheControl = systemBlocks.some((block) => block.cache_control !== undefined);
    request.system = usesCacheControl ? systemBlocks : systemParts.join('\n\n');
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
  if (typeof body.service_tier === 'string') {
    request.service_tier = body.service_tier;
  }
  const stop = typeof body.stop === 'string' ? [body.stop] : asArray(body.stop).filter((s) => typeof s === 'string');
  if (stop.length > 0) {
    request.stop_sequences = stop;
  }

  const tools = convertTools(body.tools);
  if (tools && body.tool_choice !== 'none') {
    request.tools = tools;
    const toolChoice = convertToolChoice(body.tool_choice, body.parallel_tool_calls);
    if (toolChoice) {
      request.tool_choice = toolChoice;
    } else if (body.parallel_tool_calls === false) {
      // OpenAI defaults to tool_choice "auto"; carry the parallel-call restriction across.
      request.tool_choice = { type: 'auto', disable_parallel_tool_use: true };
    }
  } else if (tools && body.tool_choice === 'none') {
    request.tool_choice = { type: 'none' };
  }

  const metadata: JsonObject = {};
  if (isJsonObject(body.metadata)) {
    Object.assign(metadata, body.metadata);
  }
  if (typeof body.user === 'string' && body.user.trim() && metadata.user_id === undefined) {
    metadata.user_id = body.user.trim();
  }
  if (Object.keys(metadata).length > 0) {
    request.metadata = metadata;
  }
  applyReasoning(request, body);
  applyResponseFormat(request, body);
  return request;
}

function stopReason(finishReason: unknown): string {
  switch (finishReason) {
    case 'tool_calls':
    case 'function_call':
      return 'tool_use';
    case 'length':
      return 'max_tokens';
    case 'content_filter':
      return 'refusal';
    default:
      return 'end_turn';
  }
}

function numberOrZero(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/** Splits OpenAI prompt tokens into Anthropic's non-cached / cache-read / cache-write counters. */
function anthropicUsageOf(usage: JsonObject): JsonObject {
  const promptTokens = numberOrZero(usage.prompt_tokens);
  const details = asObject(usage.prompt_tokens_details);
  const cacheRead = numberOrZero(details.cached_tokens);
  const cacheWrite = numberOrZero(details.cache_write_tokens);
  const completionDetails = asObject(usage.completion_tokens_details);
  const result: JsonObject = {
    input_tokens: Math.max(promptTokens - cacheRead - cacheWrite, 0),
    output_tokens: numberOrZero(usage.completion_tokens),
  };
  if (cacheRead > 0) {
    result.cache_read_input_tokens = cacheRead;
  }
  if (cacheWrite > 0) {
    result.cache_creation_input_tokens = cacheWrite;
  }
  const reasoningTokens = numberOrZero(completionDetails.reasoning_tokens);
  if (reasoningTokens > 0) {
    result.output_tokens_details = { reasoning_tokens: reasoningTokens };
  }
  return result;
}

function reasoningTextOf(message: JsonObject): string {
  if (typeof message.reasoning_content === 'string' && message.reasoning_content.length > 0) {
    return message.reasoning_content;
  }
  if (typeof message.reasoning === 'string' && message.reasoning.length > 0) {
    return message.reasoning;
  }
  return '';
}

/** Converts a non-streaming OpenAI chat.completion into an Anthropic Messages response. */
export function openAiCompletionToAnthropicMessage(completion: JsonObject): JsonObject {
  const choice = asObject(asArray(completion.choices)[0]);
  const assistant = asObject(choice.message);
  const content: JsonObject[] = [];
  const reasoning = reasoningTextOf(assistant);
  if (reasoning.length > 0) {
    content.push({ type: 'thinking', thinking: reasoning, signature: '' });
  }
  const text = typeof assistant.content === 'string' ? assistant.content : textOf(assistant.content);
  if (text.length > 0) {
    content.push({ type: 'text', text });
  }
  for (const call of asArray(assistant.tool_calls)) {
    const item = asObject(call);
    const fn = asObject(item.function);
    content.push({
      type: 'tool_use',
      id: item.id,
      name: fn.name,
      input: parseArguments(fn.arguments),
    });
  }
  return {
    id: completion.id ?? `msg_${Date.now()}`,
    type: 'message',
    role: 'assistant',
    model: completion.model,
    content,
    stop_reason: stopReason(choice.finish_reason),
    stop_sequence: null,
    usage: anthropicUsageOf(asObject(completion.usage)),
  };
}

function anthropicSse(type: string, data: JsonObject): string {
  return `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
}

interface StreamState {
  buffer: string;
  id: string;
  model: string;
  nextBlockIndex: number;
  openBlock?: { index: number; kind: 'text' | 'thinking' };
  toolBlockIndexByCall: Map<number, number>;
  inputTokens: number;
  outputTokens: number;
  cacheRead: number;
  cacheWrite: number;
  reasoningTokens: number;
  stopReason: string;
  stopSequence: string | null;
  started: boolean;
  finished: boolean;
  failed: boolean;
}

/** Stateful converter from OpenAI chat.completion.chunk SSE to Anthropic Messages SSE. */
export class OpenAiToAnthropicStream {
  private readonly state: StreamState = {
    buffer: '',
    id: '',
    model: '',
    nextBlockIndex: 0,
    toolBlockIndexByCall: new Map(),
    inputTokens: 0,
    outputTokens: 0,
    cacheRead: 0,
    cacheWrite: 0,
    reasoningTokens: 0,
    stopReason: 'end_turn',
    stopSequence: null,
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
      output += this.convertChunk(raw);
      boundary = this.state.buffer.indexOf('\n\n');
    }
    return output;
  }

  flush(): string {
    const pending = this.state.buffer.trim().length > 0 ? this.convertChunk(this.state.buffer) : '';
    this.state.buffer = '';
    return pending + this.finish();
  }

  private convertChunk(raw: string): string {
    const dataLine = raw.split('\n').find((line) => line.startsWith('data:'));
    if (!dataLine) {
      return '';
    }
    const payload = dataLine.slice('data:'.length).trim();
    if (!payload) {
      return '';
    }
    if (payload === '[DONE]') {
      return this.finish();
    }
    let chunk: JsonObject;
    try {
      chunk = asObject(JSON.parse(payload));
    } catch {
      return '';
    }
    if (this.state.failed) {
      return '';
    }
    if (isJsonObject(chunk.error)) {
      return this.emitError(asObject(chunk.error));
    }

    this.captureUsage(asObject(chunk.usage));
    this.state.id = String(chunk.id ?? this.state.id);
    this.state.model = String(chunk.model ?? this.state.model);
    let output = this.startMessage();

    const choice = asObject(asArray(chunk.choices)[0]);
    const delta = asObject(choice.delta);
    const reasoningDelta =
      typeof delta.reasoning_content === 'string'
        ? delta.reasoning_content
        : typeof delta.reasoning === 'string'
          ? delta.reasoning
          : '';
    if (reasoningDelta.length > 0) {
      output += this.openBlock('thinking');
      output += anthropicSse('content_block_delta', {
        type: 'content_block_delta',
        index: this.state.openBlock?.index ?? 0,
        delta: { type: 'thinking_delta', thinking: reasoningDelta },
      });
    }
    if (typeof delta.content === 'string' && delta.content.length > 0) {
      output += this.openBlock('text');
      output += anthropicSse('content_block_delta', {
        type: 'content_block_delta',
        index: this.state.openBlock?.index ?? 0,
        delta: { type: 'text_delta', text: delta.content },
      });
    }

    for (const call of asArray(delta.tool_calls)) {
      const item = asObject(call);
      const callIndex = Number(item.index ?? 0);
      const fn = asObject(item.function);
      output += this.closeBlock();
      let blockIndex = this.state.toolBlockIndexByCall.get(callIndex);
      if (blockIndex === undefined) {
        blockIndex = this.state.nextBlockIndex++;
        this.state.toolBlockIndexByCall.set(callIndex, blockIndex);
        output += anthropicSse('content_block_start', {
          type: 'content_block_start',
          index: blockIndex,
          content_block: { type: 'tool_use', id: item.id ?? `toolu_${callIndex}`, name: fn.name ?? '', input: {} },
        });
      }
      if (typeof fn.arguments === 'string' && fn.arguments.length > 0) {
        output += anthropicSse('content_block_delta', {
          type: 'content_block_delta',
          index: blockIndex,
          delta: { type: 'input_json_delta', partial_json: fn.arguments },
        });
      }
    }

    if (choice.finish_reason !== undefined && choice.finish_reason !== null) {
      this.state.stopReason = stopReason(choice.finish_reason);
    }
    return output;
  }

  private captureUsage(usage: JsonObject): void {
    if (Object.keys(usage).length === 0) {
      return;
    }
    const prompt = numberOrZero(usage.prompt_tokens);
    if (prompt > 0) {
      const details = asObject(usage.prompt_tokens_details);
      this.state.cacheRead = numberOrZero(details.cached_tokens);
      this.state.cacheWrite = numberOrZero(details.cache_write_tokens);
      this.state.inputTokens = Math.max(prompt - this.state.cacheRead - this.state.cacheWrite, 0);
    }
    this.state.outputTokens = numberOrZero(usage.completion_tokens) || this.state.outputTokens;
    this.state.reasoningTokens =
      numberOrZero(asObject(usage.completion_tokens_details).reasoning_tokens) || this.state.reasoningTokens;
  }

  private startMessage(): string {
    if (this.state.started) {
      return '';
    }
    this.state.started = true;
    return anthropicSse('message_start', {
      type: 'message_start',
      message: {
        id: this.state.id || `msg_${Date.now()}`,
        type: 'message',
        role: 'assistant',
        model: this.state.model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: this.state.inputTokens, output_tokens: 0 },
      },
    });
  }

  private openBlock(kind: 'text' | 'thinking'): string {
    if (this.state.openBlock?.kind === kind) {
      return '';
    }
    let output = this.closeBlock();
    const index = this.state.nextBlockIndex++;
    this.state.openBlock = { index, kind };
    output += anthropicSse('content_block_start', {
      type: 'content_block_start',
      index,
      content_block: kind === 'text' ? { type: 'text', text: '' } : { type: 'thinking', thinking: '' },
    });
    return output;
  }

  private closeBlock(): string {
    const block = this.state.openBlock;
    if (!block) {
      return '';
    }
    this.state.openBlock = undefined;
    return anthropicSse('content_block_stop', { type: 'content_block_stop', index: block.index });
  }

  private emitError(error: JsonObject): string {
    this.state.failed = true;
    const message = typeof error.message === 'string' ? error.message : 'Upstream generation failed';
    return anthropicSse('error', {
      type: 'error',
      error: { type: 'api_error', message, error_type: 'provider_unavailable' },
    });
  }

  private finish(): string {
    if (this.state.finished || this.state.failed) {
      return '';
    }
    this.state.finished = true;
    let output = this.closeBlock();
    for (const blockIndex of this.state.toolBlockIndexByCall.values()) {
      output += anthropicSse('content_block_stop', { type: 'content_block_stop', index: blockIndex });
    }
    const usage: JsonObject = {
      input_tokens: this.state.inputTokens,
      output_tokens: this.state.outputTokens,
    };
    if (this.state.cacheRead > 0) {
      usage.cache_read_input_tokens = this.state.cacheRead;
    }
    if (this.state.cacheWrite > 0) {
      usage.cache_creation_input_tokens = this.state.cacheWrite;
    }
    if (this.state.reasoningTokens > 0) {
      usage.output_tokens_details = { reasoning_tokens: this.state.reasoningTokens };
    }
    output += anthropicSse('message_delta', {
      type: 'message_delta',
      delta: { stop_reason: this.state.stopReason, stop_sequence: this.state.stopSequence },
      usage,
    });
    output += anthropicSse('message_stop', { type: 'message_stop' });
    return output;
  }
}
