import { Decimal } from "decimal.js";

const ExactDecimal = Decimal.clone({
  precision: 34,
  rounding: Decimal.ROUND_HALF_UP,
});

type ExactDecimalInstance = InstanceType<typeof ExactDecimal>;

type Token =
  | { kind: "number"; value: string; pos: number }
  | { kind: "ident"; value: string; pos: number }
  | { kind: "string"; value: string; pos: number }
  | { kind: "op"; value: "+" | "-" | "*" | "/"; pos: number }
  | { kind: "lparen"; pos: number }
  | { kind: "rparen"; pos: number }
  | { kind: "comma"; pos: number }
  | { kind: "eof"; pos: number };

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_DAY = 86_400_000;
const MAX_TOKENS = 2048;
const MAX_DEPTH = 64;

function parseIsoDateUtcMs(raw: string): number {
  const match = ISO_DATE_RE.exec(raw.trim());
  if (!match) {
    throw new Error(`Invalid ISO date "${raw}" (expected YYYY-MM-DD).`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    throw new Error(`Invalid ISO calendar date "${raw}".`);
  }
  const ms = Date.UTC(year, month - 1, day);
  const dt = new Date(ms);
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    throw new Error(`Invalid ISO calendar date "${raw}".`);
  }
  return ms;
}

function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;

  while (i < input.length) {
    if (tokens.length > MAX_TOKENS) {
      throw new Error("Formula exceeds maximum token limit.");
    }
    const ch = input[i]!;
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      i++;
      continue;
    }
    if (ch === "(") {
      tokens.push({ kind: "lparen", pos: i++ });
      continue;
    }
    if (ch === ")") {
      tokens.push({ kind: "rparen", pos: i++ });
      continue;
    }
    if (ch === ",") {
      tokens.push({ kind: "comma", pos: i++ });
      continue;
    }
    if (ch === "+" || ch === "-" || ch === "*" || ch === "/") {
      tokens.push({ kind: "op", value: ch, pos: i++ });
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      const start = i++;
      let value = "";
      while (i < input.length && input[i] !== quote) {
        value += input[i++];
      }
      if (i >= input.length || input[i] !== quote) {
        throw new Error(`Unterminated string literal at position ${start}.`);
      }
      i++;
      tokens.push({ kind: "string", value, pos: start });
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === "." && i + 1 < input.length && /[0-9]/.test(input[i + 1]!))) {
      const start = i;
      let seenDot = false;
      while (i < input.length) {
        const cur = input[i]!;
        if (/[0-9]/.test(cur)) {
          i++;
        } else if (cur === "." && !seenDot) {
          seenDot = true;
          i++;
        } else {
          break;
        }
      }
      if (i < input.length && (input[i] === "e" || input[i] === "E")) {
        const expPos = i;
        i++;
        if (i < input.length && (input[i] === "+" || input[i] === "-")) {
          i++;
        }
        const digitsStart = i;
        while (i < input.length && /[0-9]/.test(input[i]!)) {
          i++;
        }
        if (i === digitsStart) {
          throw new Error(`Malformed exponent in numeric literal at position ${expPos}.`);
        }
      }
      // Reject immediately adjacent identifier characters (e.g. `123abc` or `0x10`)
      if (i < input.length && /[A-Za-z_.]/.test(input[i]!)) {
        throw new Error(`Malformed numeric literal at position ${start}.`);
      }
      tokens.push({ kind: "number", value: input.slice(start, i), pos: start });
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      const start = i++;
      while (i < input.length && /[A-Za-z0-9_.]/.test(input[i]!)) {
        i++;
      }
      tokens.push({ kind: "ident", value: input.slice(start, i), pos: start });
      continue;
    }

    throw new Error(`Unexpected character "${ch}" at position ${i}.`);
  }

  tokens.push({ kind: "eof", pos: input.length });
  return tokens;
}

function parseFiniteDecimal(raw: string, context: string): ExactDecimalInstance {
  const trimmed = raw.trim();
  if (!/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed)) {
    throw new Error(`Invalid numeric value "${raw}" for ${context}.`);
  }
  const d = new ExactDecimal(trimmed);
  if (!d.isFinite()) {
    throw new Error(`Non-finite numeric value "${raw}" for ${context}.`);
  }
  return d;
}

function ensureFinite(d: ExactDecimalInstance, context: string): ExactDecimalInstance {
  if (!d.isFinite()) {
    throw new Error(`Non-finite result in ${context}.`);
  }
  return d;
}

function lookupSymbol(symbols: Record<string, string>, name: string): string {
  if (!Object.prototype.hasOwnProperty.call(symbols, name)) {
    throw new Error(`Unbound symbol "${name}".`);
  }
  const val = symbols[name];
  if (val === undefined) {
    throw new Error(`Unbound symbol "${name}".`);
  }
  return val;
}

function bindingPower(op: "+" | "-" | "*" | "/"): [number, number] {
  if (op === "+" || op === "-") return [10, 11];
  return [20, 21];
}

function formatDecimal(d: ExactDecimalInstance): string {
  ensureFinite(d, "output");
  if (d.isZero()) return "0";
  return d.isInteger() ? d.toFixed(0) : d.toFixed();
}

/**
 * Safe hand-written Pratt expression evaluator backed by decimal.js (precision 34, ROUND_HALF_UP).
 * Zero eval, zero Function, zero prototype/object property traversal.
 */
