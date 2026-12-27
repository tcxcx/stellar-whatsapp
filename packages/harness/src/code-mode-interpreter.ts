const MAX_EXECUTION_STEPS = 20_000;
const MAX_PARSE_DEPTH = 64;
const MAX_CALL_DEPTH = 64;
const MAX_STRING_LENGTH = 262_144;
const MAX_COLLECTION_LENGTH = 10_000;
const AST_CACHE_MAX_ENTRIES = 256;
const AST_CACHE_MAX_SOURCE_CHARS = 65_536;

export class CodeModeSandboxError extends Error {
  readonly code: string;

  constructor(message: string, code = 'CODE_MODE_SANDBOX_ERROR') {
    super(message);
    this.name = 'CodeModeSandboxError';
    this.code = code;
  }
}

const FORBIDDEN_PROPERTIES = new Set([
  '__proto__',
  'prototype',
  'constructor',
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__',
]);

const FORBIDDEN_CALL_IDENTIFIERS = new Set([
  'eval',
  'Function',
  'AsyncFunction',
  'GeneratorFunction',
]);

const SHADOWED_UNDEFINED_IDENTIFIERS = new Set([
  'globalThis',
  'global',
  'window',
  'self',
  'process',
  'fetch',
  'Bun',
  'Deno',
  'require',
  'Reflect',
  'Proxy',
]);

type TokenKind =
  | 'ident'
  | 'number'
  | 'string'
  | 'template_no_sub'
  | 'template_head'
  | 'template_middle'
  | 'template_tail'
  | 'punct'
  | 'eof';

interface Token {
  readonly kind: TokenKind;
  readonly value: string;
  readonly pos: number;
}

const MULTI_CHAR_PUNCTS = [
  '===',
  '!==',
  '...',
  '?.',
  '??',
  '&&',
  '||',
  '=>',
  '<=',
  '>=',
  '==',
  '!=',
  '+=',
  '-=',
] as const;

const SINGLE_CHAR_PUNCTS = new Set([
  '(',
  ')',
  '{',
  '}',
  '[',
  ']',
  ',',
  ';',
  ':',
  '.',
  '?',
  '!',
  '=',
  '<',
  '>',
  '+',
  '-',
  '*',
  '/',
  '%',
]);

function isIdentStart(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code === 36;
}

function isIdentPart(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return isIdentStart(ch) || (code >= 48 && code <= 57);
}

function isDigit(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return code >= 48 && code <= 57;
}

function readEscape(
  source: string,
  index: number
): { readonly char: string; readonly next: number } {
  const esc = source[index];
  if (esc === undefined) {
    throw new Error('Unterminated escape sequence in Code Mode snippet.');
  }
  switch (esc) {
    case 'n':
      return { char: '\n', next: index + 1 };
    case 'r':
      return { char: '\r', next: index + 1 };
    case 't':
      return { char: '\t', next: index + 1 };
    case '0':
      return { char: '\0', next: index + 1 };
    case '\\':
    case "'":
    case '"':
    case '`':
    case '$':
      return { char: esc, next: index + 1 };
    case 'x': {
      const hex = source.slice(index + 1, index + 3);
      if (!/^[0-9a-fA-F]{2}$/.test(hex)) {
        throw new Error(`Invalid hex escape "\\x${hex}" in Code Mode snippet.`);
      }
      return { char: String.fromCharCode(Number.parseInt(hex, 16)), next: index + 3 };
    }
    case 'u': {
      if (source[index + 1] === '{') {
        const end = source.indexOf('}', index + 2);
        if (end === -1) {
          throw new Error('Unterminated unicode escape in Code Mode snippet.');
        }
        const hex = source.slice(index + 2, end);
        if (!/^[0-9a-fA-F]+$/.test(hex)) {
          throw new Error(`Invalid unicode escape "\\u{${hex}}" in Code Mode snippet.`);
        }
        return { char: String.fromCodePoint(Number.parseInt(hex, 16)), next: end + 1 };
      }
      const hex = source.slice(index + 1, index + 5);
      if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
        throw new Error(`Invalid unicode escape "\\u${hex}" in Code Mode snippet.`);
      }
      return { char: String.fromCharCode(Number.parseInt(hex, 16)), next: index + 5 };
    }
    default:
      return { char: esc, next: index + 1 };
  }
}

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  const templateBraceDepths: number[] = [];
  let i = 0;

  const readTemplateChunk = (isContinuation: boolean) => {
    const startPos = i;
    let text = '';
    while (i < source.length) {
      const ch = source[i]!;
      if (ch === '`') {
        i += 1;
        tokens.push({
          kind: isContinuation ? 'template_tail' : 'template_no_sub',
          value: text,
          pos: startPos,
        });
        return;
      }
      if (ch === '$' && source[i + 1] === '{') {
        i += 2;
        templateBraceDepths.push(0);
        tokens.push({
          kind: isContinuation ? 'template_middle' : 'template_head',
          value: text,
          pos: startPos,
        });
        return;
      }
      if (ch === '\\') {
        const escaped = readEscape(source, i + 1);
        text += escaped.char;
        i = escaped.next;
        continue;
      }
      text += ch;
      i += 1;
    }
    throw new Error('Unterminated template literal in Code Mode snippet.');
  };

  while (i < source.length) {
    const ch = source[i]!;
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i += 1;
      continue;
    }
    if (ch === '/' && source[i + 1] === '/') {
      i += 2;
      while (i < source.length && source[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2);
      if (end === -1) {
        throw new Error('Unterminated block comment in Code Mode snippet.');
      }
      i = end + 2;
      continue;
    }

    if (ch === '`') {
      i += 1;
      readTemplateChunk(false);
      continue;
    }

    if (ch === '}' && templateBraceDepths.length > 0) {
      const top = templateBraceDepths[templateBraceDepths.length - 1]!;
      if (top === 0) {
        templateBraceDepths.pop();
        i += 1;
        readTemplateChunk(true);
        continue;
      }
      templateBraceDepths[templateBraceDepths.length - 1] = top - 1;
    } else if (ch === '{' && templateBraceDepths.length > 0) {
      templateBraceDepths[templateBraceDepths.length - 1] =
        templateBraceDepths[templateBraceDepths.length - 1]! + 1;
    }

    if (ch === "'" || ch === '"') {
      const quote = ch;
      const startPos = i;
      i += 1;
      let str = '';
      let closed = false;
      while (i < source.length) {
        const cur = source[i]!;
        if (cur === quote) {
          i += 1;
          closed = true;
          break;
        }
        if (cur === '\\') {
          const escaped = readEscape(source, i + 1);
          str += escaped.char;
          i = escaped.next;
          continue;
        }
        str += cur;
        i += 1;
      }
      if (!closed) {
        throw new Error('Unterminated string literal in Code Mode snippet.');
      }
      tokens.push({ kind: 'string', value: str, pos: startPos });
      continue;
    }

    if (isDigit(ch) || (ch === '.' && i + 1 < source.length && isDigit(source[i + 1]!))) {
      const startPos = i;
      let raw = '';
      if (ch === '0' && (source[i + 1] === 'x' || source[i + 1] === 'X')) {
        raw = source.slice(i, i + 2);
        i += 2;
        while (i < source.length && /[0-9a-fA-F_]/.test(source[i]!)) {
          raw += source[i]!;
          i += 1;
        }
      } else {
        let sawDot = false;
        while (i < source.length) {
          const cur = source[i]!;
          if (isDigit(cur) || cur === '_') {
            raw += cur;
            i += 1;
          } else if (cur === '.' && !sawDot) {
            sawDot = true;
            raw += cur;
            i += 1;
          } else {
            break;
          }
        }
        if (source[i] === 'e' || source[i] === 'E') {
          raw += source[i]!;
          i += 1;
          if (source[i] === '+' || source[i] === '-') {
            raw += source[i]!;
            i += 1;
          }
          while (i < source.length && (isDigit(source[i]!) || source[i] === '_')) {
            raw += source[i]!;
            i += 1;
          }
        }
      }
      tokens.push({ kind: 'number', value: raw.replace(/_/g, ''), pos: startPos });
      continue;
    }

    if (isIdentStart(ch)) {
      const startPos = i;
      let ident = ch;
      i += 1;
      while (i < source.length && isIdentPart(source[i]!)) {
        ident += source[i]!;
        i += 1;
      }
      tokens.push({ kind: 'ident', value: ident, pos: startPos });
      continue;
    }

    let matchedMulti: string | null = null;
    for (const op of MULTI_CHAR_PUNCTS) {
      if (source.startsWith(op, i)) {
        matchedMulti = op;
        break;
      }
    }
    if (matchedMulti) {
      tokens.push({ kind: 'punct', value: matchedMulti, pos: i });
      i += matchedMulti.length;
      continue;
    }

    if (SINGLE_CHAR_PUNCTS.has(ch)) {
      tokens.push({ kind: 'punct', value: ch, pos: i });
      i += 1;
      continue;
    }

    throw new Error(`Unexpected character "${ch}" at position ${i} in Code Mode snippet.`);
  }

  tokens.push({ kind: 'eof', value: '', pos: source.length });
  return tokens;
}

type Pattern =
  | { readonly type: 'IdentPattern'; readonly name: string }
  | {
      readonly type: 'ArrayPattern';
      readonly elements: readonly (Pattern | null)[];
      readonly rest?: string;
    }
  | {
      readonly type: 'ObjectPattern';
      readonly properties: readonly {
        readonly key: string;
        readonly target: Pattern;
        readonly defaultValue?: Expr;
      }[];
      readonly rest?: string;
    }
  | { readonly type: 'DefaultPattern'; readonly target: Pattern; readonly defaultValue: Expr };

type Stmt =
  | { readonly type: 'EmptyStmt' }
  | { readonly type: 'BlockStmt'; readonly body: readonly Stmt[] }
  | {
      readonly type: 'VarDecl';
      readonly kind: 'const' | 'let' | 'var';
      readonly declarators: readonly { readonly pattern: Pattern; readonly init?: Expr }[];
    }
  | { readonly type: 'ReturnStmt'; readonly argument?: Expr }
  | {
      readonly type: 'IfStmt';
      readonly test: Expr;
      readonly consequent: Stmt;
      readonly alternate?: Stmt;
    }
  | {
      readonly type: 'ForOfStmt';
      readonly kind: 'const' | 'let' | 'var';
      readonly pattern: Pattern;
      readonly iterable: Expr;
      readonly body: Stmt;
    }
  | {
      readonly type: 'ForStmt';
      readonly init?: Stmt;
      readonly test?: Expr;
      readonly update?: Expr;
      readonly body: Stmt;
    }
  | { readonly type: 'WhileStmt'; readonly test: Expr; readonly body: Stmt }
  | { readonly type: 'BreakStmt' }
  | { readonly type: 'ContinueStmt' }
  | { readonly type: 'ThrowStmt'; readonly argument: Expr }
  | {
      readonly type: 'TryStmt';
      readonly block: readonly Stmt[];
      readonly catchParam?: string;
      readonly catchBlock?: readonly Stmt[];
      readonly finallyBlock?: readonly Stmt[];
    }
  | { readonly type: 'ExprStmt'; readonly expression: Expr };

