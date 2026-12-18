import { TraceMap, traceSegment } from '@jridgewell/trace-mapping';
import type { GenericParent, PreprocessorContext } from 'myst-common';
import { RuleId } from 'myst-common';
import type { Point } from 'unist';
import { visit } from 'unist-util-visit';
import type { VFile } from 'vfile';
import type { ISession } from '../session/types.js';
import { addWarningForFile } from '../utils/addWarningForFile.js';

/** Translates a point in preprocessed text to where it came from in the text as written */
export type PointMapper = (point: Point) => Point;

export type Preprocessed = {
  /** The text to parse */
  source: string;
  /** Where each point of `source` came from, if any preprocessor returned a source map */
  mapPoint?: PointMapper;
};

/** The number of lines in a text */
function lineCount(text: string): number {
  return text.split('\n').length;
}

/**
 * Trace a point back through one source map
 *
 * The point's column keeps its distance from the nearest mapping at or before it, so a point in
 * text the preprocessor left alone is traced exactly. A point the map says nothing of is left as
 * it is.
 */
function tracePoint(point: Point, map: TraceMap): Point {
  const segment = traceSegment(map, point.line - 1, point.column - 1);
  // A segment of one entry is text the map gives no source for.
  if (!segment || segment.length === 1) return { line: point.line, column: point.column };
  const [generatedColumn, , sourceLine, sourceColumn] = segment;
  return {
    line: sourceLine + 1,
    column: sourceColumn + (point.column - 1 - generatedColumn) + 1,
  };
}

/**
 * Run the plugins' preprocessors over source text, before it is parsed
 *
 * Each preprocessor is given the previous one's output, in the order the plugins were loaded.
 * A preprocessor that throws, or returns something other than text, is reported against the
 * file, and its input is passed on unchanged. A source map a preprocessor returns is kept, to
 * trace positions back to the text as written; one that cannot be read is reported, and that
 * preprocessor is taken to have kept every position, as one that returns text alone is. Text
 * alone with lines added or removed is reported, as positions in the file may then be off.
 *
 * @param session session with plugins and logging
 * @param source the source text: a Markdown file, or a notebook's Markdown cell
 * @param context where the source comes from
 */
export async function preprocess(
  session: ISession,
  source: string,
  context: PreprocessorContext,
): Promise<Preprocessed> {
  const preprocessors = session.plugins?.preprocessors ?? [];
  let current = source;
  // Each preprocessor's map, from its output to its input, in the order they ran
  const maps: TraceMap[] = [];
  for (const preprocessor of preprocessors) {
    try {
      const result: unknown = await preprocessor.run(current, context);
      if (typeof result === 'string') {
        // Text alone is taken to keep every position: one with lines added or removed cannot have.
        if (lineCount(result) !== lineCount(current)) {
          addWarningForFile(
            session,
            context.path,
            `Preprocessor "${preprocessor.name}" changed the number of lines without returning a source map, so positions in this file may be off`,
            'warn',
            { ruleId: RuleId.preprocessorRuns },
          );
        }
        current = result;
        continue;
      }
      const output = result as { source?: unknown; map?: unknown } | null;
      if (typeof output?.source !== 'string') {
        throw new Error(`it returned ${result === null ? 'null' : typeof result}, not text`);
      }
      current = output.source;
      if (output.map === undefined) continue;
      try {
        maps.push(new TraceMap(output.map as ConstructorParameters<typeof TraceMap>[0]));
      } catch (error) {
        addWarningForFile(
          session,
          context.path,
          `Preprocessor "${preprocessor.name}" returned a source map that could not be read, so positions in this file may be off: ${(error as Error)?.message ?? error}`,
          'warn',
          { ruleId: RuleId.preprocessorRuns },
        );
      }
    } catch (error) {
      addWarningForFile(
        session,
        context.path,
        `Preprocessor "${preprocessor.name}" failed, and was skipped: ${(error as Error)?.message ?? error}`,
        'error',
        { ruleId: RuleId.preprocessorRuns },
      );
    }
  }
  if (maps.length === 0) return { source: current };
  // The last preprocessor's map leads from the parsed text to its input, and so on back.
  return { source: current, mapPoint: (point) => maps.reduceRight(tracePoint, point) };
}

/**
 * Trace every position in a parsed tree back to the text as written
 */
export function mapTreePositions(tree: GenericParent, mapPoint: PointMapper) {
  visit(tree, (node) => {
    if (!node.position) return;
    node.position = {
      start: mapPoint(node.position.start),
      end: mapPoint(node.position.end),
    };
  });
}

/**
 * Trace the positions of a vfile's messages back to the text as written
 */
export function mapMessagePositions(vfile: VFile, mapPoint: PointMapper) {
  vfile.messages.forEach((message) => {
    const place = message.place;
    if (!place) return;
    message.place =
      'start' in place
        ? { start: mapPoint(place.start), end: mapPoint(place.end) }
        : mapPoint(place);
    const start = 'start' in message.place ? message.place.start : message.place;
    message.line = start.line;
    message.column = start.column;
  });
}
