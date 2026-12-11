import { readFileSync } from 'node:fs';
import { it, expect } from 'vitest';
import fixture from './fixtures/rag/issue-18-smoke.json' with { type: 'json' };

const categoryCounts = {
  direct: 200,
  multi_evidence: 60,
  unanswerable: 20,
};

it('keeps the requested sample counts and grounds every reference in the frozen corpus', () => {
  const counts = new Map<string, number>();
  const snapshots = new Map(
    [fixture.sourcePath, ...Object.keys(fixture.linkedDocumentHashes)].map(
      (path) => {
        const file = new URL(
          `./fixtures/rag/${fixture.corpusId}/${path}`,
          import.meta.url,
        );
        return [path, readFileSync(file, 'utf8').split(/\r?\n/u)];
      },
    ),
  );
  const questions = new Set<string>();

  for (const [index, sample] of fixture.samples.entries()) {
    counts.set(sample.category, (counts.get(sample.category) ?? 0) + 1);
    expect(sample.id).toBe(String(index + 1).padStart(2, '0'));
    const question = sample.question.trim();
    expect(question).not.toBe('');
    expect(questions.has(question), sample.id).toBe(false);
    questions.add(question);
    expect(sample.expectedAnswer.trim(), sample.id).not.toBe('');

    const sources = new Set<string>();
    for (const range of sample.referenceRanges) {
      const path =
        'sourcePath' in range ? range.sourcePath : fixture.sourcePath;
      sources.add(path);
      const lines = snapshots.get(path);
      expect(lines, `${sample.id}: ${path}`).toBeDefined();
      expect(Number.isInteger(range.startLine), sample.id).toBe(true);
      expect(Number.isInteger(range.endLine), sample.id).toBe(true);
      expect(range.startLine, sample.id).toBeGreaterThanOrEqual(1);
      expect(range.endLine, sample.id).toBeGreaterThanOrEqual(range.startLine);
      expect(range.endLine, sample.id).toBeLessThanOrEqual(lines?.length ?? 0);
      expect(
        lines
          ?.slice(range.startLine - 1, range.endLine)
          .some((line) => line.trim()),
        sample.id,
      ).toBe(true);
    }

    switch (sample.category) {
      case 'direct':
        expect(sample.expectedStatus, sample.id).toBe('answered');
        expect(sources.size, sample.id).toBe(1);
        break;
      case 'multi_evidence':
        expect(sample.expectedStatus, sample.id).toBe('answered');
        expect(sources.size, sample.id).toBeGreaterThanOrEqual(2);
        break;
      case 'unanswerable':
        expect(sample.expectedStatus, sample.id).toBe('insufficient_evidence');
        expect(sources.size, sample.id).toBe(0);
        break;
    }
  }
  expect(Object.fromEntries(counts)).toEqual(categoryCounts);
});