type ObjectPropEntry =
  | { readonly kind: 'prop'; readonly key: Expr; readonly value: Expr }
  | { readonly kind: 'spread'; readonly argument: Expr };

type ArrayElemEntry =
  | { readonly kind: 'elem'; readonly value: Expr }
  | { readonly kind: 'spread'; readonly argument: Expr };

type Expr =
  | { readonly type: 'Literal'; readonly value: string | number | boolean | null | undefined }
  | {
      readonly type: 'TemplateLiteral';
      readonly quasis: readonly string[];
      readonly expressions: readonly Expr[];
    }
  | { readonly type: 'Identifier'; readonly name: string }
  | { readonly type: 'ArrayExpr'; readonly elements: readonly ArrayElemEntry[] }
  | { readonly type: 'ObjectExpr'; readonly properties: readonly ObjectPropEntry[] }
  | {
      readonly type: 'ArrowFnExpr';
      readonly isAsync: boolean;
      readonly params: readonly Pattern[];
      readonly restParam?: string;
      readonly body: Expr | readonly Stmt[];
    }
  | { readonly type: 'AwaitExpr'; readonly argument: Expr }
  | {
      readonly type: 'UnaryExpr';
      readonly operator: '!' | '-' | '+' | 'typeof' | 'void';
      readonly argument: Expr;
    }
  | {
      readonly type: 'BinaryExpr';
      readonly operator: string;
      readonly left: Expr;
      readonly right: Expr;
    }
  | {
      readonly type: 'LogicalExpr';
      readonly operator: '&&' | '||' | '??';
      readonly left: Expr;
      readonly right: Expr;
    }
  | {
      readonly type: 'ConditionalExpr';
      readonly test: Expr;
      readonly consequent: Expr;
      readonly alternate: Expr;
    }
  | {
      readonly type: 'AssignExpr';
      readonly operator: '=' | '+=' | '-=';
      readonly left: Expr;
      readonly right: Expr;
    }
  | {
      readonly type: 'MemberExpr';
      readonly object: Expr;
      readonly property: Expr;
      readonly computed: boolean;
      readonly optional: boolean;
    }
  | {
      readonly type: 'CallExpr';
      readonly callee: Expr;
      readonly args: readonly ArrayElemEntry[];
      readonly optional: boolean;
    }
  | { readonly type: 'NewExpr'; readonly callee: Expr; readonly args: readonly ArrayElemEntry[] };

class Parser {
  private index = 0;
  private depth = 0;
  private readonly failedArrowStarts = new Set<number>();

  constructor(private readonly tokens: readonly Token[]) {}

  private withDepth<T>(fn: () => T): T {
    this.depth += 1;
    if (this.depth > MAX_PARSE_DEPTH) {
      this.depth -= 1;
      throw new CodeModeSandboxError(
        `Code Mode snippet exceeded maximum parse depth of ${MAX_PARSE_DEPTH}.`,
        'MAX_PARSE_DEPTH_EXCEEDED'
      );
    }
    try {
      return fn();
    } finally {
      this.depth -= 1;
    }
  }

  private peek(offset = 0): Token {
    return this.tokens[this.index + offset] ?? this.tokens[this.tokens.length - 1]!;
  }

  private next(): Token {
    const tok = this.peek();
    if (tok.kind !== 'eof') {
      this.index += 1;
    }
    return tok;
  }

  private matchPunct(value: string): boolean {
    const tok = this.peek();
    if (tok.kind === 'punct' && tok.value === value) {
      this.index += 1;
      return true;
    }
    return false;
  }

  private matchKeyword(keyword: string): boolean {
    const tok = this.peek();
    if (tok.kind === 'ident' && tok.value === keyword) {
      this.index += 1;
      return true;
    }
    return false;
  }

  private expectPunct(value: string): void {
    const tok = this.next();
    if (tok.kind !== 'punct' || tok.value !== value) {
      throw new Error(
        `Expected "${value}" but found "${tok.value || tok.kind}" at position ${tok.pos}.`
      );
    }
  }

  private expectIdent(): string {
    const tok = this.next();
    if (tok.kind !== 'ident') {
      throw new Error(
        `Expected identifier but found "${tok.value || tok.kind}" at position ${tok.pos}.`
      );
    }
    return tok.value;
  }

  parseProgram(): Stmt[] {
    const body: Stmt[] = [];
    while (this.peek().kind !== 'eof') {
      body.push(this.parseStmt());
    }
    return body;
  }

  private parseStmt(): Stmt {
    return this.withDepth(() => {
      if (this.matchPunct(';')) {
        return { type: 'EmptyStmt' };
      }
      if (this.peek().kind === 'punct' && this.peek().value === '{') {
        return { type: 'BlockStmt', body: this.parseBlock() };
      }
      if (this.peek().kind === 'ident') {
        const kw = this.peek().value;
        if (kw === 'const' || kw === 'let' || kw === 'var') {
          return this.parseVarDecl(true);
        }
        if (kw === 'return') {
          this.next();
          const nextTok = this.peek();
          if (
            nextTok.kind === 'eof' ||
            (nextTok.kind === 'punct' && (nextTok.value === ';' || nextTok.value === '}'))
          ) {
            this.matchPunct(';');
            return { type: 'ReturnStmt' };
          }
          const argument = this.parseExpr();
          this.matchPunct(';');
          return { type: 'ReturnStmt', argument };
        }
        if (kw === 'if') {
          this.next();
          this.expectPunct('(');
          const test = this.parseExpr();
          this.expectPunct(')');
          const consequent = this.parseStmt();
          const alternate = this.matchKeyword('else') ? this.parseStmt() : undefined;
          return { type: 'IfStmt', test, consequent, ...(alternate ? { alternate } : {}) };
        }
        if (kw === 'for') {
          return this.parseForStmt();
        }
        if (kw === 'while') {
          this.next();
          this.expectPunct('(');
          const test = this.parseExpr();
          this.expectPunct(')');
          const body = this.parseStmt();
          return { type: 'WhileStmt', test, body };
        }
        if (kw === 'break') {
          this.next();
          this.matchPunct(';');
          return { type: 'BreakStmt' };
        }
        if (kw === 'continue') {
          this.next();
          this.matchPunct(';');
          return { type: 'ContinueStmt' };
        }
        if (kw === 'throw') {
          this.next();
          const argument = this.parseExpr();
          this.matchPunct(';');
          return { type: 'ThrowStmt', argument };
        }
        if (kw === 'try') {
          return this.parseTryStmt();
        }
      }

      const expression = this.parseExpr();
      this.matchPunct(';');
      return { type: 'ExprStmt', expression };
    });
  }

  private parseBlock(): Stmt[] {
    this.expectPunct('{');
    const stmts: Stmt[] = [];
    while (
      this.peek().kind !== 'eof' &&
      !(this.peek().kind === 'punct' && this.peek().value === '}')
    ) {
      stmts.push(this.parseStmt());
    }
    this.expectPunct('}');
    return stmts;
  }

  private parseVarDecl(consumeSemicolon: boolean): Stmt {
    const kind = this.next().value as 'const' | 'let' | 'var';
    const declarators: { readonly pattern: Pattern; readonly init?: Expr }[] = [];
    do {
      const pattern = this.parsePattern(false);
      let init: Expr | undefined;
      if (this.matchPunct('=')) {
        init = this.parseExpr();
      }
      declarators.push({ pattern, ...(init ? { init } : {}) });
    } while (this.matchPunct(','));
    if (consumeSemicolon) {
      this.matchPunct(';');
    }
    return { type: 'VarDecl', kind, declarators };
  }

  private parseForStmt(): Stmt {
    this.next();
    this.expectPunct('(');
    const savedIndex = this.index;
    const first = this.peek();
    if (
      first.kind === 'ident' &&
      (first.value === 'const' || first.value === 'let' || first.value === 'var')
    ) {
      const kind = this.next().value as 'const' | 'let' | 'var';
      const pattern = this.parsePattern(false);
      if (this.matchKeyword('of')) {
        const iterable = this.parseExpr();
        this.expectPunct(')');
        const body = this.parseStmt();
        return { type: 'ForOfStmt', kind, pattern, iterable, body };
      }
      this.index = savedIndex;
    }

    let init: Stmt | undefined;
    if (!this.matchPunct(';')) {
      const tok = this.peek();
      if (
        tok.kind === 'ident' &&
        (tok.value === 'const' || tok.value === 'let' || tok.value === 'var')
      ) {
        init = this.parseVarDecl(false);
      } else {
        init = { type: 'ExprStmt', expression: this.parseExpr() };
      }
      this.expectPunct(';');
    }
    let test: Expr | undefined;
    if (!this.matchPunct(';')) {
      test = this.parseExpr();
      this.expectPunct(';');
    }
    let update: Expr | undefined;
    if (!(this.peek().kind === 'punct' && this.peek().value === ')')) {
      update = this.parseExpr();
    }
    this.expectPunct(')');
    const body = this.parseStmt();
    return {
      type: 'ForStmt',
      ...(init ? { init } : {}),
      ...(test ? { test } : {}),
      ...(update ? { update } : {}),
      body,
    };
  }

  private parseTryStmt(): Stmt {
    this.next();
    const block = this.parseBlock();
    let catchParam: string | undefined;
    let catchBlock: Stmt[] | undefined;
    let finallyBlock: Stmt[] | undefined;

    if (this.matchKeyword('catch')) {
      if (this.matchPunct('(')) {
        catchParam = this.expectIdent();
        this.expectPunct(')');
      }
      catchBlock = this.parseBlock();
    }
    if (this.matchKeyword('finally')) {
      finallyBlock = this.parseBlock();
    }
    if (!catchBlock && !finallyBlock) {
      throw new Error('Expected catch or finally after try block.');
    }
    return {
      type: 'TryStmt',
      block,
      ...(catchParam ? { catchParam } : {}),
      ...(catchBlock ? { catchBlock } : {}),
      ...(finallyBlock ? { finallyBlock } : {}),
    };
  }

