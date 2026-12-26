import { describe, expect, it } from 'vitest';
import representativeXml from './fixtures/landxml/representative.xml?raw';
import malformedXml from './fixtures/landxml/malformed.xml?raw';
import { parseLandXml } from '../src/engine/core/landxml';

describe('LandXML representative files', () => {
  it('parses a representative file without throwing', () => {
    const text = representativeXml;
    const result = parseLandXml(text);
    expect(result.alignments.length).toBe(1);
    expect(result.alignments[0].entities.length).toBe(4);
    expect(result.alignments[0].entities[1].kind).toBe('spiral');
    expect(result.profiles.length).toBe(1);
    expect(result.surfaces.length).toBe(1);
    expect(result.warnings.length).toBeGreaterThanOrEqual(0);
  });

  it('handles malformed data without throwing', () => {
    const text = malformedXml;
    const result = parseLandXml(text);
    expect(result.alignments.length).toBe(1);
    expect(result.alignments[0].entities.length).toBe(0);
    expect(result.surfaces.length).toBe(0);
    expect(result.profiles.length).toBe(1);
    expect(result.profiles[0].points.length).toBe(0);
    expect(result.warnings.length).toBeGreaterThan(0);
  });
});