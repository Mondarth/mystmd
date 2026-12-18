import { describe, expect, it, beforeEach, vi } from 'vitest';
import memfs from 'memfs';
import type { GenericNode, PreprocessorSpec } from 'myst-common';
import { RuleId } from 'myst-common';
import { Session } from '../session';
import { selectFileWarnings } from '../store/selectors';
import { loadFile } from './file';
import { preprocess } from './preprocess';
import { makeContentParser } from '../transforms/include';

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
    expect(await preprocess(session, 'Hello', { path: 'index.md', kind: 'markdown' })).toBe(
      'Hello',
    );
  });

  it('runs each preprocessor in turn, on the previous one’s output, sync or async', async () => {
    const session = sessionWith(
      { name: 'first', run: (source) => `${source} one` },
      { name: 'second', run: async (source) => `${source} two` },
    );
    expect(await preprocess(session, 'zero', { path: 'index.md', kind: 'markdown' })).toBe(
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
    expect(await preprocess(session, 'kept', { path: 'index.md', kind: 'markdown' })).toBe('kept!');
    const warnings = selectFileWarnings(session.store.getState(), 'index.md');
    expect(warnings).toHaveLength(1);
    expect(warnings?.[0]).toMatchObject({ kind: 'error', ruleId: RuleId.preprocessorRuns });
    expect(warnings?.[0].message).toContain('Preprocessor "broken" failed');
    expect(warnings?.[0].message).toContain('no values');
  });

  it('reports a preprocessor that returns anything but text', async () => {
    const session = sessionWith({ name: 'odd', run: () => undefined as unknown as string });
    expect(await preprocess(session, 'kept', { path: 'index.md', kind: 'markdown' })).toBe('kept');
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