  private parsePattern(allowDefault: boolean): Pattern {
    let base: Pattern;
    if (this.matchPunct('[')) {
      base = this.withDepth(() => {
        const elements: (Pattern | null)[] = [];
        let rest: string | undefined;
        while (!(this.peek().kind === 'punct' && this.peek().value === ']')) {
          if (this.matchPunct(',')) {
            elements.push(null);
            continue;
          }
          if (this.matchPunct('...')) {
            rest = this.expectIdent();
            this.matchPunct(',');
            break;
          }
          elements.push(this.parsePattern(true));
          if (!this.matchPunct(',')) break;
        }
        this.expectPunct(']');
        return { type: 'ArrayPattern', elements, ...(rest ? { rest } : {}) } as const;
      });
    } else if (this.matchPunct('{')) {
      base = this.withDepth(() => {
        const properties: {
          readonly key: string;
          readonly target: Pattern;
          readonly defaultValue?: Expr;
        }[] = [];
        let rest: string | undefined;
        while (!(this.peek().kind === 'punct' && this.peek().value === '}')) {
          if (this.matchPunct('...')) {
            rest = this.expectIdent();
            this.matchPunct(',');
            break;
          }
          const keyTok = this.next();
          if (keyTok.kind !== 'ident' && keyTok.kind !== 'string') {
            throw new Error(`Expected property name in object pattern at position ${keyTok.pos}.`);
          }
          const key = keyTok.value;
          let target: Pattern = { type: 'IdentPattern', name: key };
          let defaultValue: Expr | undefined;
          if (this.matchPunct(':')) {
            target = this.parsePattern(true);
          } else if (this.matchPunct('=')) {
            defaultValue = this.parseExpr();
          }
          properties.push({ key, target, ...(defaultValue ? { defaultValue } : {}) });
          if (!this.matchPunct(',')) break;
        }
        this.expectPunct('}');
        return { type: 'ObjectPattern', properties, ...(rest ? { rest } : {}) } as const;
      });
    } else {
      base = { type: 'IdentPattern', name: this.expectIdent() };
    }

    if (allowDefault && this.matchPunct('=')) {
      return { type: 'DefaultPattern', target: base, defaultValue: this.parseExpr() };
    }
    return base;
  }

  private parseExpr(): Expr {
    return this.withDepth(() => this.parseAssignmentOrArrow());
  }

  private tryParseArrowFunction(): Expr | null {
    const saved = this.index;
    if (this.failedArrowStarts.has(saved)) {
      return null;
    }
    const isAsync = this.matchKeyword('async');

    if (
      this.peek().kind === 'ident' &&
      this.peek(1).kind === 'punct' &&
      this.peek(1).value === '=>'
    ) {
      const name = this.next().value;
      this.next();
      const body =
        this.peek().kind === 'punct' && this.peek().value === '{'
          ? this.parseBlock()
          : this.parseExpr();
      return {
        type: 'ArrowFnExpr',
        isAsync,
        params: [{ type: 'IdentPattern', name }],
        body,
      };
    }

    if (this.matchPunct('(')) {
      const params: Pattern[] = [];
      let restParam: string | undefined;
      let valid = true;
      try {
        while (!(this.peek().kind === 'punct' && this.peek().value === ')')) {
          if (this.matchPunct('...')) {
            restParam = this.expectIdent();
            this.matchPunct(',');
            break;
          }
          params.push(this.parsePattern(true));
          if (!this.matchPunct(',')) break;
        }
        if (!this.matchPunct(')') || !this.matchPunct('=>')) {
          valid = false;
        }
      } catch (err) {
        if (err instanceof CodeModeSandboxError) {
          throw err;
        }
        valid = false;
      }
      if (valid) {
        const body =
          this.peek().kind === 'punct' && this.peek().value === '{'
            ? this.parseBlock()
            : this.parseExpr();
        return {
          type: 'ArrowFnExpr',
          isAsync,
          params,
          ...(restParam ? { restParam } : {}),
          body,
        };
      }
    }

    this.failedArrowStarts.add(saved);
    this.index = saved;
    return null;
  }

  private parseAssignmentOrArrow(): Expr {
    const arrow = this.tryParseArrowFunction();
    if (arrow) return arrow;

    const left = this.parseConditional();
    const tok = this.peek();
    if (tok.kind === 'punct' && (tok.value === '=' || tok.value === '+=' || tok.value === '-=')) {
      this.next();
      const right = this.withDepth(() => this.parseAssignmentOrArrow());
      return { type: 'AssignExpr', operator: tok.value, left, right };
    }
    return left;
  }

  private parseConditional(): Expr {
    const test = this.parseNullish();
    if (this.matchPunct('?')) {
      const consequent = this.parseExpr();
      this.expectPunct(':');
      const alternate = this.parseExpr();
      return { type: 'ConditionalExpr', test, consequent, alternate };
    }
    return test;
  }

  private parseNullish(): Expr {
    let left = this.parseLogicalOr();
    while (this.matchPunct('??')) {
      const right = this.parseLogicalOr();
      left = { type: 'LogicalExpr', operator: '??', left, right };
    }
    return left;
  }

  private parseLogicalOr(): Expr {
    let left = this.parseLogicalAnd();
    while (this.matchPunct('||')) {
      const right = this.parseLogicalAnd();
      left = { type: 'LogicalExpr', operator: '||', left, right };
    }
    return left;
  }

  private parseLogicalAnd(): Expr {
    let left = this.parseEquality();
    while (this.matchPunct('&&')) {
      const right = this.parseEquality();
      left = { type: 'LogicalExpr', operator: '&&', left, right };
    }
    return left;
  }

  private parseEquality(): Expr {
    let left = this.parseRelational();
    while (
      this.peek().kind === 'punct' &&
      (this.peek().value === '===' ||
        this.peek().value === '!==' ||
        this.peek().value === '==' ||
        this.peek().value === '!=')
    ) {
      const operator = this.next().value;
      const right = this.parseRelational();
      left = { type: 'BinaryExpr', operator, left, right };
    }
    return left;
  }

  private parseRelational(): Expr {
    let left = this.parseAdditive();
    while (
      (this.peek().kind === 'punct' &&
        (this.peek().value === '<' ||
          this.peek().value === '<=' ||
          this.peek().value === '>' ||
          this.peek().value === '>=')) ||
      (this.peek().kind === 'ident' && this.peek().value === 'in')
    ) {
      const operator = this.next().value;
      const right = this.parseAdditive();
      left = { type: 'BinaryExpr', operator, left, right };
    }
    return left;
  }

  private parseAdditive(): Expr {
    let left = this.parseMultiplicative();
    while (
      this.peek().kind === 'punct' &&
      (this.peek().value === '+' || this.peek().value === '-')
    ) {
      const operator = this.next().value;
      const right = this.parseMultiplicative();
      left = { type: 'BinaryExpr', operator, left, right };
    }
    return left;
  }

  private parseMultiplicative(): Expr {
    let left = this.parseUnary();
    while (
      this.peek().kind === 'punct' &&
      (this.peek().value === '*' || this.peek().value === '/' || this.peek().value === '%')
    ) {
      const operator = this.next().value;
      const right = this.parseUnary();
      left = { type: 'BinaryExpr', operator, left, right };
    }
    return left;
  }

  private parseUnary(): Expr {
    if (this.matchKeyword('await')) {
      return { type: 'AwaitExpr', argument: this.withDepth(() => this.parseUnary()) };
    }
    if (this.matchKeyword('typeof')) {
      return {
        type: 'UnaryExpr',
        operator: 'typeof',
        argument: this.withDepth(() => this.parseUnary()),
      };
    }
    if (this.matchKeyword('void')) {
      return {
        type: 'UnaryExpr',
        operator: 'void',
        argument: this.withDepth(() => this.parseUnary()),
      };
    }
    const tok = this.peek();
    if (tok.kind === 'punct' && (tok.value === '!' || tok.value === '-' || tok.value === '+')) {
      this.next();
      return {
        type: 'UnaryExpr',
        operator: tok.value,
        argument: this.withDepth(() => this.parseUnary()),
      };
    }
    return this.parsePostfix();
  }

  private parseCallArgs(): ArrayElemEntry[] {
    this.expectPunct('(');
    const args: ArrayElemEntry[] = [];
    while (!(this.peek().kind === 'punct' && this.peek().value === ')')) {
      if (this.matchPunct('...')) {
        args.push({ kind: 'spread', argument: this.parseExpr() });
      } else {
        args.push({ kind: 'elem', value: this.parseExpr() });
      }
      if (!this.matchPunct(',')) break;
    }
    this.expectPunct(')');
    return args;
  }

  private parsePostfix(): Expr {
    let expr: Expr;
    if (this.matchKeyword('new')) {
      let callee = this.parsePrimary();
      while (this.matchPunct('.')) {
        const prop = this.expectIdent();
        callee = {
          type: 'MemberExpr',
          object: callee,
          property: { type: 'Literal', value: prop },
          computed: false,
          optional: false,
        };
      }
      const args =
        this.peek().kind === 'punct' && this.peek().value === '(' ? this.parseCallArgs() : [];
      expr = { type: 'NewExpr', callee, args };
    } else {
      expr = this.parsePrimary();
    }

    while (true) {
      if (this.matchPunct('?.')) {
        if (this.matchPunct('[')) {
          const property = this.parseExpr();
          this.expectPunct(']');
          expr = { type: 'MemberExpr', object: expr, property, computed: true, optional: true };
        } else if (this.peek().kind === 'punct' && this.peek().value === '(') {
          expr = { type: 'CallExpr', callee: expr, args: this.parseCallArgs(), optional: true };
        } else {
          const prop = this.expectIdent();
          expr = {
            type: 'MemberExpr',
            object: expr,
            property: { type: 'Literal', value: prop },
            computed: false,
            optional: true,
          };
        }
        continue;
      }
      if (this.matchPunct('.')) {
        const prop = this.expectIdent();
        expr = {
          type: 'MemberExpr',
          object: expr,
          property: { type: 'Literal', value: prop },
          computed: false,
          optional: false,
        };
        continue;
      }
      if (this.matchPunct('[')) {
        const property = this.parseExpr();
        this.expectPunct(']');
        expr = { type: 'MemberExpr', object: expr, property, computed: true, optional: false };
        continue;
      }
      if (this.peek().kind === 'punct' && this.peek().value === '(') {
        expr = { type: 'CallExpr', callee: expr, args: this.parseCallArgs(), optional: false };
        continue;
      }
      break;
    }

    return expr;
  }

