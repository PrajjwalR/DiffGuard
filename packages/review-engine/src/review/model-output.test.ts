import { describe, expect, it } from 'vitest';
import { reviewOutputJsonSchema } from './model-output.js';

function collectKeys(node: unknown, keys = new Set<string>()): Set<string> {
  if (Array.isArray(node)) node.forEach((item) => collectKeys(item, keys));
  else if (typeof node === 'object' && node !== null) {
    for (const [key, value] of Object.entries(node)) {
      keys.add(key);
      collectKeys(value, keys);
    }
  }
  return keys;
}

function collectObjects(node: unknown, found: Record<string, unknown>[] = []) {
  if (Array.isArray(node)) node.forEach((item) => collectObjects(item, found));
  else if (typeof node === 'object' && node !== null) {
    const record = node as Record<string, unknown>;
    if (record.type === 'object') found.push(record);
    Object.values(record).forEach((value) => collectObjects(value, found));
  }
  return found;
}

describe('reviewOutputJsonSchema', () => {
  const schema = reviewOutputJsonSchema();

  it('uses only keywords from the structured-output subset', () => {
    const forbidden = ['$schema', 'minimum', 'maximum', 'minLength', 'maxLength', 'pattern'];
    const keys = collectKeys(schema);
    expect(forbidden.filter((key) => keys.has(key))).toEqual([]);
  });

  it('closes every object and requires every property', () => {
    for (const object of collectObjects(schema)) {
      expect(object.additionalProperties).toBe(false);
      expect(Object.keys(object.properties as object).sort()).toEqual(
        [...(object.required as string[])].sort(),
      );
    }
  });

  it('expresses nullable fields with anyOf rather than type arrays', () => {
    const typeValues = [...JSON.stringify(schema).matchAll(/"type":(\[[^\]]*\])/g)];
    expect(typeValues).toEqual([]);
    expect(JSON.stringify(schema)).toContain('"anyOf"');
  });
});
