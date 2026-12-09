import { CONFIDENCE_LEVELS, normalizeContextPath, SEVERITIES } from '@ai-code-reviewer/shared';
import type {
  FindingLocation,
  LocationSide,
  RelatedLocation,
  ReviewFinding,
} from '@ai-code-reviewer/shared';
import { modelContextFindingSchema, modelFindingSchema } from './model-output.js';

/** A context file as the model saw it: all its lines, and the ranges actually shown. */
export interface ContextFileView {
  path: string;
  lines: readonly string[];
  /** 1-based inclusive ranges shown to the model; lines outside them were never seen. */
  ranges: readonly (readonly [number, number])[];
}

export interface SubmittedCode {
  fileName: string | null;
  /** Normalized lines of each version (see `splitLines`). */
  originalLines: readonly string[];
  modifiedLines: readonly string[];
  /**
   * Context files placed in the prompt. When present, findings are parsed with
   * the context-aware schema and may cite these files; otherwise the Phase 2
   * single-file schema applies.
   */
  contextFiles?: readonly ContextFileView[];
  /**
   * Multi-file reviews (Stage 8.3): every changed file, the first being
   * `fileName`. A location on side original/modified must then name one of
   * them; in single-file reviews the location's file is not needed.
   */
  changedFiles?: readonly ChangedFileView[];
}

export interface ChangedFileView {
  fileName: string;
  originalLines: readonly string[];
  modifiedLines: readonly string[];
}

export interface NormalizedFindings {
  findings: ReviewFinding[];
  /** Model findings dropped because they were malformed, cited an unsupplied file, or duplicated another finding. */
  discarded: number;
  /** Related locations dropped because they cited an unsupplied file or exceeded the limit. */
  droppedRelated: number;
}

/** At most this many related locations are kept per finding. */
export const MAX_RELATED_LOCATIONS = 3;

const LINE_PREFIX = /^\s*\d+\s*\|\s?/;

/** Removes "N | " prefixes if the model copied them from the numbered listing. */
function stripListingPrefixes(evidence: string): string {
  const lines = evidence.split('\n');
  const nonBlank = lines.filter((line) => line.trim() !== '');
  if (nonBlank.length === 0 || !nonBlank.every((line) => LINE_PREFIX.test(line))) {
    return evidence;
  }
  return lines.map((line) => line.replace(LINE_PREFIX, '')).join('\n');
}

const collapseWhitespace = (text: string) => text.replace(/\s+/g, ' ').trim();

/** A location as the model reports it (`file` is null in single-file output). */
export interface ModelLocation {
  file: string | null;
  side: LocationSide;
  startLine: number | null;
  endLine: number | null;
}

/** The verified code a location refers to. */
interface Target {
  fileName: string | null;
  side: LocationSide;
  lineCount: number;
  isVisible: (line: number) => boolean;
  /** Text blocks the evidence must be found in (one per shown range). */
  evidenceSources: readonly string[];
  /** All lines of the cited version or file (1-based by index + 1). */
  lines: readonly string[];
}

/** Lines of slack around a cited range when looking for its quote (Stage 8.6). */
export const EVIDENCE_LINE_TOLERANCE = 2;
/** Quotes with fewer non-space characters are too generic to count as verified. */
export const MIN_EVIDENCE_CHARS = 8;