  private parsePrimary(): Expr {
    const tok = this.peek();

    if (tok.kind === 'number') {
      this.next();
      return { type: 'Literal', value: Number(tok.value) };
    }
    if (tok.kind === 'string') {
      this.next();
      return { type: 'Literal', value: tok.value };
    }
    if (tok.kind === 'template_no_sub') {
      this.next();
      return { type: 'Literal', value: tok.value };
    }
    if (tok.kind === 'template_head') {
      this.next();
      const quasis: string[] = [tok.value];
      const expressions: Expr[] = [];
      while (true) {
        expressions.push(this.parseExpr());
        const part = this.next();
        if (part.kind === 'template_middle') {
          quasis.push(part.value);
          continue;
        }
        if (part.kind === 'template_tail') {
          quasis.push(part.value);
          break;
        }
        throw new Error(`Unexpected token "${part.value || part.kind}" inside template literal.`);
      }
      return { type: 'TemplateLiteral', quasis, expressions };
    }
    if (tok.kind === 'ident') {
      this.next();
      if (tok.value === 'true') return { type: 'Literal', value: true };
      if (tok.value === 'false') return { type: 'Literal', value: false };
      if (tok.value === 'null') return { type: 'Literal', value: null };
      if (tok.value === 'undefined') return { type: 'Literal', value: undefined };
      return { type: 'Identifier', name: tok.value };
    }
    if (this.matchPunct('(')) {
      const inner = this.parseExpr();
      this.expectPunct(')');
      return inner;
    }
    if (this.matchPunct('[')) {
      const elements: ArrayElemEntry[] = [];
      while (!(this.peek().kind === 'punct' && this.peek().value === ']')) {
        if (this.matchPunct('...')) {
          elements.push({ kind: 'spread', argument: this.parseExpr() });
        } else {
          elements.push({ kind: 'elem', value: this.parseExpr() });
        }
        if (!this.matchPunct(',')) break;
      }
      this.expectPunct(']');
      return { type: 'ArrayExpr', elements };
    }
    if (this.matchPunct('{')) {
      const properties: ObjectPropEntry[] = [];
      while (!(this.peek().kind === 'punct' && this.peek().value === '}')) {
        if (this.matchPunct('...')) {
          properties.push({ kind: 'spread', argument: this.parseExpr() });
        } else if (this.matchPunct('[')) {
          const key = this.parseExpr();
          this.expectPunct(']');
          this.expectPunct(':');
          const value = this.parseExpr();
          properties.push({ kind: 'prop', key, value });
        } else {
          const keyTok = this.next();
          if (keyTok.kind !== 'ident' && keyTok.kind !== 'string' && keyTok.kind !== 'number') {
            throw new Error(`Expected property key at position ${keyTok.pos}.`);
          }
          const keyExpr: Expr = {
            type: 'Literal',
            value: keyTok.kind === 'number' ? Number(keyTok.value) : keyTok.value,
          };
          if (this.matchPunct(':')) {
            const value = this.parseExpr();
            properties.push({ kind: 'prop', key: keyExpr, value });
          } else if (keyTok.kind === 'ident') {
            properties.push({
              kind: 'prop',
              key: keyExpr,
              value: { type: 'Identifier', name: keyTok.value },
            });
          } else {
            throw new Error(`Expected ":" after property key at position ${keyTok.pos}.`);
          }
        }
        if (!this.matchPunct(',')) break;
      }
      this.expectPunct('}');
      return { type: 'ObjectExpr', properties };
    }

    throw new Error(`Unexpected token "${tok.value || tok.kind}" at position ${tok.pos}.`);
  }
}

class PendingEval {
  constructor(readonly promise: Promise<unknown>) {}
}

class ReturnSignal {
  constructor(readonly value: unknown) {}
}

const BREAK_SIGNAL = Symbol('break');
const CONTINUE_SIGNAL = Symbol('continue');

function isForbiddenNativeFunction(fn: (...args: unknown[]) => unknown): boolean {
  return fn === Function || fn.name === 'eval' || fn.name === 'AsyncFunction';
}

type EvalStep = unknown;

function unwrapPending(value: EvalStep): unknown {
  return value instanceof PendingEval ? value.promise : value;
}

function thenEval(value: EvalStep, next: (resolved: unknown) => EvalStep): EvalStep {
  if (value instanceof PendingEval) {
    return new PendingEval(value.promise.then((resolved) => unwrapPending(next(resolved))));
  }
  return next(value);
}

class Env {
  private readonly bindings = new Map<string, { value: unknown; constant: boolean }>();

  constructor(private readonly parent: Env | null = null) {}

  declare(name: string, value: unknown, constant: boolean): void {
    this.bindings.set(name, { value, constant });
  }

  get(name: string): unknown {
    if (FORBIDDEN_CALL_IDENTIFIERS.has(name)) {
      throw new Error(`Direct ${name}() is forbidden in Code Mode sandbox.`);
    }
    if (this.bindings.has(name)) {
      return this.bindings.get(name)!.value;
    }
    if (this.parent) {
      return this.parent.get(name);
    }
    if (SHADOWED_UNDEFINED_IDENTIFIERS.has(name)) {
      return undefined;
    }
    throw new Error(`ReferenceError: "${name}" is not defined in Code Mode sandbox.`);
  }

  assign(name: string, value: unknown): unknown {
    if (FORBIDDEN_CALL_IDENTIFIERS.has(name) || SHADOWED_UNDEFINED_IDENTIFIERS.has(name)) {
      throw new Error(`Cannot assign to forbidden global "${name}".`);
    }
    const existing = this.bindings.get(name);
    if (existing) {
      if (existing.constant) {
        throw new Error(`TypeError: Assignment to constant variable "${name}".`);
      }
      existing.value = value;
      return value;
    }
    if (this.parent) {
      return this.parent.assign(name, value);
    }
    throw new Error(`ReferenceError: "${name}" is not defined.`);
  }
}

const NATIVE_OBJECT_KEYS = Object.keys;
const NATIVE_OBJECT_VALUES = Object.values;
const NATIVE_OBJECT_ENTRIES = Object.entries;
const NATIVE_OBJECT_FREEZE = Object.freeze;
const NATIVE_OBJECT_GET_PROTOTYPE_OF = Object.getPrototypeOf;
const NATIVE_OBJECT_IS_FROZEN = Object.isFrozen;
const NATIVE_OBJECT_IS_EXTENSIBLE = Object.isExtensible;
const NATIVE_OBJECT_PROTOTYPE = Object.prototype;

const NATIVE_ARRAY_IS_ARRAY = Array.isArray;
const NATIVE_ARRAY_JOIN = Array.prototype.join;
const NATIVE_ARRAY_CONCAT = Array.prototype.concat;
const NATIVE_ARRAY_PUSH = Array.prototype.push;
const NATIVE_ARRAY_UNSHIFT = Array.prototype.unshift;
const NATIVE_ARRAY_SPLICE = Array.prototype.splice;

const NATIVE_STRING = String;
const NATIVE_STRING_FROM_CHAR_CODE = String.fromCharCode;
const NATIVE_STRING_FROM_CODE_POINT = String.fromCodePoint;
const NATIVE_STRING_REPEAT = String.prototype.repeat;
const NATIVE_STRING_PAD_START = String.prototype.padStart;
const NATIVE_STRING_PAD_END = String.prototype.padEnd;

const NATIVE_NUMBER = Number;
const NATIVE_NUMBER_IS_FINITE = Number.isFinite;
const NATIVE_NUMBER_IS_INTEGER = Number.isInteger;
const NATIVE_NUMBER_IS_NAN = Number.isNaN;
const NATIVE_NUMBER_IS_SAFE_INTEGER = Number.isSafeInteger;
const NATIVE_NUMBER_PARSE_INT = Number.parseInt;
const NATIVE_NUMBER_PARSE_FLOAT = Number.parseFloat;

const NATIVE_BOOLEAN = Boolean;
const NATIVE_DATE = Date;
const NATIVE_DATE_NOW = Date.now;
const NATIVE_DATE_PARSE = Date.parse;
const NATIVE_DATE_UTC = Date.UTC;
const NATIVE_ERROR = Error;
const NATIVE_URL = URL;
const NATIVE_URL_SEARCH_PARAMS = URLSearchParams;
const NATIVE_MAP = Map;
const NATIVE_SET = Set;
const NATIVE_JSON_PARSE = JSON.parse;
const NATIVE_JSON_STRINGIFY = JSON.stringify;
const NATIVE_PROMISE_ALL = Promise.all.bind(Promise);
const NATIVE_PROMISE_ALL_SETTLED = Promise.allSettled.bind(Promise);
const NATIVE_PROMISE_RACE = Promise.race.bind(Promise);
const NATIVE_PROMISE_RESOLVE = Promise.resolve.bind(Promise);
const NATIVE_PROMISE_REJECT = Promise.reject.bind(Promise);
const NATIVE_ENCODE_URI_COMPONENT = encodeURIComponent;
const NATIVE_DECODE_URI_COMPONENT = decodeURIComponent;
const NATIVE_FUNCTION_CALL = Function.prototype.call;
const NATIVE_FUNCTION_APPLY = Function.prototype.apply;
const NATIVE_FUNCTION_BIND = Function.prototype.bind;
const NATIVE_REFLECT_CONSTRUCT = Reflect.construct;

const BOUNDED_NATIVE_METHODS = new Set<unknown>([
  NATIVE_STRING_REPEAT,
  NATIVE_STRING_PAD_START,
  NATIVE_STRING_PAD_END,
  NATIVE_ARRAY_JOIN,
  NATIVE_ARRAY_CONCAT,
  NATIVE_ARRAY_PUSH,
  NATIVE_ARRAY_UNSHIFT,
  NATIVE_ARRAY_SPLICE,
]);

function guardBoundedNativeCall(
  fn: unknown,
  receiver: unknown,
  callArgs: readonly unknown[]
): void {
  if (fn === NATIVE_FUNCTION_CALL) {
    guardBoundedNativeCall(receiver, callArgs[0], callArgs.slice(1));
    return;
  }
  if (fn === NATIVE_FUNCTION_APPLY) {
    const appliedArgs = NATIVE_ARRAY_IS_ARRAY(callArgs[1]) ? (callArgs[1] as unknown[]) : [];
    guardBoundedNativeCall(receiver, callArgs[0], appliedArgs);
    return;
  }
  if (fn === NATIVE_FUNCTION_BIND && BOUNDED_NATIVE_METHODS.has(receiver)) {
    throw new CodeModeSandboxError(
      'Binding memory-bounded native methods is forbidden in Code Mode sandbox.',
      'MEMORY_LIMIT_EXCEEDED'
    );
  }

  if (typeof receiver === 'string') {
    if (fn === NATIVE_STRING_REPEAT) {
      const rawCount = NATIVE_NUMBER(callArgs[0] ?? 0);
      if (!NATIVE_NUMBER_IS_FINITE(rawCount) || rawCount < 0) {
        throw new CodeModeSandboxError(
          'String.prototype.repeat count must be a finite non-negative number.',
          'MEMORY_LIMIT_EXCEEDED'
        );
      }
      const count = Math.floor(rawCount);
      assertStringLength(receiver.length * count, 'String.prototype.repeat');
    } else if (fn === NATIVE_STRING_PAD_START || fn === NATIVE_STRING_PAD_END) {
      const targetLen = NATIVE_NUMBER(callArgs[0] ?? 0);
      assertStringLength(targetLen, 'String.prototype.pad');
    }
  } else if (NATIVE_ARRAY_IS_ARRAY(receiver)) {
    if (fn === NATIVE_ARRAY_JOIN) {
      const sepLen = callArgs[0] === undefined ? 1 : NATIVE_STRING(callArgs[0]).length;
      let estLen = receiver.length > 1 ? (receiver.length - 1) * sepLen : 0;
      assertStringLength(estLen, 'Array.prototype.join');
      for (let i = 0; i < receiver.length; i += 1) {
        const el = receiver[i];
        if (el !== null && el !== undefined) {
          estLen += typeof el === 'string' ? el.length : 1;
        }
        if (estLen > MAX_STRING_LENGTH) {
          assertStringLength(estLen, 'Array.prototype.join');
        }
      }
    } else if (fn === NATIVE_ARRAY_CONCAT) {
      let nextLen = receiver.length;
      for (let i = 0; i < callArgs.length; i += 1) {
        const item = callArgs[i];
        nextLen += NATIVE_ARRAY_IS_ARRAY(item) ? item.length : 1;
      }
      assertCollectionLength(nextLen, 'Array.prototype.concat');
    } else if (fn === NATIVE_ARRAY_PUSH || fn === NATIVE_ARRAY_UNSHIFT) {
      assertCollectionLength(receiver.length + callArgs.length, 'Array mutation');
    } else if (fn === NATIVE_ARRAY_SPLICE) {
      const added = Math.max(0, callArgs.length - 2);
      assertCollectionLength(receiver.length + added, 'Array.prototype.splice');
    }
  }
}

