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

function inputContentParts(content: unknown): JsonObject[] {
  if (typeof content === 'string') {
    return content.length > 0 ? [{ type: 'input_text', text: content }] : [];
  }
  const parts: JsonObject[] = [];
  for (const part of asArray(content)) {
    const item = asObject(part);
    if (item.type === 'text' && typeof item.text === 'string') {
      parts.push({ type: 'input_text', text: item.text });
    } else if (item.type === 'image_url') {
      const image = asObject(item.image_url);
      if (typeof image.url === 'string') {
        parts.push({
          type: 'input_image',
          image_url: image.url,
          ...(typeof image.detail === 'string' ? { detail: image.detail } : {}),
        });
      }
    }
  }
  return parts;
}

function outputContentParts(content: unknown): JsonObject[] {
  return inputContentParts(content).map((part) =>
    part.type === 'input_text' ? { type: 'output_text', text: part.text, annotations: [] } : part,
  );
}

function convertTools(tools: unknown): JsonObject[] | undefined {
  const converted = asArray(tools)
    .map((tool) => asObject(tool))
    .filter((tool) => tool.type === 'function' && isJsonObject(tool.function))
    .map((tool) => {
      const fn = asObject(tool.function);
      return {
        type: 'function',
        name: fn.name,
        ...(typeof fn.description === 'string' ? { description: fn.description } : {}),
        parameters: isJsonObject(fn.parameters) ? fn.parameters : { type: 'object', properties: {} },
        ...(typeof fn.strict === 'boolean' ? { strict: fn.strict } : {}),
      };
    });
  return converted.length > 0 ? converted : undefined;
}

function convertToolChoice(choice: unknown): unknown {
  if (choice === 'auto' || choice === 'none' || choice === 'required') {
    return choice;
  }
  if (isJsonObject(choice) && isJsonObject(choice.function) && typeof choice.function.name === 'string') {
    return { type: 'function', name: choice.function.name };
  }
  return undefined;
}

function applyReasoning(request: JsonObject, body: JsonObject): void {
  if (isJsonObject(body.reasoning)) {
    request.reasoning = body.reasoning;
    return;
  }
  if (typeof body.reasoning_effort === 'string' && body.reasoning_effort.trim()) {
    request.reasoning = { effort: body.reasoning_effort.trim() };
  }
}

function applyTextFormat(request: JsonObject, body: JsonObject): void {
  const format = body.response_format;
  if (!isJsonObject(format)) {
    return;
  }
  if (format.type === 'json_schema' && isJsonObject(format.json_schema) && isJsonObject(format.json_schema.schema)) {
    request.text = {
      format: {
        type: 'json_schema',
        name: typeof format.json_schema.name === 'string' ? format.json_schema.name : 'output',
        schema: format.json_schema.schema,
        ...(typeof format.json_schema.strict === 'boolean' ? { strict: format.json_schema.strict } : {}),
      },
    };
  } else if (format.type === 'json_object') {
    // Responses has no plain JSON mode; the closest schema-free format is a JSON object schema.
    request.text = { format: { type: 'json_schema', name: 'output', schema: { type: 'object' } } };
  }
}

