import { describe, expect, it, beforeEach, vi } from 'vitest';
import memfs from 'memfs';
import type { GenericNode, PreprocessorSpec } from 'myst-common';
import { RuleId } from 'myst-common';
import { Session } from '../session';
import { selectFileWarnings } from '../store/selectors';
import { loadFile } from './file';
import { preprocess } from './preprocess';
import { makeContentParser } from '../transforms/include';
import MagicString from 'magic-string';

vi.mock('fs', () => ({ ['default']: memfs.fs }));

beforeEach(() => memfs.vol.reset());

/** A session whose plugins hold the given preprocessors, and nothing else */
function sessionWith(...preprocessors: PreprocessorSpec[]) {
  const session = new Session();
  session.plugins = { directives: [], roles: [], transforms: [], preprocessors, paths: [] };
  return session;
}

/** `{{ name }}` written as the value given for it */
function substitutions(values: Record<string, string>): PreprocessorSpec {
  return {
    name: 'substitutions',
    run: (source) => source.replace(/\{\{\s*(\w+)\s*\}\}/g, (match, key) => values[key] ?? match),
  };
}

function nodesOf(node: GenericNode): GenericNode[] {
  return [node, ...(node.children ?? []).flatMap(nodesOf)];
}

describe('preprocess', () => {
  it('returns the source as it is, with no preprocessors', async () => {
    const session = new Session();
    expect(
      (await preprocess(session, 'Hello', { path: 'index.md', kind: 'markdown' })).source,
    ).toBe('Hello');
  });

  it('runs each preprocessor in turn, on the previous one’s output, sync or async', async () => {
    const session = sessionWith(
      { name: 'first', run: (source) => `${source} one` },
      { name: 'second', run: async (source) => `${source} two` },
    );
    expect((await preprocess(session, 'zero', { path: 'index.md', kind: 'markdown' })).source).toBe(
      'zero one two',
    );
  });

  it('gives each preprocessor where the source comes from', async () => {
    const seen = vi.fn((source: string) => source);
    const session = sessionWith({ name: 'spy', run: seen });
    await preprocess(session, 'x', { path: 'nb.ipynb', kind: 'notebook-cell' });
    expect(seen).toHaveBeenCalledWith('x', { path: 'nb.ipynb', kind: 'notebook-cell' });
  });

  it('reports a preprocessor that throws, and passes its input on', async () => {
    const session = sessionWith(
      {
        name: 'broken',
        run: () => {
          throw new Error('no values');
        },
      },
      { name: 'after', run: (source) => `${source}!` },
    );
    expect((await preprocess(session, 'kept', { path: 'index.md', kind: 'markdown' })).source).toBe(
      'kept!',
    );
    const warnings = selectFileWarnings(session.store.getState(), 'index.md');
    expect(warnings).toHaveLength(1);
    expect(warnings?.[0]).toMatchObject({ kind: 'error', ruleId: RuleId.preprocessorRuns });
    expect(warnings?.[0].message).toContain('Preprocessor "broken" failed');
    expect(warnings?.[0].message).toContain('no values');
  });

  it('reports a preprocessor that returns anything but text', async () => {
    const session = sessionWith({ name: 'odd', run: () => undefined as unknown as string });
    expect((await preprocess(session, 'kept', { path: 'index.md', kind: 'markdown' })).source).toBe(
      'kept',
    );
    expect(selectFileWarnings(session.store.getState(), 'index.md')?.[0].message).toContain(
      'not text',
    );
  });
});

