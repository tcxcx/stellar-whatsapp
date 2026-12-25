const MAX_EXECUTION_STEPS = 20_000;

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

  constructor(private readonly tokens: readonly Token[]) {}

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
      base = { type: 'ArrayPattern', elements, ...(rest ? { rest } : {}) };
    } else if (this.matchPunct('{')) {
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
      base = { type: 'ObjectPattern', properties, ...(rest ? { rest } : {}) };
    } else {
      base = { type: 'IdentPattern', name: this.expectIdent() };
    }

    if (allowDefault && this.matchPunct('=')) {
      return { type: 'DefaultPattern', target: base, defaultValue: this.parseExpr() };
    }
    return base;
  }

  private parseExpr(): Expr {
    return this.parseAssignmentOrArrow();
  }

  private tryParseArrowFunction(): Expr | null {
    const saved = this.index;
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
      } catch {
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
      const right = this.parseAssignmentOrArrow();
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
      return { type: 'AwaitExpr', argument: this.parseUnary() };
    }
    if (this.matchKeyword('typeof')) {
      return { type: 'UnaryExpr', operator: 'typeof', argument: this.parseUnary() };
    }
    if (this.matchKeyword('void')) {
      return { type: 'UnaryExpr', operator: 'void', argument: this.parseUnary() };
    }
    const tok = this.peek();
    if (tok.kind === 'punct' && (tok.value === '!' || tok.value === '-' || tok.value === '+')) {
      this.next();
      return { type: 'UnaryExpr', operator: tok.value, argument: this.parseUnary() };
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

const SAFE_CONSTRUCTORS = new Set<unknown>([Error, Date, URL, URLSearchParams, Map, Set]);

function assertSafePropertyName(key: unknown): string | number | symbol {
  const str = String(key);
  if (FORBIDDEN_PROPERTIES.has(str)) {
    throw new Error(`Property access to "${str}" is forbidden in Code Mode sandbox.`);
  }
  return typeof key === 'number' || typeof key === 'symbol' ? key : str;
}

function readSafeProperty(target: unknown, key: unknown): unknown {
  if (target === null || target === undefined) {
    throw new Error(
      `TypeError: Cannot read properties of ${String(target)} (reading '${String(key)}').`
    );
  }
  const safeKey = assertSafePropertyName(key);
  return (target as Record<string | number | symbol, unknown>)[safeKey];
}

function writeSafeProperty(target: unknown, key: unknown, value: unknown): unknown {
  if (target === null || target === undefined || typeof target !== 'object') {
    throw new Error(`TypeError: Cannot set properties of ${String(target)}.`);
  }
  const safeKey = assertSafePropertyName(key);
  (target as Record<string | number | symbol, unknown>)[safeKey] = value;
  return value;
}

function createSafeGlobals(bindings: Record<string, unknown>): Env {
  const root = new Env(null);
  const builtins: Record<string, unknown> = {
    Promise: Object.freeze({
      all: Promise.all.bind(Promise),
      allSettled: Promise.allSettled.bind(Promise),
      race: Promise.race.bind(Promise),
      resolve: Promise.resolve.bind(Promise),
      reject: Promise.reject.bind(Promise),
    }),
    Object: Object.freeze({
      keys: Object.keys,
      values: Object.values,
      entries: Object.entries,
      fromEntries: Object.fromEntries,
      assign: Object.assign,
      freeze: Object.freeze,
    }),
    Array: Object.freeze({
      isArray: Array.isArray,
      from: Array.from,
      of: Array.of,
    }),
    JSON: Object.freeze({
      parse: JSON.parse,
      stringify: JSON.stringify,
    }),
    Math,
    Number,
    String,
    Boolean,
    Date,
    Error,
    URL,
    URLSearchParams,
    Map,
    Set,
    encodeURIComponent,
    decodeURIComponent,
    parseInt: Number.parseInt,
    parseFloat: Number.parseFloat,
    isNaN: Number.isNaN,
    isFinite: Number.isFinite,
    ...bindings,
  };
  for (const [key, value] of Object.entries(builtins)) {
    root.declare(key, value, true);
  }
  return root;
}

class Evaluator {
  private steps = 0;

  constructor(private readonly maxSteps = MAX_EXECUTION_STEPS) {}

  private tick(): void {
    this.steps += 1;
    if (this.steps > this.maxSteps) {
      throw new Error('Code Mode sandbox exceeded maximum execution step limit.');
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
        const items = Array.from(value as Iterable<unknown>);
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
          const items = Array.from(iterVal as Iterable<unknown>);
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
              out.push(item);
            }
          } else {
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
      return bindParams(0);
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
        const runAt = (idx: number): EvalStep => {
          while (idx < expr.expressions.length) {
            const sub = this.evalExpr(expr.expressions[idx]!, env);
            const quasi = expr.quasis[idx + 1] ?? '';
            idx += 1;
            if (sub instanceof PendingEval) {
              return new PendingEval(
                sub.promise.then((val) => {
                  out += String(val) + quasi;
                  return unwrapPending(runAt(idx));
                })
              );
            }
            out += String(sub) + quasi;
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
                return (leftVal as number) + (rightVal as number);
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
            if (expr.operator === '+=') return (cur as number) + (rhs as number);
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
              return thenEval(this.evalArgList(expr.args, env), (args) =>
                (fn as (...a: unknown[]) => unknown).apply(receiver, args as unknown[])
              );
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
          if (typeof ctor !== 'function' || !SAFE_CONSTRUCTORS.has(ctor)) {
            throw new Error('Constructor is not allowed in Code Mode sandbox.');
          }
          return thenEval(this.evalArgList(expr.args, env), (args) =>
            Reflect.construct(ctor as new (...a: unknown[]) => unknown, args as unknown[])
          );
        });
    }
  }
}

export async function evaluateCodeModeSnippet(input: {
  readonly code: string;
  readonly bindings: Record<string, unknown>;
  readonly maxSteps?: number;
}): Promise<unknown> {
  const tokens = tokenize(input.code);
  const parser = new Parser(tokens);
  const program = parser.parseProgram();
  const env = createSafeGlobals(input.bindings);
  const evaluator = new Evaluator(input.maxSteps ?? MAX_EXECUTION_STEPS);
  return evaluator.evalProgram(program, env);
}
