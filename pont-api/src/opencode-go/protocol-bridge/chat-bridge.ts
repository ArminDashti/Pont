import {
  AnthropicToOpenAiStream,
  anthropicMessageToOpenAiCompletion,
  anthropicRequestToOpenAiChat,
} from '../anthropic-bridge/anthropic-to-openai.js';
import { type JsonObject } from '../anthropic-bridge/json.js';
import {
  OpenAiToAnthropicStream,
  openAiChatToAnthropicRequest,
  openAiCompletionToAnthropicMessage,
} from '../anthropic-bridge/openai-to-anthropic.js';
import {
  OpenAiToResponsesStream,
  openAiChatToResponsesRequest,
  openAiCompletionToResponsesResponse,
} from '../responses-bridge/openai-to-responses.js';
import {
  ResponsesToOpenAiStream,
  responsesRequestToOpenAiChat,
  responsesToOpenAiCompletion,
} from '../responses-bridge/responses-to-openai.js';

/** The three chat-shaped inference protocols the gateway bridges between. */
export type ApiKind = 'chat' | 'messages' | 'responses';

export interface SseConverter {
  feed(text: string): string;
  flush(): string;
}

export function isApiKind(value: unknown): value is ApiKind {
  return value === 'chat' || value === 'messages' || value === 'responses';
}

/** Identity converter used when a direction needs no translation. */
const identity: SseConverter = {
  feed: (text) => text,
  flush: () => '',
};

/** Pipes bytes through a decoder (upstream → chat) and an encoder (chat → client). */
export class StreamChain implements SseConverter {
  constructor(
    private readonly decoder: SseConverter,
    private readonly encoder: SseConverter,
  ) {}

  feed(text: string): string {
    return this.encoder.feed(this.decoder.feed(text));
  }

  flush(): string {
    return this.encoder.feed(this.decoder.flush()) + this.encoder.flush();
  }
}

/** Converts a request body from a client protocol into the chat pivot. */
export function requestToChat(kind: ApiKind, body: JsonObject): JsonObject {
  switch (kind) {
    case 'chat':
      return body;
    case 'messages':
      return anthropicRequestToOpenAiChat(body);
    case 'responses':
      return responsesRequestToOpenAiChat(body);
  }
}

/** Converts a chat-shaped request body into the upstream protocol. */
export function chatRequestTo(kind: ApiKind, body: JsonObject): JsonObject {
  switch (kind) {
    case 'chat':
      return body;
    case 'messages':
      return openAiChatToAnthropicRequest(body);
    case 'responses':
      return openAiChatToResponsesRequest(body);
  }
}

/** Converts an upstream response body into the chat pivot. */
export function responseToChat(kind: ApiKind, payload: JsonObject): JsonObject {
  switch (kind) {
    case 'chat':
      return payload;
    case 'messages':
      return anthropicMessageToOpenAiCompletion(payload);
    case 'responses':
      return responsesToOpenAiCompletion(payload);
  }
}

/** Converts a chat-shaped response body into the client's protocol. */
export function chatResponseTo(kind: ApiKind, payload: JsonObject): JsonObject {
  switch (kind) {
    case 'chat':
      return payload;
    case 'messages':
      return openAiCompletionToAnthropicMessage(payload);
    case 'responses':
      return openAiCompletionToResponsesResponse(payload);
  }
}

/** Streaming decoder for each upstream protocol. */
export function streamToChat(kind: ApiKind): SseConverter {
  switch (kind) {
    case 'chat':
      return identity;
    case 'messages':
      return new AnthropicToOpenAiStream();
    case 'responses':
      return new ResponsesToOpenAiStream();
  }
}

/** Streaming encoder for each client protocol. */
export function chatStreamTo(kind: ApiKind): SseConverter {
  switch (kind) {
    case 'chat':
      return identity;
    case 'messages':
      return new OpenAiToAnthropicStream();
    case 'responses':
      return new OpenAiToResponsesStream();
  }
}

/** Stream converter for a client/upstream pair, or undefined when no translation is needed. */
export function bridgeStream(client: ApiKind, upstream: ApiKind): SseConverter | undefined {
  if (client === upstream) {
    return undefined;
  }
  return new StreamChain(streamToChat(upstream), chatStreamTo(client));
}

/** Request body for a client/upstream pair. Same-protocol requests pass through untouched. */
export function translateRequestBody(client: ApiKind, upstream: ApiKind, body: JsonObject): JsonObject {
  if (client === upstream) {
    return body;
  }
  const chat = requestToChat(client, body);
  return chatRequestTo(upstream, chat);
}

/** Response body for a client/upstream pair. Same-protocol responses pass through untouched. */
export function translateResponseBody(client: ApiKind, upstream: ApiKind, payload: JsonObject): JsonObject {
  if (client === upstream) {
    return payload;
  }
  const chat = responseToChat(upstream, payload);
  return chatResponseTo(client, chat);
}
