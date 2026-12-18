import type { PreprocessorContext } from 'myst-common';
import { RuleId } from 'myst-common';
import type { ISession } from '../session/types.js';
import { addWarningForFile } from '../utils/addWarningForFile.js';

/**
 * Run the plugins' preprocessors over source text, before it is parsed
 *
 * Each preprocessor is given the previous one's output, in the order the plugins were loaded.
 * A preprocessor that throws, or returns something other than text, is reported against the
 * file, and its input is passed on unchanged.
 *
 * @param session session with plugins and logging
 * @param source the source text: a Markdown file, or a notebook's Markdown cell
 * @param context where the source comes from
 */
export async function preprocess(
  session: ISession,
  source: string,
  context: PreprocessorContext,
): Promise<string> {
  const preprocessors = session.plugins?.preprocessors ?? [];
  let current = source;
  for (const preprocessor of preprocessors) {
    try {
      const result = await preprocessor.run(current, context);
      if (typeof result !== 'string') {
        throw new Error(`it returned ${typeof result}, not text`);
      }
      current = result;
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
  return current;
}