function assertStringLength(len: number, context: string): void {
  if (!NATIVE_NUMBER_IS_FINITE(len) || len > MAX_STRING_LENGTH) {
    throw new CodeModeSandboxError(
      `${context} exceeds maximum string length of ${MAX_STRING_LENGTH} characters.`,
      'MEMORY_LIMIT_EXCEEDED'
    );
  }
}

function assertCollectionLength(len: number, context: string): void {
  if (!NATIVE_NUMBER_IS_FINITE(len) || len > MAX_COLLECTION_LENGTH) {
    throw new CodeModeSandboxError(
      `${context} exceeds maximum collection length of ${MAX_COLLECTION_LENGTH} elements.`,
      'MEMORY_LIMIT_EXCEEDED'
    );
  }
}

function collectBoundedIterable(iterable: Iterable<unknown>, context: string): unknown[] {
  if (typeof iterable === 'string') {
    assertCollectionLength(iterable.length, context);
  } else if (
    typeof iterable === 'object' &&
    iterable !== null &&
    'length' in (iterable as object)
  ) {
    const rawLen = NATIVE_NUMBER((iterable as unknown as { length: unknown }).length);
    if (NATIVE_NUMBER_IS_FINITE(rawLen) && rawLen > MAX_COLLECTION_LENGTH) {
      assertCollectionLength(rawLen, context);
    }
  } else if (iterable instanceof NATIVE_MAP || iterable instanceof NATIVE_SET) {
    assertCollectionLength(iterable.size, context);
  }

  const out: unknown[] = [];
  for (const item of iterable) {
    if (out.length >= MAX_COLLECTION_LENGTH) {
      assertCollectionLength(out.length + 1, context);
    }
    out.push(item);
  }
  return out;
}

function safeAdd(leftVal: unknown, rightVal: unknown): unknown {
  if (typeof leftVal === 'string' || typeof rightVal === 'string') {
    const leftStr = typeof leftVal === 'string' ? leftVal : NATIVE_STRING(leftVal);
    const rightStr = typeof rightVal === 'string' ? rightVal : NATIVE_STRING(rightVal);
    assertStringLength(leftStr.length + rightStr.length, 'String concatenation');
    return leftStr + rightStr;
  }
  return (leftVal as number) + (rightVal as number);
}

function safeObjectAssign(target: unknown, ...sources: unknown[]): Record<string, unknown> {
  if (target === null || target === undefined || typeof target !== 'object') {
    throw new CodeModeSandboxError(
      'Object.assign target must be a mutable plain object in Code Mode sandbox.',
      'ISOLATE_MUTATION_FORBIDDEN'
    );
  }
  const proto = NATIVE_OBJECT_GET_PROTOTYPE_OF(target);
  if (proto !== NATIVE_OBJECT_PROTOTYPE && proto !== null) {
    throw new CodeModeSandboxError(
      'Object.assign target must be a plain object in Code Mode sandbox.',
      'ISOLATE_MUTATION_FORBIDDEN'
    );
  }
  if (NATIVE_OBJECT_IS_FROZEN(target) || !NATIVE_OBJECT_IS_EXTENSIBLE(target)) {
    throw new CodeModeSandboxError(
      'Object.assign target is frozen or non-extensible in Code Mode sandbox.',
      'ISOLATE_MUTATION_FORBIDDEN'
    );
  }

  const out = target as Record<string, unknown>;
  for (let i = 0; i < sources.length; i += 1) {
    const source = sources[i];
    if (source === null || source === undefined || typeof source !== 'object') {
      continue;
    }
    const keys = NATIVE_OBJECT_KEYS(source);
    for (let k = 0; k < keys.length; k += 1) {
      const key = keys[k]!;
      if (FORBIDDEN_PROPERTIES.has(key)) {
        continue;
      }
      out[key] = (source as Record<string, unknown>)[key];
    }
  }
  return out;
}

function safeObjectFromEntries(entries: unknown): Record<string, unknown> {
  if (
    entries === null ||
    entries === undefined ||
    typeof (entries as Iterable<unknown>)[Symbol.iterator] !== 'function'
  ) {
    throw new CodeModeSandboxError('TypeError: Object.fromEntries requires an iterable.');
  }
  const out: Record<string, unknown> = {};
  let count = 0;
  for (const entry of entries as Iterable<unknown>) {
    count += 1;
    assertCollectionLength(count, 'Object.fromEntries');
    if (entry === null || entry === undefined || typeof entry !== 'object') {
      throw new CodeModeSandboxError('TypeError: Iterator value is not an entry object.');
    }
    const pair = entry as readonly [unknown, unknown];
    const key = NATIVE_STRING(pair[0]);
    if (!FORBIDDEN_PROPERTIES.has(key)) {
      out[key] = pair[1];
    }
  }
  return out;
}

function safeArrayFrom(
  arrayLike: unknown,
  mapFn?: (value: unknown, index: number) => unknown,
  thisArg?: unknown
): unknown[] {
  if (arrayLike === null || arrayLike === undefined) {
    throw new CodeModeSandboxError('TypeError: Cannot convert undefined or null to object.');
  }
  if (mapFn !== undefined && typeof mapFn !== 'function') {
    throw new CodeModeSandboxError('TypeError: Array.from mapFn must be a function.');
  }

  let items: unknown[];
  const iteratorMethod = (arrayLike as Record<symbol, unknown>)[Symbol.iterator];
  if (typeof iteratorMethod === 'function') {
    items = collectBoundedIterable(arrayLike as Iterable<unknown>, 'Array.from');
  } else {
    const rawLen = NATIVE_NUMBER((arrayLike as { length?: unknown }).length);
    const len = NATIVE_NUMBER_IS_NAN(rawLen) || rawLen <= 0 ? 0 : Math.floor(rawLen);
    assertCollectionLength(len, 'Array.from');
    items = [];
    const record = arrayLike as Record<number, unknown>;
    for (let i = 0; i < len; i += 1) {
      items.push(record[i]);
    }
  }

  if (!mapFn) {
    return items;
  }
  const mapped: unknown[] = [];
  for (let i = 0; i < items.length; i += 1) {
    mapped.push(mapFn.call(thisArg, items[i], i));
  }
  return mapped;
}

function safeArrayOf(...items: unknown[]): unknown[] {
  assertCollectionLength(items.length, 'Array.of');
  return items;
}

function safeJsonStringify(
  value: unknown,
  replacer?: (this: unknown, key: string, value: unknown) => unknown,
  space?: string | number
): string | undefined {
  const out = NATIVE_JSON_STRINGIFY(value, replacer as never, space);
  if (typeof out === 'string') {
    assertStringLength(out.length, 'JSON.stringify');
  }
  return out;
}

const SAFE_MATH = NATIVE_OBJECT_FREEZE(
  (() => {
    const bag: Record<string, unknown> = Object.create(null);
    for (const key of Object.getOwnPropertyNames(Math)) {
      bag[key] = (Math as unknown as Record<string, unknown>)[key];
    }
    return bag;
  })()
);

const SAFE_NUMBER = (() => {
  function SafeNumber(value?: unknown): number {
    return arguments.length === 0 ? 0 : NATIVE_NUMBER(value);
  }
  Object.assign(SafeNumber, {
    isFinite: NATIVE_NUMBER_IS_FINITE,
    isInteger: NATIVE_NUMBER_IS_INTEGER,
    isNaN: NATIVE_NUMBER_IS_NAN,
    isSafeInteger: NATIVE_NUMBER_IS_SAFE_INTEGER,
    parseFloat: NATIVE_NUMBER_PARSE_FLOAT,
    parseInt: NATIVE_NUMBER_PARSE_INT,
    EPSILON: Number.EPSILON,
    MAX_SAFE_INTEGER: Number.MAX_SAFE_INTEGER,
    MIN_SAFE_INTEGER: Number.MIN_SAFE_INTEGER,
    MAX_VALUE: Number.MAX_VALUE,
    MIN_VALUE: Number.MIN_VALUE,
    NaN: Number.NaN,
    NEGATIVE_INFINITY: Number.NEGATIVE_INFINITY,
    POSITIVE_INFINITY: Number.POSITIVE_INFINITY,
  });
  return NATIVE_OBJECT_FREEZE(SafeNumber);
})();

const SAFE_STRING = (() => {
  function SafeString(value?: unknown): string {
    return arguments.length === 0 ? '' : NATIVE_STRING(value);
  }
  Object.assign(SafeString, {
    fromCharCode: NATIVE_STRING_FROM_CHAR_CODE,
    fromCodePoint: NATIVE_STRING_FROM_CODE_POINT,
  });
  return NATIVE_OBJECT_FREEZE(SafeString);
})();

const SAFE_BOOLEAN = (() => {
  function SafeBoolean(value?: unknown): boolean {
    return NATIVE_BOOLEAN(value);
  }
  return NATIVE_OBJECT_FREEZE(SafeBoolean);
})();

const SAFE_DATE = (() => {
  function SafeDate(): string {
    return NATIVE_DATE();
  }
  Object.assign(SafeDate, {
    now: NATIVE_DATE_NOW,
    parse: NATIVE_DATE_PARSE,
    UTC: NATIVE_DATE_UTC,
  });
  return NATIVE_OBJECT_FREEZE(SafeDate);
})();

const SAFE_ERROR = (() => {
  function SafeError(message?: unknown): Error {
    return message === undefined ? new NATIVE_ERROR() : new NATIVE_ERROR(NATIVE_STRING(message));
  }
  return NATIVE_OBJECT_FREEZE(SafeError);
})();

const SAFE_URL = (() => {
  function SafeURL(): never {
    throw new CodeModeSandboxError(
      "TypeError: Class constructor URL cannot be invoked without 'new'."
    );
  }
  if (typeof NATIVE_URL.canParse === 'function') {
    Object.assign(SafeURL, { canParse: NATIVE_URL.canParse.bind(NATIVE_URL) });
  }
  return NATIVE_OBJECT_FREEZE(SafeURL);
})();

const SAFE_URL_SEARCH_PARAMS = (() => {
  function SafeURLSearchParams(): never {
    throw new CodeModeSandboxError(
      "TypeError: Class constructor URLSearchParams cannot be invoked without 'new'."
    );
  }
  return NATIVE_OBJECT_FREEZE(SafeURLSearchParams);
})();

const SAFE_MAP = (() => {
  function SafeMap(): never {
    throw new CodeModeSandboxError("TypeError: Constructor Map requires 'new'.");
  }
  return NATIVE_OBJECT_FREEZE(SafeMap);
})();