export function evaluateFormula(
  formula: string,
  symbols: Record<string, string> = {},
): string {
  if (typeof formula !== "string" || formula.trim().length === 0) {
    throw new Error("Formula must be a non-empty string.");
  }

  const tokens = tokenize(formula);
  let cursor = 0;
  let depth = 0;

  function peek(): Token {
    return tokens[cursor] ?? { kind: "eof", pos: formula.length };
  }

  function consume(): Token {
    const tok = peek();
    if (tok.kind !== "eof") {
      cursor++;
    }
    return tok;
  }

  function parseDateArg(fnName: string): number {
    const tok = consume();
    if (tok.kind === "string") {
      return parseIsoDateUtcMs(tok.value);
    }
    if (tok.kind === "ident") {
      const symVal = lookupSymbol(symbols, tok.value);
      return parseIsoDateUtcMs(symVal);
    }
    throw new Error(
      `${fnName}() expects an ISO date string or symbol referencing YYYY-MM-DD at position ${tok.pos}.`,
    );
  }

  function parseCall(name: string): ExactDecimalInstance {
    if (name === "days_between") {
      const startMs = parseDateArg("days_between");
      const comma = consume();
      if (comma.kind !== "comma") {
        throw new Error(`days_between() expects exactly 2 arguments (missing comma at ${comma.pos}).`);
      }
      const endMs = parseDateArg("days_between");
      const close = consume();
      if (close.kind !== "rparen") {
        throw new Error(`days_between() expects exactly 2 arguments (expected ')' at ${close.pos}).`);
      }
      const days = (endMs - startMs) / MS_PER_DAY;
      return ensureFinite(new ExactDecimal(days), "days_between");
    }

    const args: ExactDecimalInstance[] = [];
    if (peek().kind !== "rparen") {
      while (true) {
        args.push(parseExpr(0));
        if (peek().kind === "comma") {
          consume();
          continue;
        }
        break;
      }
    }
    const close = consume();
    if (close.kind !== "rparen") {
      throw new Error(`Expected ')' closing call to ${name}() at position ${close.pos}.`);
    }

    if (name === "min") {
      if (args.length === 0) {
        throw new Error("min() requires at least 1 argument.");
      }
      return ensureFinite(ExactDecimal.min(...args), "min");
    }

    if (name === "max") {
      if (args.length === 0) {
        throw new Error("max() requires at least 1 argument.");
      }
      return ensureFinite(ExactDecimal.max(...args), "max");
    }

    if (name === "round") {
      if (args.length !== 2 || !args[0] || !args[1]) {
        throw new Error("round() requires exactly 2 arguments: round(x, dp).");
      }
      const dpDec = args[1];
      if (!dpDec.isInteger()) {
        throw new Error(`round() decimal places must be an integer, got "${dpDec.toString()}".`);
      }
      const dp = dpDec.toNumber();
      if (!Number.isInteger(dp) || dp < 0 || dp > 12) {
        throw new Error(`round() decimal places must be between 0 and 12, got ${dp}.`);
      }
      return ensureFinite(
        args[0].toDecimalPlaces(dp, ExactDecimal.ROUND_HALF_UP),
        "round",
      );
    }

    throw new Error(`Unknown function "${name}".`);
  }

  function parsePrefix(): ExactDecimalInstance {
    if (++depth > MAX_DEPTH) {
      throw new Error("Formula exceeds maximum nesting depth.");
    }
    try {
      const tok = consume();
      if (tok.kind === "number") {
        return parseFiniteDecimal(tok.value, `literal at ${tok.pos}`);
      }
      if (tok.kind === "op" && tok.value === "-") {
        return ensureFinite(parseExpr(30).neg(), "unary negation");
      }
      if (tok.kind === "lparen") {
        const inner = parseExpr(0);
        const close = consume();
        if (close.kind !== "rparen") {
          throw new Error(`Missing closing ')' at position ${close.pos}.`);
        }
        return inner;
      }
      if (tok.kind === "ident") {
        if (peek().kind === "lparen") {
          consume();
          return parseCall(tok.value);
        }
        const raw = lookupSymbol(symbols, tok.value);
        return parseFiniteDecimal(raw, `symbol "${tok.value}"`);
      }
      throw new Error(`Unexpected token "${tok.kind}" at position ${tok.pos}.`);
    } finally {
      depth--;
    }
  }

  function parseExpr(minBp: number): ExactDecimalInstance {
    let lhs = parsePrefix();

    while (true) {
      const tok = peek();
      if (tok.kind !== "op") {
        break;
      }
      const [lBp, rBp] = bindingPower(tok.value);
      if (lBp < minBp) {
        break;
      }
      consume();
      const rhs = parseExpr(rBp);
      switch (tok.value) {
        case "+":
          lhs = ensureFinite(lhs.plus(rhs), "addition");
          break;
        case "-":
          lhs = ensureFinite(lhs.minus(rhs), "subtraction");
          break;
        case "*":
          lhs = ensureFinite(lhs.times(rhs), "multiplication");
          break;
        case "/":
          if (rhs.isZero()) {
            throw new Error("Division by zero.");
          }
          lhs = ensureFinite(lhs.div(rhs), "division");
          break;
      }
    }

    return lhs;
  }

  const result = parseExpr(0);
  const trailing = peek();
  if (trailing.kind !== "eof") {
    throw new Error(`Unexpected trailing token "${trailing.kind}" at position ${trailing.pos}.`);
  }

  return formatDecimal(result);
}