/** Maps an OpenAI chat/completions body to the Responses API request shape. */
export function openAiChatToResponsesRequest(body: JsonObject): JsonObject {
  const instructions: string[] = [];
  const input: JsonObject[] = [];

  for (const entry of asArray(body.messages)) {
    const message = asObject(entry);
    if (message.role === 'system' || message.role === 'developer') {
      const text = textOf(message.content);
      if (text.length > 0) {
        instructions.push(text);
      }
      continue;
    }
    if (message.role === 'tool' || message.role === 'function') {
      input.push({
        type: 'function_call_output',
        call_id: message.tool_call_id,
        output: textOf(message.content),
      });
      continue;
    }
    if (message.role === 'assistant') {
      const content = outputContentParts(message.content);
      if (content.length > 0) {
        input.push({ type: 'message', role: 'assistant', content });
      }
      for (const call of asArray(message.tool_calls)) {
        const item = asObject(call);
        const fn = asObject(item.function);
        input.push({
          type: 'function_call',
          call_id: item.id,
          name: fn.name,
          arguments: typeof fn.arguments === 'string' ? fn.arguments : JSON.stringify(fn.arguments ?? {}),
        });
      }
      continue;
    }
    const content = inputContentParts(message.content);
    if (content.length > 0) {
      input.push({ type: 'message', role: 'user', content });
    }
  }

  const request: JsonObject = { model: body.model, input };
  if (instructions.length > 0) {
    request.instructions = instructions.join('\n\n');
  }
  if (body.stream === true) {
    request.stream = true;
  }
  const maxTokens = body.max_completion_tokens ?? body.max_tokens;
  if (typeof maxTokens === 'number') {
    request.max_output_tokens = maxTokens;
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
  if (typeof body.user === 'string' && body.user.trim()) {
    request.safety_identifier = body.user.trim();
  }
  for (const key of ['prompt_cache_key', 'session_id', 'store', 'background', 'include', 'truncation', 'previous_response_id', 'max_tool_calls']) {
    if (body[key] !== undefined) {
      request[key] = body[key];
    }
  }
  const tools = convertTools(body.tools);
  if (tools) {
    request.tools = tools;
    if (body.tool_choice !== undefined) {
      const choice = convertToolChoice(body.tool_choice);
      if (choice !== undefined) {
        request.tool_choice = choice;
      }
    }
  }
  applyReasoning(request, body);
  applyTextFormat(request, body);
  return request;
}

function numberOrZero(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function responsesUsageOf(usage: JsonObject): JsonObject {
  const input = numberOrZero(usage.prompt_tokens);
  const output = numberOrZero(usage.completion_tokens);
  const details = asObject(usage.prompt_tokens_details);
  const completionDetails = asObject(usage.completion_tokens_details);
  return {
    input_tokens: input,
    input_tokens_details: { cached_tokens: numberOrZero(details.cached_tokens) },
    output_tokens: output,
    output_tokens_details: { reasoning_tokens: numberOrZero(completionDetails.reasoning_tokens) },
    total_tokens: numberOrZero(usage.total_tokens) || input + output,
  };
}

function responseStatus(finishReason: unknown): { status: string; incompleteDetails: JsonObject | null } {
  if (finishReason === 'length') {
    return { status: 'incomplete', incompleteDetails: { reason: 'max_output_tokens' } };
  }
  if (finishReason === 'content_filter') {
    return { status: 'incomplete', incompleteDetails: { reason: 'content_filter' } };
  }
  return { status: 'completed', incompleteDetails: null };
}

/** Builds the shared skeleton of a Responses API response object. */
export function responsesResponseObject(fields: {
  id: string;
  model: string;
  createdAt: number;
  status: string;
  output: JsonObject[];
  usage?: JsonObject;
  incompleteDetails?: JsonObject | null;
  error?: JsonObject | null;
  outputText?: string;
}): JsonObject {
  return {
    id: fields.id,
    object: 'response',
    created_at: fields.createdAt,
    completed_at: fields.status === 'in_progress' ? null : Math.floor(Date.now() / 1000),
    status: fields.status,
    model: fields.model,
    output: fields.output,
    output_text: fields.outputText ?? '',
    error: fields.error ?? null,
    incomplete_details: fields.incompleteDetails ?? null,
    instructions: null,
    metadata: {},
    parallel_tool_calls: true,
    previous_response_id: null,
    prompt_cache_key: null,
    reasoning: null,
    safety_identifier: null,
    service_tier: null,
    store: false,
    temperature: null,
    text: { format: { type: 'text' } },
    tool_choice: 'auto',
    tools: [],
    top_logprobs: 0,
    top_p: null,
    truncation: 'disabled',
    user: null,
    ...(fields.usage !== undefined ? { usage: fields.usage } : {}),
  };
}

/** Converts a non-streaming chat.completion into a Responses API response object. */
export function openAiCompletionToResponsesResponse(completion: JsonObject): JsonObject {
  const choice = asObject(asArray(completion.choices)[0]);
  const message = asObject(choice.message);
  const id = String(completion.id ?? `resp_${Date.now()}`);
  const model = String(completion.model ?? '');
  const createdAt = Number(completion.created) || Math.floor(Date.now() / 1000);
  const output: JsonObject[] = [];

  const reasoning = typeof message.reasoning_content === 'string'
    ? message.reasoning_content
    : typeof message.reasoning === 'string'
      ? message.reasoning
      : '';
  if (reasoning.length > 0) {
    output.push({
      type: 'reasoning',
      id: `rs_${id}`,
      status: 'completed',
      summary: [{ type: 'summary_text', text: reasoning }],
    });
  }

  const text = typeof message.content === 'string' ? message.content : textOf(message.content);
  if (text.length > 0 || asArray(message.tool_calls).length === 0) {
    output.push({
      type: 'message',
      id: `msg_${id}`,
      status: 'completed',
      role: 'assistant',
      content: text.length > 0 ? [{ type: 'output_text', text, annotations: [] }] : [],
    });
  }
  for (const call of asArray(message.tool_calls)) {
    const item = asObject(call);
    const fn = asObject(item.function);
    output.push({
      type: 'function_call',
      id: `fc_${item.id ?? output.length}`,
      status: 'completed',
      call_id: item.id,
      name: fn.name,
      arguments: typeof fn.arguments === 'string' ? fn.arguments : JSON.stringify(fn.arguments ?? {}),
    });
  }

  const finish = responseStatus(choice.finish_reason);
  return responsesResponseObject({
    id,
    model,
    createdAt,
    status: finish.status,
    output,
    outputText: text,
    usage: responsesUsageOf(asObject(completion.usage)),
    incompleteDetails: finish.incompleteDetails,
  });
}

function sse(event: string, data: JsonObject): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

interface ResponsesStreamState {
  buffer: string;
  id: string;
  model: string;
  created: number;
  sequence: number;
  started: boolean;
  finished: boolean;
  failed: boolean;
  nextOutputIndex: number;
  textItem?: { id: string; outputIndex: number; text: string };
  reasoningItem?: { id: string; outputIndex: number; text: string };
  toolItems: Map<number, { id: string; outputIndex: number; callId: string; name: string; arguments: string }>;
  usage: JsonObject;
  stopReason: string;
}

/** Stateful converter from OpenAI chat.completion.chunk SSE to Responses API SSE events. */
export class OpenAiToResponsesStream {
  private readonly state: ResponsesStreamState = {
    buffer: '',
    id: '',
    model: '',
    created: Math.floor(Date.now() / 1000),
    sequence: 0,
    started: false,
    finished: false,
    failed: false,
    nextOutputIndex: 0,
    toolItems: new Map(),
    usage: {},
    stopReason: 'stop',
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

  private next(): number {
    this.state.sequence += 1;
    return this.state.sequence;
  }

  private convertChunk(raw: string): string {
    const dataLine = raw.split('\n').find((line) => line.startsWith('data:'));
    if (!dataLine) {
      return '';
    }
    const payload = dataLine.slice('data:'.length).trim();
    if (!payload || payload === '[DONE]') {
      return payload === '[DONE]' ? this.finish() : '';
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
      const error = asObject(chunk.error);
      return this.fail(
        typeof error.message === 'string' ? error.message : 'Upstream generation failed',
        typeof error.code === 'number' ? error.code : 502,
      );
    }
    this.state.id = String(chunk.id ?? this.state.id);
    this.state.model = String(chunk.model ?? this.state.model);
    if (isJsonObject(chunk.usage) && Object.keys(chunk.usage).length > 0) {
      this.state.usage = chunk.usage;
    }
    let output = this.start();
    const choice = asObject(asArray(chunk.choices)[0]);
    const delta = asObject(choice.delta);

    const reasoning =
      typeof delta.reasoning_content === 'string'
        ? delta.reasoning_content
        : typeof delta.reasoning === 'string'
          ? delta.reasoning
          : '';
    if (reasoning.length > 0) {
      output += this.reasoningDelta(reasoning);
    }
    if (typeof delta.content === 'string' && delta.content.length > 0) {
      output += this.textDelta(delta.content);
    }
    for (const call of asArray(delta.tool_calls)) {
      output += this.toolDelta(asObject(call));
    }
    if (typeof choice.finish_reason === 'string') {
      this.state.stopReason = choice.finish_reason;
    }
    return output;
  }

  private start(): string {
    if (this.state.started) {
      return '';
    }
    this.state.started = true;
    const response = responsesResponseObject({
      id: this.state.id || `resp_${Date.now()}`,
      model: this.state.model,
      createdAt: this.state.created,
      status: 'in_progress',
      output: [],
    });
    this.state.id = String(response.id);
    return (
      sse('response.created', { type: 'response.created', sequence_number: this.next(), response }) +
      sse('response.in_progress', { type: 'response.in_progress', sequence_number: this.next(), response })
    );
  }

  private textDelta(delta: string): string {
    if (!this.state.textItem) {
      const outputIndex = this.state.nextOutputIndex++;
      const item = {
        id: `msg_${this.state.id}_${outputIndex}`,
        type: 'message',
        status: 'in_progress',
        role: 'assistant',
        content: [],
      };
      this.state.textItem = { id: item.id, outputIndex, text: '' };
      let output = sse('response.output_item.added', {
        type: 'response.output_item.added',
        sequence_number: this.next(),
        output_index: outputIndex,
        item,
      });
      output += sse('response.content_part.added', {
        type: 'response.content_part.added',
        sequence_number: this.next(),
        item_id: item.id,
        output_index: outputIndex,
        content_index: 0,
        part: { type: 'output_text', text: '', annotations: [] },
      });
      return output + this.textDelta(delta);
    }
    this.state.textItem.text += delta;
    return sse('response.output_text.delta', {
      type: 'response.output_text.delta',
      sequence_number: this.next(),
      item_id: this.state.textItem.id,
      output_index: this.state.textItem.outputIndex,
      content_index: 0,
      delta,
      logprobs: [],
    });
  }

  private reasoningDelta(delta: string): string {
    if (!this.state.reasoningItem) {
      const outputIndex = this.state.nextOutputIndex++;
      const item = {
        id: `rs_${this.state.id}_${outputIndex}`,
        type: 'reasoning',
        status: 'in_progress',
        summary: [],
      };
      this.state.reasoningItem = { id: item.id, outputIndex, text: '' };
      return (
        sse('response.output_item.added', {
          type: 'response.output_item.added',
          sequence_number: this.next(),
          output_index: outputIndex,
          item,
        }) + this.reasoningDelta(delta)
      );
    }
    this.state.reasoningItem.text += delta;
    return sse('response.reasoning_summary_text.delta', {
      type: 'response.reasoning_summary_text.delta',
      sequence_number: this.next(),
      item_id: this.state.reasoningItem.id,
      output_index: this.state.reasoningItem.outputIndex,
      summary_index: 0,
      delta,
    });
  }

  private toolDelta(call: JsonObject): string {
    const callIndex = Number(call.index ?? 0);
    const fn = asObject(call.function);
    let item = this.state.toolItems.get(callIndex);
    let output = '';
    if (!item) {
      const outputIndex = this.state.nextOutputIndex++;
      item = {
        id: `fc_${this.state.id}_${outputIndex}`,
        outputIndex,
        callId: String(call.id ?? `call_${callIndex}`),
        name: String(fn.name ?? ''),
        arguments: '',
      };
      this.state.toolItems.set(callIndex, item);
      output += sse('response.output_item.added', {
        type: 'response.output_item.added',
        sequence_number: this.next(),
        output_index: item.outputIndex,
        item: {
          type: 'function_call',
          id: item.id,
          status: 'in_progress',
          call_id: item.callId,
          name: item.name,
          arguments: '',
        },
      });
    }
    if (typeof fn.arguments === 'string' && fn.arguments.length > 0) {
      item.arguments += fn.arguments;
      output += sse('response.function_call_arguments.delta', {
        type: 'response.function_call_arguments.delta',
        sequence_number: this.next(),
        item_id: item.id,
        output_index: item.outputIndex,
        delta: fn.arguments,
      });
    }
    return output;
  }

  private builtOutput(): { output: JsonObject[]; outputText: string } {
    const output: JsonObject[] = [];
    let outputText = '';
    const reasoning = this.state.reasoningItem;
    if (reasoning) {
      output.push({
        type: 'reasoning',
        id: reasoning.id,
        status: 'completed',
        summary: reasoning.text.length > 0 ? [{ type: 'summary_text', text: reasoning.text }] : [],
      });
    }
    const text = this.state.textItem;
    if (text) {
      outputText = text.text;
      output.push({
        type: 'message',
        id: text.id,
        status: 'completed',
        role: 'assistant',
        content: text.text.length > 0 ? [{ type: 'output_text', text: text.text, annotations: [] }] : [],
      });
    }
    for (const item of this.state.toolItems.values()) {
      output.push({
        type: 'function_call',
        id: item.id,
        status: 'completed',
        call_id: item.callId,
        name: item.name,
        arguments: item.arguments,
      });
    }
    return { output, outputText };
  }

  private finish(): string {
    if (this.state.finished || this.state.failed) {
      return '';
    }
    this.state.finished = true;
    const { output, outputText } = this.builtOutput();
    let events = '';
    const reasoning = this.state.reasoningItem;
    if (reasoning) {
      events += sse('response.reasoning_summary_text.done', {
        type: 'response.reasoning_summary_text.done',
        sequence_number: this.next(),
        item_id: reasoning.id,
        output_index: reasoning.outputIndex,
        summary_index: 0,
        text: reasoning.text,
      });
      events += sse('response.output_item.done', {
        type: 'response.output_item.done',
        sequence_number: this.next(),
        output_index: reasoning.outputIndex,
        item: output.find((item) => item.id === reasoning.id),
      });
    }
    const text = this.state.textItem;
    if (text) {
      events += sse('response.output_text.done', {
        type: 'response.output_text.done',
        sequence_number: this.next(),
        item_id: text.id,
        output_index: text.outputIndex,
        content_index: 0,
        text: text.text,
        logprobs: [],
      });
      events += sse('response.content_part.done', {
        type: 'response.content_part.done',
        sequence_number: this.next(),
        item_id: text.id,
        output_index: text.outputIndex,
        content_index: 0,
        part: { type: 'output_text', text: text.text, annotations: [] },
      });
      events += sse('response.output_item.done', {
        type: 'response.output_item.done',
        sequence_number: this.next(),
        output_index: text.outputIndex,
        item: output.find((item) => item.id === text.id),
      });
    }
    for (const item of this.state.toolItems.values()) {
      events += sse('response.function_call_arguments.done', {
        type: 'response.function_call_arguments.done',
        sequence_number: this.next(),
        item_id: item.id,
        output_index: item.outputIndex,
        arguments: item.arguments,
      });
      events += sse('response.output_item.done', {
        type: 'response.output_item.done',
        sequence_number: this.next(),
        output_index: item.outputIndex,
        item: output.find((candidate) => candidate.id === item.id),
      });
    }

    const completion = responseStatus(this.state.stopReason);
    const hasToolCalls = this.state.toolItems.size > 0;
    const status = hasToolCalls && this.state.stopReason === 'tool_calls' ? 'completed' : completion.status;
    const response = responsesResponseObject({
      id: this.state.id || `resp_${Date.now()}`,
      model: this.state.model,
      createdAt: this.state.created,
      status,
      output,
      outputText,
      usage: responsesUsageOf(this.state.usage),
      incompleteDetails: status === 'incomplete' ? completion.incompleteDetails : null,
    });
    const terminal =
      status === 'incomplete'
        ? sse('response.incomplete', { type: 'response.incomplete', sequence_number: this.next(), response })
        : sse('response.completed', { type: 'response.completed', sequence_number: this.next(), response });
    return events + terminal + 'data: [DONE]\n\n';
  }

  private fail(message: string, code: number): string {
    this.state.failed = true;
    const response = responsesResponseObject({
      id: this.state.id || `resp_${Date.now()}`,
      model: this.state.model,
      createdAt: this.state.created,
      status: 'failed',
      output: [],
      error: { code: code === 429 ? 'rate_limit_exceeded' : 'server_error', message },
    });
    response.error_type = code === 429 ? 'rate_limit_exceeded' : 'server';
    return (
      sse('response.failed', { type: 'response.failed', sequence_number: this.next(), response }) +
      'data: [DONE]\n\n'
    );
  }
}