describe('loading files with preprocessors', () => {
  const session = () =>
    sessionWith(substitutions({ name: '{abbr}`MyST (Markedly Structured Text)`' }));

  it('preprocesses a Markdown file before it is parsed: what it writes is parsed as MyST', async () => {
    memfs.vol.fromJSON({ 'index.md': 'Written in {{ name }}.' });
    const pre = await loadFile(session(), 'index.md');
    const abbreviation = nodesOf(pre?.mdast as GenericNode).find(
      (node) => node.type === 'abbreviation',
    );
    expect(abbreviation?.title).toBe('Markedly Structured Text');
  });

  it('preprocesses the frontmatter too, as part of the file', async () => {
    memfs.vol.fromJSON({ 'index.md': '---\ntitle: About {{ thing }}\n---\n\nText.' });
    const pre = await loadFile(sessionWith(substitutions({ thing: 'MyST' })), 'index.md');
    expect(pre?.frontmatter?.title).toBe('About MyST');
  });

  it('preprocesses each Markdown cell of a notebook, and not its code', async () => {
    const notebook = {
      cells: [
        { cell_type: 'markdown', metadata: {}, source: ['In {{ name }}.'] },
        {
          cell_type: 'code',
          metadata: {},
          source: ['print("{{ name }}")'],
          outputs: [],
          execution_count: null,
        },
      ],
      metadata: {},
      nbformat: 4,
      nbformat_minor: 5,
    };
    memfs.vol.fromJSON({ 'nb.ipynb': JSON.stringify(notebook) });
    const pre = await loadFile(session(), 'nb.ipynb');
    const nodes = nodesOf(pre?.mdast as GenericNode);
    expect(nodes.some((node) => node.type === 'abbreviation')).toBe(true);
    expect(nodes.find((node) => node.type === 'code')?.value).toBe('print("{{ name }}")');
  });

  it('preprocesses a file included as MyST', async () => {
    const parse = makeContentParser(session(), 'index.md');
    const { mdast } = await parse('part.md', 'Included {{ name }}.');
    expect(nodesOf(mdast as GenericNode).some((node) => node.type === 'abbreviation')).toBe(true);
  });

  it('leaves a file alone without preprocessors', async () => {
    memfs.vol.fromJSON({ 'index.md': 'Written in {{ name }}.' });
    const pre = await loadFile(new Session(), 'index.md');
    expect(JSON.stringify(pre?.mdast)).toContain('{{ name }}');
  });
});

/** `{{ name }}` written as the value given for it, with a source map back to the text as written */
function mappedSubstitutions(values: Record<string, string>): PreprocessorSpec {
  return {
    name: 'mapped substitutions',
    run: (source) => {
      const text = new MagicString(source);
      for (const match of source.matchAll(/\{\{\s*(\w+)\s*\}\}/g)) {
        const value = values[match[1]];
        if (value !== undefined) text.overwrite(match.index, match.index + match[0].length, value);
      }
      return { source: text.toString(), map: text.generateMap({ hires: 'boundary' }) };
    },
  };
}