const SAFE_SET = (() => {
  function SafeSet(): never {
    throw new CodeModeSandboxError("TypeError: Constructor Set requires 'new'.");
  }
  return NATIVE_OBJECT_FREEZE(SafeSet);
})();

const SAFE_PROMISE = NATIVE_OBJECT_FREEZE({
  all: NATIVE_PROMISE_ALL,
  allSettled: NATIVE_PROMISE_ALL_SETTLED,
  race: NATIVE_PROMISE_RACE,
  resolve: NATIVE_PROMISE_RESOLVE,
  reject: NATIVE_PROMISE_REJECT,
});

const SAFE_OBJECT = NATIVE_OBJECT_FREEZE({
  keys: NATIVE_OBJECT_KEYS,
  values: NATIVE_OBJECT_VALUES,
  entries: NATIVE_OBJECT_ENTRIES,
  fromEntries: safeObjectFromEntries,
  assign: safeObjectAssign,
  freeze: NATIVE_OBJECT_FREEZE,
});

const SAFE_ARRAY = NATIVE_OBJECT_FREEZE({
  isArray: NATIVE_ARRAY_IS_ARRAY,
  from: safeArrayFrom,
  of: safeArrayOf,
});

const SAFE_JSON = NATIVE_OBJECT_FREEZE({
  parse: NATIVE_JSON_PARSE,
  stringify: safeJsonStringify,
});

const SAFE_CONSTRUCTOR_MAP = new Map<unknown, new (...args: unknown[]) => unknown>([
  [SAFE_ERROR, NATIVE_ERROR as unknown as new (...args: unknown[]) => unknown],
  [SAFE_DATE, NATIVE_DATE as unknown as new (...args: unknown[]) => unknown],
  [SAFE_URL, NATIVE_URL as unknown as new (...args: unknown[]) => unknown],
  [
    SAFE_URL_SEARCH_PARAMS,
    NATIVE_URL_SEARCH_PARAMS as unknown as new (...args: unknown[]) => unknown,
  ],
  [SAFE_MAP, NATIVE_MAP as unknown as new (...args: unknown[]) => unknown],
  [SAFE_SET, NATIVE_SET as unknown as new (...args: unknown[]) => unknown],
]);

const BASE_SAFE_BUILTINS: Readonly<Record<string, unknown>> = NATIVE_OBJECT_FREEZE({
  Promise: SAFE_PROMISE,
  Object: SAFE_OBJECT,
  Array: SAFE_ARRAY,
  JSON: SAFE_JSON,
  Math: SAFE_MATH,
  Number: SAFE_NUMBER,
  String: SAFE_STRING,
  Boolean: SAFE_BOOLEAN,
  Date: SAFE_DATE,
  Error: SAFE_ERROR,
  URL: SAFE_URL,
  URLSearchParams: SAFE_URL_SEARCH_PARAMS,
  Map: SAFE_MAP,
  Set: SAFE_SET,
  encodeURIComponent: NATIVE_ENCODE_URI_COMPONENT,
  decodeURIComponent: NATIVE_DECODE_URI_COMPONENT,
  parseInt: NATIVE_NUMBER_PARSE_INT,
  parseFloat: NATIVE_NUMBER_PARSE_FLOAT,
  isNaN: NATIVE_NUMBER_IS_NAN,
  isFinite: NATIVE_NUMBER_IS_FINITE,
});

function assertSafePropertyName(key: unknown): string | number | symbol {
  const str = NATIVE_STRING(key);
  if (FORBIDDEN_PROPERTIES.has(str)) {
    throw new CodeModeSandboxError(
      `Property access to "${str}" is forbidden in Code Mode sandbox.`,
      'FORBIDDEN_PROPERTY'
    );
  }
  return typeof key === 'number' || typeof key === 'symbol' ? key : str;
}

function readSafeProperty(target: unknown, key: unknown): unknown {
  if (target === null || target === undefined) {
    throw new Error(
      `TypeError: Cannot read properties of ${NATIVE_STRING(target)} (reading '${NATIVE_STRING(key)}').`
    );
  }
  const safeKey = assertSafePropertyName(key);
  return (target as Record<string | number | symbol, unknown>)[safeKey];
}

function writeSafeProperty(target: unknown, key: unknown, value: unknown): unknown {
  if (target === null || target === undefined || typeof target !== 'object') {
    throw new CodeModeSandboxError(
      `TypeError: Cannot set properties of ${NATIVE_STRING(target)}.`,
      'ISOLATE_MUTATION_FORBIDDEN'
    );
  }
  if (NATIVE_OBJECT_IS_FROZEN(target)) {
    throw new CodeModeSandboxError(
      `TypeError: Cannot assign to read only property '${NATIVE_STRING(key)}' of frozen object.`,
      'ISOLATE_MUTATION_FORBIDDEN'
    );
  }
  const safeKey = assertSafePropertyName(key);
  (target as Record<string | number | symbol, unknown>)[safeKey] = value;
  return value;
}

function createSafeGlobals(bindings: Record<string, unknown>): Env {
  const root = new Env(null);
  for (const [key, value] of NATIVE_OBJECT_ENTRIES(BASE_SAFE_BUILTINS)) {
    root.declare(key, value, true);
  }
  for (const [key, value] of NATIVE_OBJECT_ENTRIES(bindings)) {
    root.declare(key, value, true);
  }
  return root;
}

class Evaluator {
  private steps = 0;
  private callDepth = 0;

  constructor(private readonly maxSteps = MAX_EXECUTION_STEPS) {}

  private tick(): void {
    this.steps += 1;
    if (this.steps > this.maxSteps) {
      throw new CodeModeSandboxError(
        'Code Mode sandbox exceeded maximum execution step limit.',
        'MAX_EXECUTION_STEPS_EXCEEDED'
      );
    }
  }

  evalProgram(stmts: readonly Stmt[], env: Env): Promise<unknown> {
    try {
      const outcome = this.evalStmtList(stmts, env, true);
      const finalize = (value: unknown): unknown => {
        if (value instanceof ReturnSignal) {
          return value.value;
        }
        if (value === BREAK_SIGNAL || value === CONTINUE_SIGNAL) {
          throw new Error('Illegal break or continue statement.');
        }
        if (
          stmts.length === 1 &&
          stmts[0]?.type === 'ExprStmt' &&
          stmts[0].expression.type === 'ArrowFnExpr' &&
          stmts[0].expression.params.length === 0 &&
          typeof value === 'function'
        ) {
          return (value as () => unknown)();
        }
        return value;
      };
      if (outcome instanceof PendingEval) {
        return outcome.promise.then(finalize);
      }
      return Promise.resolve(finalize(outcome));
    } catch (err) {
      return Promise.reject(err);
    }
  }

  private evalStmtList(stmts: readonly Stmt[], env: Env, captureLastExpr: boolean): EvalStep {
    let lastValue: unknown = undefined;
    const runAt = (idx: number): EvalStep => {
      while (idx < stmts.length) {
        const stmt = stmts[idx]!;
        idx += 1;
        const result = this.evalStmt(stmt, env);
        if (result instanceof PendingEval) {
          return new PendingEval(
            result.promise.then((resolved) => {
              if (
                resolved instanceof ReturnSignal ||
                resolved === BREAK_SIGNAL ||
                resolved === CONTINUE_SIGNAL
              ) {
                return resolved;
              }
              if (captureLastExpr && stmt.type === 'ExprStmt') {
                lastValue = resolved;
              }
              return unwrapPending(runAt(idx));
            })
          );
        }
        if (
          result instanceof ReturnSignal ||
          result === BREAK_SIGNAL ||
          result === CONTINUE_SIGNAL
        ) {
          return result;
        }
        if (captureLastExpr && stmt.type === 'ExprStmt') {
          lastValue = result;
        }
      }
      return lastValue;
    };
    return runAt(0);
  }