function createTargets(code: SubmittedCode) {
  const contextByPath = new Map(
    (code.contextFiles ?? []).map((file) => [file.path.toLowerCase(), file]),
  );
  const multi = code.changedFiles && code.changedFiles.length > 1 ? code.changedFiles : null;
  const changedByPath = new Map(
    (multi ?? []).map((file) => [normalizeContextPath(file.fileName).toLowerCase(), file]),
  );
  const single: ChangedFileView = {
    fileName: code.fileName ?? '',
    originalLines: code.originalLines,
    modifiedLines: code.modifiedLines,
  };

  /** `null` when the location names a file that was not shown to the model. */
  return (location: ModelLocation): Target | null => {
    if (location.side !== 'context') {
      const changed = multi
        ? location.file
          ? changedByPath.get(normalizeContextPath(location.file).toLowerCase())
          : undefined
        : single;
      if (!changed) return null;
      const lines = location.side === 'original' ? changed.originalLines : changed.modifiedLines;
      return {
        fileName: multi ? changed.fileName : code.fileName,
        side: location.side,
        lineCount: lines.length,
        isVisible: () => true,
        // Without exact lines, evidence may come from either version of the changed file.
        evidenceSources: [changed.originalLines.join('\n'), changed.modifiedLines.join('\n')],
        lines,
      };
    }
    const file = location.file
      ? contextByPath.get(normalizeContextPath(location.file).toLowerCase())
      : undefined;
    if (!file) return null;
    return {
      fileName: file.path,
      side: 'context',
      lineCount: file.lines.length,
      isVisible: (line) => file.ranges.some(([start, end]) => line >= start && line <= end),
      evidenceSources: file.ranges.map(([start, end]) =>
        file.lines.slice(start - 1, end).join('\n'),
      ),
      lines: file.lines,
    };
  };
}

function resolveLocation(location: ModelLocation, target: Target): FindingLocation {
  const start = location.startLine;
  const end = location.endLine ?? location.startLine;
  if (
    start !== null &&
    end !== null &&
    start >= 1 &&
    end >= start &&
    end <= target.lineCount &&
    target.isVisible(start) &&
    target.isVisible(end)
  ) {
    return { precision: 'exact', side: target.side, startLine: start, endLine: end };
  }
  // Missing, impossible, or unseen line numbers are reported as unavailable, never guessed or "fixed".
  return { precision: 'unavailable', side: target.side };
}

/**
 * Whether a quote is verified (Stage 8.6, ADR-052): specific enough (at least
 * `MIN_EVIDENCE_CHARS` non-space characters), present in code the model was
 * shown, and, when the location has exact lines, found at those lines (± 2) of
 * the cited version or file. Whitespace differences are ignored.
 */
function isEvidenceIn(evidence: string, target: Target, location: FindingLocation): boolean {
  const needle = collapseWhitespace(evidence);
  if (needle.replace(/\s/g, '').length < MIN_EVIDENCE_CHARS) return false;
  const shown = target.evidenceSources.some((source) =>
    collapseWhitespace(source).includes(needle),
  );
  if (!shown || location.precision !== 'exact') return shown;
  const from = Math.max(1, location.startLine - EVIDENCE_LINE_TOLERANCE);
  const to = Math.min(target.lineCount, location.endLine + EVIDENCE_LINE_TOLERANCE);
  return collapseWhitespace(target.lines.slice(from - 1, to).join('\n')).includes(needle);
}

/** A citation checked against the code the model was shown. */
export interface VerifiedCitation {
  fileName: string | null;
  location: FindingLocation;
  /** The quote without listing prefixes. */
  evidence: string;
  evidenceVerified: boolean;
}

/**
 * Checks citations (a location plus a verbatim quote) against the submitted
 * code, with the same rules as findings: a file that was not shown gives
 * `null`; unseen or impossible lines become "unavailable"; the quote must
 * appear in the shown lines of that file.
 */
export function createCitationVerifier(code: SubmittedCode) {
  const targetFor = createTargets(code);
  return (location: ModelLocation, quote: string): VerifiedCitation | null => {
    const target = targetFor(location);
    if (!target) return null;
    const evidence = stripListingPrefixes(quote).trimEnd();
    const resolved = resolveLocation(location, target);
    return {
      fileName: target.fileName,
      location: resolved,
      evidence,
      evidenceVerified: isEvidenceIn(evidence, target, resolved),
    };
  };
}

const rank = <T extends string>(order: readonly T[], value: T) => order.indexOf(value);

function lineOf(finding: Omit<ReviewFinding, 'id'>): number {
  return finding.location.precision === 'exact'
    ? finding.location.startLine
    : Number.MAX_SAFE_INTEGER;
}

interface GenericFinding {
  base: Omit<
    ReviewFinding,
    'id' | 'fileName' | 'location' | 'evidence' | 'evidenceVerified' | 'origin' | 'related'
  >;
  location: ModelLocation;
  evidence: string;
  related: { location: ModelLocation; relationship: string; evidence: string }[];
}