describe('source maps', () => {
  it('trace a point back through a preprocessor’s map', async () => {
    const session = sessionWith(mappedSubstitutions({ name: 'a much longer value' }));
    const { source, mapPoint } = await preprocess(session, 'One {{ name }} two', {
      path: 'index.md',
      kind: 'markdown',
    });
    expect(source).toBe('One a much longer value two');
    // "two", after the substitution, is at column 25 in the preprocessed text and 16 as written.
    expect(mapPoint?.({ line: 1, column: 25 })).toEqual({ line: 1, column: 16 });
    expect(mapPoint?.({ line: 1, column: 1 })).toEqual({ line: 1, column: 1 });
  });

  it('trace a point back through each map in turn, a preprocessor without one keeping positions', async () => {
    const session = sessionWith(
      mappedSubstitutions({ name: 'one\ntwo' }),
      { name: 'unmapped', run: (source) => source.toUpperCase() },
      {
        name: 'prefixed',
        run: (source) => {
          const text = new MagicString(source);
          text.prepend('% Generated\n% two lines\n');
          return { source: text.toString(), map: text.generateMap({ hires: 'boundary' }) };
        },
      },
    );
    const { source, mapPoint } = await preprocess(session, 'A {{ name }}\nEnd', {
      path: 'index.md',
      kind: 'markdown',
    });
    expect(source).toBe('% Generated\n% two lines\nA ONE\nTWO\nEND');
    // "END": line 5 of the preprocessed text, line 2 as written.
    expect(mapPoint?.({ line: 5, column: 1 })).toEqual({ line: 2, column: 1 });
    // The step without a map kept every line: nothing to report.
    expect(selectFileWarnings(session.store.getState(), 'index.md') ?? []).toEqual([]);
  });

  it('report a step without a map that adds or removes lines, as positions past it may be off', async () => {
    const session = sessionWith(
      mappedSubstitutions({ name: 'value' }),
      { name: 'line-adding', run: (source) => `Added\n${source}` },
      mappedSubstitutions({}),
    );
    const { source } = await preprocess(session, 'A {{ name }}\nEnd', {
      path: 'index.md',
      kind: 'markdown',
    });
    expect(source).toBe('Added\nA value\nEnd');
    const warnings = selectFileWarnings(session.store.getState(), 'index.md') ?? [];
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ kind: 'warn', ruleId: RuleId.preprocessorRuns });
    expect(warnings[0].message).toContain(
      'Preprocessor "line-adding" changed the number of lines without returning a source map',
    );
  });

  it('report a map that cannot be read, keeping the text, positions left as they are', async () => {
    const session = sessionWith({
      name: 'bad map',
      run: (source) => ({ source: `${source}!`, map: { version: 3, mappings: 7 } as never }),
    });
    const { source, mapPoint } = await preprocess(session, 'kept', {
      path: 'index.md',
      kind: 'markdown',
    });
    expect(source).toBe('kept!');
    expect(mapPoint).toBeUndefined();
    const warnings = selectFileWarnings(session.store.getState(), 'index.md');
    expect(warnings?.[0]).toMatchObject({ kind: 'warn', ruleId: RuleId.preprocessorRuns });
    expect(warnings?.[0].message).toContain('could not be read');
  });

  const page = ['{{ intro }}', '', ':::{nonexistent}', ':::', '', 'Text {unknownrole}`x`'].join(
    '\n',
  );
  const intro = 'One\n\nTwo\n\nThree';

  it('put what MyST reports, and the parsed tree, at their places in the file as written', async () => {
    memfs.vol.fromJSON({ 'index.md': page });
    const session = sessionWith(mappedSubstitutions({ intro }));
    const pre = await loadFile(session, 'index.md');
    const warnings = selectFileWarnings(session.store.getState(), 'index.md') ?? [];
    const directive = warnings.find((warning) => warning.message.includes('nonexistent'));
    const role = warnings.find((warning) => warning.message.includes('unknownrole'));
    expect(directive?.position?.start.line).toBe(3);
    expect(role?.position?.start).toMatchObject({ line: 6, column: 6 });
    const text = nodesOf(pre?.mdast as GenericNode).find(
      (node) => node.type === 'text' && node.value === 'Text ',
    );
    expect(text?.position?.start.line).toBe(6);
  });

  it('leave positions as preprocessed where a preprocessor gives no map', async () => {
    memfs.vol.fromJSON({ 'index.md': page });
    const session = sessionWith(substitutions({ intro }));
    await loadFile(session, 'index.md');
    const warnings = selectFileWarnings(session.store.getState(), 'index.md') ?? [];
    // Four lines more, from the substitution: as documented, positions are then the parsed text's,
    // which is reported.
    expect(
      warnings.find((warning) => warning.message.includes('nonexistent'))?.position?.start.line,
    ).toBe(7);
    expect(
      warnings.some((warning) => warning.message.includes('without returning a source map')),
    ).toBe(true);
  });

  it('put a notebook cell’s messages at their places in the cell as written', async () => {
    const notebook = {
      cells: [
        {
          cell_type: 'markdown',
          metadata: {},
          source: ['{{ intro }}\n', '\n', 'Then {unknownrole}`x`'],
        },
      ],
      metadata: {},
      nbformat: 4,
      nbformat_minor: 5,
    };
    memfs.vol.fromJSON({ 'nb.ipynb': JSON.stringify(notebook) });
    const session = sessionWith(mappedSubstitutions({ intro }));
    await loadFile(session, 'nb.ipynb');
    const role = (selectFileWarnings(session.store.getState(), 'nb.ipynb') ?? []).find((warning) =>
      warning.message.includes('unknownrole'),
    );
    expect(role?.position?.start).toMatchObject({ line: 3, column: 6 });
  });
});