  private bindPattern(pattern: Pattern, value: unknown, env: Env, constant: boolean): EvalStep {
    this.tick();
    switch (pattern.type) {
      case 'IdentPattern':
        env.declare(pattern.name, value, constant);
        return undefined;

      case 'DefaultPattern':
        if (value === undefined) {
          return thenEval(this.evalExpr(pattern.defaultValue, env), (fallback) =>
            this.bindPattern(pattern.target, fallback, env, constant)
          );
        }
        return this.bindPattern(pattern.target, value, env, constant);

      case 'ArrayPattern': {
        if (
          value === null ||
          value === undefined ||
          typeof (value as Iterable<unknown>)[Symbol.iterator] !== 'function'
        ) {
          throw new Error('TypeError: Value is not iterable in array destructuring.');
        }
        const items = collectBoundedIterable(value as Iterable<unknown>, 'Array destructuring');
        const bindAt = (idx: number): EvalStep => {
          while (idx < pattern.elements.length) {
            const elem = pattern.elements[idx];
            const item = items[idx];
            idx += 1;
            if (!elem) continue;
            const step = this.bindPattern(elem, item, env, constant);
            if (step instanceof PendingEval) {
              return new PendingEval(step.promise.then(() => unwrapPending(bindAt(idx))));
            }
          }
          if (pattern.rest) {
            env.declare(pattern.rest, items.slice(pattern.elements.length), constant);
          }
          return undefined;
        };
        return bindAt(0);
      }

      case 'ObjectPattern': {
        if (value === null || value === undefined || typeof value !== 'object') {
          throw new Error('TypeError: Cannot destructure non-object value.');
        }
        const usedKeys = new Set<string>();
        const bindAt = (idx: number): EvalStep => {
          while (idx < pattern.properties.length) {
            const prop = pattern.properties[idx]!;
            idx += 1;
            usedKeys.add(prop.key);
            const rawVal = readSafeProperty(value, prop.key);
            const resolvedStep =
              rawVal === undefined && prop.defaultValue
                ? this.evalExpr(prop.defaultValue, env)
                : rawVal;
            const step = thenEval(resolvedStep, (finalVal) =>
              this.bindPattern(prop.target, finalVal, env, constant)
            );
            if (step instanceof PendingEval) {
              return new PendingEval(step.promise.then(() => unwrapPending(bindAt(idx))));
            }
          }
          if (pattern.rest) {
            const restObj: Record<string, unknown> = {};
            for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
              if (!usedKeys.has(k) && !FORBIDDEN_PROPERTIES.has(k)) {
                restObj[k] = v;
              }
            }
            env.declare(pattern.rest, restObj, constant);
          }
          return undefined;
        };
        return bindAt(0);
      }
    }
  }

  private evalStmt(stmt: Stmt, env: Env): EvalStep {
    this.tick();
    switch (stmt.type) {
      case 'EmptyStmt':
        return undefined;

      case 'BlockStmt':
        return this.evalStmtList(stmt.body, new Env(env), false);

      case 'VarDecl': {
        const constant = stmt.kind === 'const';
        const runDecl = (idx: number): EvalStep => {
          while (idx < stmt.declarators.length) {
            const decl = stmt.declarators[idx]!;
            idx += 1;
            const initStep = decl.init ? this.evalExpr(decl.init, env) : undefined;
            const bound = thenEval(initStep, (val) =>
              this.bindPattern(decl.pattern, val, env, constant)
            );
            if (bound instanceof PendingEval) {
              return new PendingEval(bound.promise.then(() => unwrapPending(runDecl(idx))));
            }
          }
          return undefined;
        };
        return runDecl(0);
      }

      case 'ReturnStmt':
        if (!stmt.argument) return new ReturnSignal(undefined);
        return thenEval(this.evalExpr(stmt.argument, env), (val) => new ReturnSignal(val));

      case 'IfStmt':
        return thenEval(this.evalExpr(stmt.test, env), (cond) => {
          if (cond) return this.evalStmt(stmt.consequent, env);
          if (stmt.alternate) return this.evalStmt(stmt.alternate, env);
          return undefined;
        });

      case 'ForOfStmt':
        return thenEval(this.evalExpr(stmt.iterable, env), (iterVal) => {
          if (
            iterVal === null ||
            iterVal === undefined ||
            typeof (iterVal as Iterable<unknown>)[Symbol.iterator] !== 'function'
          ) {
            throw new Error('TypeError: Target of for...of is not iterable.');
          }
          const items = collectBoundedIterable(iterVal as Iterable<unknown>, 'for...of loop');
          const constant = stmt.kind === 'const';
          const loopAt = (idx: number): EvalStep => {
            while (idx < items.length) {
              this.tick();
              const iterEnv = new Env(env);
              const item = items[idx];
              idx += 1;
              const step = thenEval(this.bindPattern(stmt.pattern, item, iterEnv, constant), () =>
                this.evalStmt(stmt.body, iterEnv)
              );
              if (step instanceof PendingEval) {
                return new PendingEval(
                  step.promise.then((res) => {
                    if (res instanceof ReturnSignal) return res;
                    if (res === BREAK_SIGNAL) return undefined;
                    return unwrapPending(loopAt(idx));
                  })
                );
              }
              if (step instanceof ReturnSignal) return step;
              if (step === BREAK_SIGNAL) return undefined;
            }
            return undefined;
          };
          return loopAt(0);
        });

      case 'ForStmt': {
        const loopEnv = new Env(env);
        const runLoop = (): EvalStep => {
          while (true) {
            this.tick();
            const testStep = stmt.test ? this.evalExpr(stmt.test, loopEnv) : true;
            if (testStep instanceof PendingEval) {
              return new PendingEval(
                testStep.promise.then((cond) => {
                  if (!cond) return undefined;
                  return unwrapPending(
                    thenEval(this.evalStmt(stmt.body, loopEnv), (bodyRes) => {
                      if (bodyRes instanceof ReturnSignal) return bodyRes;
                      if (bodyRes === BREAK_SIGNAL) return undefined;
                      const upd = stmt.update ? this.evalExpr(stmt.update, loopEnv) : undefined;
                      return thenEval(upd, () => runLoop());
                    })
                  );
                })
              );
            }
            if (!testStep) return undefined;
            const bodyStep = this.evalStmt(stmt.body, loopEnv);
            if (bodyStep instanceof PendingEval) {
              return new PendingEval(
                bodyStep.promise.then((bodyRes) => {
                  if (bodyRes instanceof ReturnSignal) return bodyRes;
                  if (bodyRes === BREAK_SIGNAL) return undefined;
                  const upd = stmt.update ? this.evalExpr(stmt.update, loopEnv) : undefined;
                  return unwrapPending(thenEval(upd, () => runLoop()));
                })
              );
            }
            if (bodyStep instanceof ReturnSignal) return bodyStep;
            if (bodyStep === BREAK_SIGNAL) return undefined;
            if (stmt.update) {
              const updStep = this.evalExpr(stmt.update, loopEnv);
              if (updStep instanceof PendingEval) {
                return new PendingEval(updStep.promise.then(() => unwrapPending(runLoop())));
              }
            }
          }
        };
        return stmt.init ? thenEval(this.evalStmt(stmt.init, loopEnv), () => runLoop()) : runLoop();
      }

      case 'WhileStmt': {
        const runWhile = (): EvalStep => {
          while (true) {
            this.tick();
            const condStep = this.evalExpr(stmt.test, env);
            if (condStep instanceof PendingEval) {
              return new PendingEval(
                condStep.promise.then((cond) => {
                  if (!cond) return undefined;
                  return unwrapPending(
                    thenEval(this.evalStmt(stmt.body, env), (res) => {
                      if (res instanceof ReturnSignal) return res;
                      if (res === BREAK_SIGNAL) return undefined;
                      return runWhile();
                    })
                  );
                })
              );
            }
            if (!condStep) return undefined;
            const bodyStep = this.evalStmt(stmt.body, env);
            if (bodyStep instanceof PendingEval) {
              return new PendingEval(
                bodyStep.promise.then((res) => {
                  if (res instanceof ReturnSignal) return res;
                  if (res === BREAK_SIGNAL) return undefined;
                  return unwrapPending(runWhile());
                })
              );
            }
            if (bodyStep instanceof ReturnSignal) return bodyStep;
            if (bodyStep === BREAK_SIGNAL) return undefined;
          }
        };
        return runWhile();
      }

      case 'BreakStmt':
        return BREAK_SIGNAL;

      case 'ContinueStmt':
        return CONTINUE_SIGNAL;

      case 'ThrowStmt':
        return thenEval(this.evalExpr(stmt.argument, env), (val) => {
          throw val;
        });

      case 'TryStmt': {
        const runFinally = (outcome: EvalStep, thrown?: { readonly err: unknown }): EvalStep => {
          if (!stmt.finallyBlock) {
            if (thrown) throw thrown.err;
            return outcome;
          }
          return thenEval(this.evalStmtList(stmt.finallyBlock, new Env(env), false), (finRes) => {
            if (
              finRes instanceof ReturnSignal ||
              finRes === BREAK_SIGNAL ||
              finRes === CONTINUE_SIGNAL
            ) {
              return finRes;
            }
            if (thrown) throw thrown.err;
            return outcome;
          });
        };

        const handleErr = (err: unknown): EvalStep => {
          if (!stmt.catchBlock) {
            return runFinally(undefined, { err });
          }
          const catchEnv = new Env(env);
          if (stmt.catchParam) {
            catchEnv.declare(stmt.catchParam, err, false);
          }
          try {
            const catchStep = this.evalStmtList(stmt.catchBlock, catchEnv, false);
            if (catchStep instanceof PendingEval) {
              return new PendingEval(
                catchStep.promise.then(
                  (res) => unwrapPending(runFinally(res)),
                  (catchErr) => unwrapPending(runFinally(undefined, { err: catchErr }))
                )
              );
            }
            return runFinally(catchStep);
          } catch (catchErr) {
            return runFinally(undefined, { err: catchErr });
          }
        };

        try {
          const tryStep = this.evalStmtList(stmt.block, new Env(env), false);
          if (tryStep instanceof PendingEval) {
            return new PendingEval(
              tryStep.promise.then(
                (res) => unwrapPending(runFinally(res)),
                (err) => unwrapPending(handleErr(err))
              )
            );
          }
          return runFinally(tryStep);
        } catch (err) {
          return handleErr(err);
        }
      }

      case 'ExprStmt':
        return this.evalExpr(stmt.expression, env);
    }
  }

  private evalArgList(entries: readonly ArrayElemEntry[], env: Env): EvalStep {
    const out: unknown[] = [];
    const runAt = (idx: number): EvalStep => {
      while (idx < entries.length) {
        const entry = entries[idx]!;
        idx += 1;
        const valStep =
          entry.kind === 'spread'
            ? this.evalExpr(entry.argument, env)
            : this.evalExpr(entry.value, env);
        const push = (val: unknown) => {
          if (entry.kind === 'spread') {
            if (
              val === null ||
              val === undefined ||
              typeof (val as Iterable<unknown>)[Symbol.iterator] !== 'function'
            ) {
              throw new Error('TypeError: Spread argument is not iterable.');
            }
            for (const item of val as Iterable<unknown>) {
              if (out.length >= MAX_COLLECTION_LENGTH) {
                assertCollectionLength(out.length + 1, 'Spread expression');
              }
              out.push(item);
            }
          } else {
            if (out.length >= MAX_COLLECTION_LENGTH) {
              assertCollectionLength(out.length + 1, 'Array or argument list');
            }
            out.push(val);
          }
        };
        if (valStep instanceof PendingEval) {
          return new PendingEval(
            valStep.promise.then((resolved) => {
              push(resolved);
              return unwrapPending(runAt(idx));
            })
          );
        }
        push(valStep);
      }
      return out;
    };
    return runAt(0);
  }

  private createArrowClosure(
    node: Extract<Expr, { readonly type: 'ArrowFnExpr' }>,
    closureEnv: Env
  ): (...args: unknown[]) => unknown {
    const invokeBody = (callArgs: unknown[]): EvalStep => {
      this.callDepth += 1;
      if (this.callDepth > MAX_CALL_DEPTH) {
        this.callDepth -= 1;
        throw new CodeModeSandboxError(
          `Code Mode sandbox exceeded maximum call depth of ${MAX_CALL_DEPTH}.`,
          'MAX_CALL_DEPTH_EXCEEDED'
        );
      }

      const fnEnv = new Env(closureEnv);
      const bindParams = (idx: number): EvalStep => {
        while (idx < node.params.length) {
          const param = node.params[idx]!;
          const argVal = callArgs[idx];
          idx += 1;
          const step = this.bindPattern(param, argVal, fnEnv, false);
          if (step instanceof PendingEval) {
            return new PendingEval(step.promise.then(() => unwrapPending(bindParams(idx))));
          }
        }
        if (node.restParam) {
          fnEnv.declare(node.restParam, callArgs.slice(node.params.length), false);
        }
        if (Array.isArray(node.body)) {
          return thenEval(this.evalStmtList(node.body, fnEnv, false), (res) => {
            if (res instanceof ReturnSignal) return res.value;
            return undefined;
          });
        }
        return this.evalExpr(node.body as Expr, fnEnv);
      };

      try {
        const result = bindParams(0);
        if (result instanceof PendingEval) {
          return new PendingEval(
            result.promise.finally(() => {
              this.callDepth -= 1;
            })
          );
        }
        this.callDepth -= 1;
        return result;
      } catch (err) {
        this.callDepth -= 1;
        throw err;
      }
    };

    if (node.isAsync) {
      return (...callArgs: unknown[]) => {
        try {
          const res = invokeBody(callArgs);
          return res instanceof PendingEval ? res.promise : Promise.resolve(res);
        } catch (err) {
          return Promise.reject(err);
        }
      };
    }

    return (...callArgs: unknown[]) => {
      const res = invokeBody(callArgs);
      if (res instanceof PendingEval) {
        throw new Error('SyntaxError: await is only valid inside async functions.');
      }
      return res;
    };
  }

  private evalExpr(expr: Expr, env: Env): EvalStep {
    this.tick();
    switch (expr.type) {
      case 'Literal':
        return expr.value;

      case 'Identifier':
        return env.get(expr.name);

      case 'TemplateLiteral': {
        let out = expr.quasis[0] ?? '';
        assertStringLength(out.length, 'Template literal');
        const runAt = (idx: number): EvalStep => {
          while (idx < expr.expressions.length) {
            const sub = this.evalExpr(expr.expressions[idx]!, env);
            const quasi = expr.quasis[idx + 1] ?? '';
            idx += 1;
            if (sub instanceof PendingEval) {
              return new PendingEval(
                sub.promise.then((val) => {
                  const piece = NATIVE_STRING(val);
                  assertStringLength(out.length + piece.length + quasi.length, 'Template literal');
                  out += piece + quasi;
                  return unwrapPending(runAt(idx));
                })
              );
            }
            const piece = NATIVE_STRING(sub);
            assertStringLength(out.length + piece.length + quasi.length, 'Template literal');
            out += piece + quasi;
          }
          return out;
        };
        return runAt(0);
      }

      case 'ArrayExpr':
        return this.evalArgList(expr.elements, env);

      case 'ObjectExpr': {
        const obj: Record<string, unknown> = {};
        const runAt = (idx: number): EvalStep => {
          while (idx < expr.properties.length) {
            const prop = expr.properties[idx]!;
            idx += 1;
            if (prop.kind === 'spread') {
              const step = thenEval(this.evalExpr(prop.argument, env), (src) => {
                if (src !== null && src !== undefined && typeof src === 'object') {
                  for (const [k, v] of Object.entries(src as Record<string, unknown>)) {
                    if (!FORBIDDEN_PROPERTIES.has(k)) {
                      obj[k] = v;
                    }
                  }
                }
                return undefined;
              });
              if (step instanceof PendingEval) {
                return new PendingEval(step.promise.then(() => unwrapPending(runAt(idx))));
              }
            } else {
              const step = thenEval(this.evalExpr(prop.key, env), (keyVal) =>
                thenEval(this.evalExpr(prop.value, env), (val) => {
                  const safeKey = assertSafePropertyName(keyVal);
                  obj[String(safeKey)] = val;
                  return undefined;
                })
              );
              if (step instanceof PendingEval) {
                return new PendingEval(step.promise.then(() => unwrapPending(runAt(idx))));
              }
            }
          }
          return obj;
        };
        return runAt(0);
      }

      case 'ArrowFnExpr':
        return this.createArrowClosure(expr, env);

      case 'AwaitExpr': {
        const argStep = this.evalExpr(expr.argument, env);
        if (argStep instanceof PendingEval) {
          return new PendingEval(argStep.promise.then((val) => Promise.resolve(val)));
        }
        return new PendingEval(Promise.resolve(argStep));
      }

      case 'UnaryExpr': {
        if (expr.operator === 'typeof' && expr.argument.type === 'Identifier') {
          try {
            return typeof env.get(expr.argument.name);
          } catch {
            return 'undefined';
          }
        }
        return thenEval(this.evalExpr(expr.argument, env), (val) => {
          switch (expr.operator) {
            case '!':
              return !val;
            case '-':
              return -Number(val);
            case '+':
              return +Number(val);
            case 'typeof':
              return typeof val;
            case 'void':
              return undefined;
          }
        });
      }

      case 'BinaryExpr':
        return thenEval(this.evalExpr(expr.left, env), (leftVal) =>
          thenEval(this.evalExpr(expr.right, env), (rightVal) => {
            switch (expr.operator) {
              case '+':
                return safeAdd(leftVal, rightVal);
              case '-':
                return Number(leftVal) - Number(rightVal);
              case '*':
                return Number(leftVal) * Number(rightVal);
              case '/':
                return Number(leftVal) / Number(rightVal);
              case '%':
                return Number(leftVal) % Number(rightVal);
              case '===':
                return leftVal === rightVal;
              case '!==':
                return leftVal !== rightVal;
              case '==':
                return leftVal == rightVal;
              case '!=':
                return leftVal != rightVal;
              case '<':
                return (leftVal as number) < (rightVal as number);
              case '<=':
                return (leftVal as number) <= (rightVal as number);
              case '>':
                return (leftVal as number) > (rightVal as number);
              case '>=':
                return (leftVal as number) >= (rightVal as number);
              case 'in': {
                if (rightVal === null || rightVal === undefined || typeof rightVal !== 'object') {
                  throw new Error('TypeError: Cannot use "in" operator on non-object.');
                }
                const safeKey = assertSafePropertyName(leftVal);
                return safeKey in (rightVal as Record<string, unknown>);
              }
              default:
                throw new Error(`Unsupported binary operator "${expr.operator}".`);
            }
          })
        );

      case 'LogicalExpr':
        return thenEval(this.evalExpr(expr.left, env), (leftVal) => {
          if (expr.operator === '&&') return leftVal ? this.evalExpr(expr.right, env) : leftVal;
          if (expr.operator === '||') return leftVal ? leftVal : this.evalExpr(expr.right, env);
          return leftVal !== null && leftVal !== undefined
            ? leftVal
            : this.evalExpr(expr.right, env);
        });

      case 'ConditionalExpr':
        return thenEval(this.evalExpr(expr.test, env), (cond) =>
          cond ? this.evalExpr(expr.consequent, env) : this.evalExpr(expr.alternate, env)
        );

      case 'AssignExpr':
        return thenEval(this.evalExpr(expr.right, env), (rhs) => {
          const applyOp = (cur: unknown) => {
            if (expr.operator === '=') return rhs;
            if (expr.operator === '+=') return safeAdd(cur, rhs);
            return Number(cur) - Number(rhs);
          };
          if (expr.left.type === 'Identifier') {
            const nextVal = expr.operator === '=' ? rhs : applyOp(env.get(expr.left.name));
            return env.assign(expr.left.name, nextVal);
          }
          if (expr.left.type === 'MemberExpr') {
            const targetExpr = expr.left;
            return thenEval(this.evalExpr(targetExpr.object, env), (obj) =>
              thenEval(this.evalExpr(targetExpr.property, env), (key) => {
                const nextVal = expr.operator === '=' ? rhs : applyOp(readSafeProperty(obj, key));
                return writeSafeProperty(obj, key, nextVal);
              })
            );
          }
          throw new Error('Invalid assignment target in Code Mode snippet.');
        });

      case 'MemberExpr':
        return thenEval(this.evalExpr(expr.object, env), (obj) => {
          if (expr.optional && (obj === null || obj === undefined)) {
            return undefined;
          }
          return thenEval(this.evalExpr(expr.property, env), (key) => readSafeProperty(obj, key));
        });

      case 'CallExpr': {
        if (expr.callee.type === 'MemberExpr') {
          const memberCallee = expr.callee;
          return thenEval(this.evalExpr(memberCallee.object, env), (receiver) => {
            if (
              (memberCallee.optional || expr.optional) &&
              (receiver === null || receiver === undefined)
            ) {
              return undefined;
            }
            return thenEval(this.evalExpr(memberCallee.property, env), (propKey) => {
              const fn = readSafeProperty(receiver, propKey);
              if (expr.optional && (fn === null || fn === undefined)) {
                return undefined;
              }
              if (typeof fn !== 'function') {
                throw new Error(`TypeError: "${String(propKey)}" is not a function.`);
              }
              if (isForbiddenNativeFunction(fn as (...a: unknown[]) => unknown)) {
                throw new Error(
                  'Direct Function/eval invocation is forbidden in Code Mode sandbox.'
                );
              }
              return thenEval(this.evalArgList(expr.args, env), (args) => {
                const callArgs = args as unknown[];
                guardBoundedNativeCall(fn, receiver, callArgs);
                const result = (fn as (...a: unknown[]) => unknown).apply(receiver, callArgs);
                if (typeof result === 'string' && result.length > MAX_STRING_LENGTH) {
                  assertStringLength(result.length, 'Method result');
                } else if (NATIVE_ARRAY_IS_ARRAY(result) && result.length > MAX_COLLECTION_LENGTH) {
                  assertCollectionLength(result.length, 'Method result');
                }
                return result;
              });
            });
          });
        }

        return thenEval(this.evalExpr(expr.callee, env), (fn) => {
          if (expr.optional && (fn === null || fn === undefined)) {
            return undefined;
          }
          if (typeof fn !== 'function') {
            throw new Error('TypeError: Callee is not a function.');
          }
          if (isForbiddenNativeFunction(fn as (...a: unknown[]) => unknown)) {
            throw new Error('Direct Function/eval invocation is forbidden in Code Mode sandbox.');
          }
          return thenEval(this.evalArgList(expr.args, env), (args) =>
            (fn as (...a: unknown[]) => unknown)(...(args as unknown[]))
          );
        });
      }

      case 'NewExpr':
        return thenEval(this.evalExpr(expr.callee, env), (ctor) => {
          const nativeCtor = SAFE_CONSTRUCTOR_MAP.get(ctor);
          if (!nativeCtor) {
            throw new CodeModeSandboxError('Constructor is not allowed in Code Mode sandbox.');
          }
          return thenEval(this.evalArgList(expr.args, env), (args) => {
            const ctorArgs = args as unknown[];
            if (
              (nativeCtor === (NATIVE_MAP as unknown) || nativeCtor === (NATIVE_SET as unknown)) &&
              ctorArgs[0] !== undefined &&
              ctorArgs[0] !== null &&
              typeof (ctorArgs[0] as Iterable<unknown>)[Symbol.iterator] === 'function'
            ) {
              const bounded = collectBoundedIterable(
                ctorArgs[0] as Iterable<unknown>,
                nativeCtor === (NATIVE_MAP as unknown) ? 'new Map' : 'new Set'
              );
              return NATIVE_REFLECT_CONSTRUCT(nativeCtor, [bounded]);
            }
            return NATIVE_REFLECT_CONSTRUCT(nativeCtor, ctorArgs);
          });
        });
    }
  }
}

const AST_CACHE = new Map<string, readonly Stmt[]>();

function parseCodeModeProgram(code: string): readonly Stmt[] {
  const cached = AST_CACHE.get(code);
  if (cached !== undefined) {
    AST_CACHE.delete(code);
    AST_CACHE.set(code, cached);
    return cached;
  }

  const tokens = tokenize(code);
  const parser = new Parser(tokens);
  const program = parser.parseProgram();

  if (code.length <= AST_CACHE_MAX_SOURCE_CHARS) {
    if (AST_CACHE.size >= AST_CACHE_MAX_ENTRIES) {
      const oldestKey = AST_CACHE.keys().next().value;
      if (oldestKey !== undefined) {
        AST_CACHE.delete(oldestKey);
      }
    }
    AST_CACHE.set(code, program);
  }
  return program;
}

export async function evaluateCodeModeSnippet(input: {
  readonly code: string;
  readonly bindings: Record<string, unknown>;
  readonly maxSteps?: number;
}): Promise<unknown> {
  const program = parseCodeModeProgram(input.code);
  const env = createSafeGlobals(input.bindings);
  const evaluator = new Evaluator(input.maxSteps ?? MAX_EXECUTION_STEPS);
  return evaluator.evalProgram(program, env);
}
