import { describe, expect, it } from 'vitest';

import { detectImageUsage } from './image-request.js';

describe('detectImageUsage', () => {
  it('detects Chat Completions image input', () => {
    const body = {
      messages: [
        {
          role: 'user',
          content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AAA' } }],
        },
      ],
    };
    expect(detectImageUsage(body, 'chat/completions')).toEqual({ generation: false, processing: true });
  });

  it('detects Responses input_image and Anthropic image blocks', () => {
    expect(
      detectImageUsage({ input: [{ type: 'input_image', image_url: 'https://x/y.png' }] }, 'responses').processing,
    ).toBe(true);
    expect(
      detectImageUsage(
        { messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', data: 'AAA' } }] }] },
        'messages',
      ).processing,
    ).toBe(true);
  });

  it('detects image generation modalities and tools', () => {
    expect(detectImageUsage({ modalities: ['image', 'text'] }, 'chat/completions').generation).toBe(true);
    expect(detectImageUsage({ output_modalities: ['image'] }, 'chat/completions').generation).toBe(true);
    expect(detectImageUsage({ tools: [{ type: 'image_generation' }] }, 'responses').generation).toBe(true);
    expect(detectImageUsage({ model: 'x' }, 'images/generations').generation).toBe(true);
  });

  it('leaves plain text requests alone', () => {
    const body = { messages: [{ role: 'user', content: 'Draw a picture of "image_url" in words' }] };
    expect(detectImageUsage(body, 'chat/completions')).toEqual({ generation: false, processing: false });
    expect(detectImageUsage(undefined, 'chat/completions')).toEqual({ generation: false, processing: false });
  });
});
