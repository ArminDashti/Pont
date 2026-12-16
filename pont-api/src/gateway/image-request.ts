/**
 * Detects whether a gateway request asks the model to generate images or sends
 * images for the model to process, across the Chat / Responses / Messages skins.
 */
export interface ImageRequestUsage {
  generation: boolean;
  processing: boolean;
}

const MAX_DEPTH = 32;

const PROCESSING_TYPES = new Set(['image_url', 'input_image', 'image']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isImageModalityList(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.some((entry) => typeof entry === 'string' && (entry === 'image' || entry.startsWith('image/')))
  );
}

function walk(node: unknown, usage: ImageRequestUsage, depth: number): void {
  if (depth > MAX_DEPTH || usage.generation && usage.processing) {
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) {
      walk(item, usage, depth + 1);
    }
    return;
  }
  if (!isRecord(node)) {
    return;
  }

  const type = typeof node.type === 'string' ? node.type : '';
  if (PROCESSING_TYPES.has(type) || 'image_url' in node || 'input_image' in node) {
    usage.processing = true;
  }
  if (type === 'image_generation' || 'image_generation' in node) {
    usage.generation = true;
  }
  if (isImageModalityList(node.modalities) || isImageModalityList(node.output_modalities)) {
    usage.generation = true;
  }

  for (const value of Object.values(node)) {
    walk(value, usage, depth + 1);
  }
}

export function detectImageUsage(body: unknown, pathSuffix: string): ImageRequestUsage {
  const usage: ImageRequestUsage = {
    generation: pathSuffix.startsWith('images/'),
    processing: false,
  };
  walk(body, usage, 0);
  return usage;
}