/** Parses one raw model finding with the schema for the review mode. */
function parseFinding(item: unknown, contextMode: boolean): GenericFinding | null {
  const parsed = contextMode
    ? modelContextFindingSchema.safeParse(item)
    : modelFindingSchema.safeParse(item);
  if (!parsed.success) return null;
  const finding = parsed.data;
  const base = {
    title: finding.title.trim(),
    severity: finding.severity,
    category: finding.category,
    summary: finding.summary.trim(),
    explanation: finding.explanation.trim(),
    whyIncorrect: finding.whyIncorrect.trim(),
    trigger: finding.trigger.trim(),
    impact: finding.impact.trim(),
    remediation: finding.remediation.trim(),
    confidence: finding.confidence,
  };
  const location: ModelLocation = { file: null, ...finding.location };
  const related = 'related' in finding ? finding.related : [];
  return { base, location, evidence: finding.evidence, related };
}

/**
 * Validates and normalizes model findings. Each finding is checked on its own:
 * malformed ones are dropped and counted rather than failing the whole review.
 * File paths, line numbers, and evidence are checked against the code the model
 * was actually shown. A finding whose primary location names a file that was not
 * supplied is dropped; such a related location is dropped. Lines are never "fixed".
 * Result order: severity, then confidence, then line; ids are assigned in that order.
 */
export function normalizeFindings(
  raw: readonly unknown[],
  code: SubmittedCode,
): NormalizedFindings {
  const contextMode = code.contextFiles !== undefined;
  const targetFor = createTargets(code);
  let discarded = 0;
  let droppedRelated = 0;
  const candidates: Omit<ReviewFinding, 'id'>[] = [];

  for (const item of raw) {
    const finding = parseFinding(item, contextMode);
    const target = finding ? targetFor(finding.location) : null;
    if (!finding || !target) {
      discarded++;
      continue;
    }
    const evidence = stripListingPrefixes(finding.evidence).trimEnd();

    const related: RelatedLocation[] = [];
    for (const entry of finding.related) {
      const relatedTarget = targetFor(entry.location);
      if (!relatedTarget || related.length >= MAX_RELATED_LOCATIONS) {
        droppedRelated++;
        continue;
      }
      const relatedEvidence = stripListingPrefixes(entry.evidence).trimEnd();
      const relatedLocation = resolveLocation(entry.location, relatedTarget);
      related.push({
        fileName: relatedTarget.fileName,
        location: relatedLocation,
        relationship: entry.relationship.trim(),
        evidence: relatedEvidence,
        evidenceVerified: isEvidenceIn(relatedEvidence, relatedTarget, relatedLocation),
      });
    }

    const location = resolveLocation(finding.location, target);
    candidates.push({
      ...finding.base,
      fileName: target.fileName,
      location,
      evidence,
      evidenceVerified: isEvidenceIn(evidence, target, location),
      // Cross-file: a supplied file is involved, or (multi-file) more than one changed file.
      origin:
        target.side === 'context' ||
        related.some((r) => r.location.side === 'context' || r.fileName !== target.fileName)
          ? 'cross_file'
          : 'changed_file',
      related,
    });
  }

  candidates.sort(
    (a, b) =>
      rank(SEVERITIES, a.severity) - rank(SEVERITIES, b.severity) ||
      rank(CONFIDENCE_LEVELS, a.confidence) - rank(CONFIDENCE_LEVELS, b.confidence) ||
      lineOf(a) - lineOf(b),
  );

  // One root cause = one finding. Keeps the first (most severe) of each duplicate group.
  const seen = new Set<string>();
  const unique = candidates.filter((finding) => {
    const where = `${finding.fileName ?? ''}|${finding.location.side ?? ''}|${lineOf(finding)}`;
    const keys = [
      `title:${collapseWhitespace(finding.title).toLowerCase()}|${where}`,
      `evidence:${finding.category}|${finding.fileName ?? ''}|${collapseWhitespace(finding.evidence)}`,
    ];
    if (keys.some((key) => seen.has(key))) {
      discarded++;
      return false;
    }
    keys.forEach((key) => seen.add(key));
    return true;
  });

  return {
    findings: unique.map((finding, index) => ({ id: `F${index + 1}`, ...finding })),
    discarded,
    droppedRelated,
  };
}
