import type { Plugin } from 'unified';
import type { Directive, Node, Role } from 'myst-spec';
import type { VFile } from 'vfile';
import type { PageFrontmatter } from 'myst-frontmatter';

declare module 'unified' {
  interface CompileResultMap {
    // MyST exporters return the VFile from their compilers, with output on `file.result`
    VFile: VFile;
  }
}

export type GenericNode<T extends Record<string, any> = Record<string, any>> = {
  type: string;
  kind?: string;
  children?: GenericNode<Record<string, any>>[];
  value?: string;
  identifier?: string;
  label?: string;
  position?: Node['position'];
} & T;

export type GenericParent<T extends Record<string, any> = Record<string, any>> = GenericNode<T> & {
  children: GenericNode<T>[];
};

export type Citations = {
  order: string[];
  data: Record<
    string,
    { label: string; html: string; enumerator: string; doi?: string; url?: string }
  >;
};

export enum NotebookCell {
  content = 'notebook-content',
  code = 'notebook-code',
}

export enum NotebookCellTags {
  removeStderr = 'remove-stderr',
  removeStdout = 'remove-stdout',
  hideCell = 'hide-cell',
  hideInput = 'hide-input',
  hideOutput = 'hide-output',
  removeCell = 'remove-cell',
  removeInput = 'remove-input',
  removeOutput = 'remove-output',
  scrollOutput = 'scroll-output',
  skipExecution = 'skip-execution',
  raisesException = 'raises-exception',
}

export type References = {
  cite?: Citations;
  article?: GenericParent;
};

// Types for defining roles and directives

export enum ParseTypesEnum {
  string = 'string',
  number = 'number',
  boolean = 'boolean',
  parsed = 'parsed',
}

export type ParseTypes = string | number | boolean | GenericNode[];

export type ArgDefinition = {
  type: ParseTypesEnum | typeof Boolean | typeof String | typeof Number | 'myst';
  required?: boolean;
  doc?: string;
};

export type BodyDefinition = ArgDefinition;

export type OptionDefinition = ArgDefinition & {
  alias?: string[];
};

export type DirectiveData = {
  name: string;
  node: Directive & { tight?: boolean | 'before' | 'after' };
  arg?: ParseTypes;
  options?: Record<string, ParseTypes>;
  body?: ParseTypes;
};

export type RoleData = {
  name: string;
  node: Role;
  body?: ParseTypes;
  options?: Record<string, ParseTypes>;
};

export type DirectiveContext = {
  parseMyst: (source: string, offset?: number) => GenericParent;
};

export type DirectiveSpec = {
  name: string;
  alias?: string[];
  doc?: string;
  arg?: ArgDefinition;
  options?: Record<string, OptionDefinition>;
  body?: BodyDefinition;
  validate?: (data: DirectiveData, vfile: VFile) => DirectiveData;
  run: (data: DirectiveData, vfile: VFile, ctx: DirectiveContext) => GenericNode[];
};

export type RoleSpec = {
  name: string;
  alias?: string[];
  doc?: string;
  options?: Record<string, OptionDefinition>;
  body?: BodyDefinition;
  validate?: (data: RoleData, vfile: VFile) => RoleData;
  run: (data: RoleData, vfile: VFile) => GenericNode[];
};

type Select = (selector: string, tree?: GenericParent) => GenericNode | null;
type SelectAll = (selector: string, tree?: GenericParent) => GenericNode[] | null;

export type PluginUtils = { select: Select; selectAll: SelectAll };
export type PluginOptions = Record<string, any>;

export type TransformSpec = {
  name: string;
  doc?: string;
  stage: 'document' | 'project';
  // context?: 'tex' | 'docx' | 'jats' | 'typst' | 'site';
  // Transformers may be async; unified 11 accepts a promise of the tree
  plugin: Plugin<[PluginOptions | undefined, PluginUtils], GenericParent>;
};

/**
 * Where the source a preprocessor is given comes from.
 */
export type PreprocessorContext = {
  /** The path of the file the source is from */
  path: string;
  /** What the source is: a whole Markdown file, or one Markdown cell of a notebook */
  kind: 'markdown' | 'notebook-cell';
};

/**
 * A source map (version 3), from a preprocessor's output back to its input,
 * as `magic-string`'s `generateMap()` and most source-transforming tools produce.
 */
export type PreprocessorSourceMap = {
  /** 3, the source map format's version */
  version: number;
  mappings: string;
  sources: (string | null)[];
  names: string[];
  file?: string | null;
  sourceRoot?: string;
  sourcesContent?: (string | null)[];
};

/**
 * What a preprocessor returns: the text MyST parses in place of its input, alone,
 * or with a source map from it back to its input, which MyST uses to report positions
 * in the input. Text alone is taken to keep every line and column where it was.
 */
export type PreprocessorResult = string | { source: string; map?: PreprocessorSourceMap };

/**
 * A preprocessor changes source text before MyST parses it, as for substitutions or
 * templating whose output is itself MyST (`{{ name }}` replaced by `` {abbr}`MyST (Markedly Structured Text)` ``).
 *
 * Preprocessors run in the order their plugins are loaded, each given the previous one's
 * output. One that throws is reported against the file, and its input is passed on unchanged.
 * Positions in MyST's messages are traced back through each preprocessor's source map, where it
 * returns one, to the file as written.
 */
export type PreprocessorSpec = {
  name: string;
  doc?: string;
  run: (
    source: string,
    context: PreprocessorContext,
  ) => PreprocessorResult | Promise<PreprocessorResult>;
};

/**
 * Create MyST plugins that export this from a file,
 * or combine multiple plugins to a single object.
 */
export type MystPlugin = {
  name?: string;
  author?: string;
  license?: string;
  directives?: DirectiveSpec[];
  roles?: RoleSpec[];
  transforms?: TransformSpec[];
  preprocessors?: PreprocessorSpec[];
};

export type ValidatedMystPlugin = Required<
  Pick<MystPlugin, 'directives' | 'roles' | 'transforms' | 'preprocessors'>
> & {
  paths: string[];
};

export enum TargetKind {
  heading = 'heading',
  equation = 'equation',
  subequation = 'subequation',
  figure = 'figure',
  table = 'table',
  code = 'code',
}

export enum AdmonitionKind {
  admonition = 'admonition',
  attention = 'attention',
  caution = 'caution',
  danger = 'danger',
  error = 'error',
  important = 'important',
  hint = 'hint',
  note = 'note',
  seealso = 'seealso',
  tip = 'tip',
  warning = 'warning',
}
export type FrontmatterPart = { mdast: GenericParent; frontmatter?: PageFrontmatter };

export type FrontmatterParts = Record<string, FrontmatterPart>;
