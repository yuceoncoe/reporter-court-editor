/**
 * Generic GDScript PhotoPrint preview renderer for the browser.
 * Parses `enum PhotoSubject` from a Clue script and interprets static
 * drawing routines from a PhotoPrint script onto an HTML5 2D canvas
 * without eval/new Function and without any hardcoded scene data.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  root.PhotoPreview = api;
})(typeof globalThis !== "undefined" ? globalThis : window, () => {
  "use strict";

  const MAX_STEPS = 50000;

  function clamp01(v) {
    return v < 0 ? 0 : v > 1 ? 1 : v;
  }

  function makeVec2(x, y) {
    return { __type: "Vector2", x: Number(x) || 0, y: Number(y) || 0 };
  }

  function makeRect2(x, y, w, h) {
    return {
      __type: "Rect2",
      position: makeVec2(x, y),
      size: makeVec2(w, h),
    };
  }

  function makeColor(r, g, b, a = 1) {
    return {
      __type: "Color",
      r: Number(r) || 0,
      g: Number(g) || 0,
      b: Number(b) || 0,
      a: Number(a),
    };
  }

  function cloneValue(val) {
    if (!val || typeof val !== "object") return val;
    if (val.__type === "Vector2") return makeVec2(val.x, val.y);
    if (val.__type === "Rect2") {
      return {
        __type: "Rect2",
        position: makeVec2(val.position.x, val.position.y),
        size: makeVec2(val.size.x, val.size.y),
      };
    }
    if (val.__type === "Color") return makeColor(val.r, val.g, val.b, val.a);
    return val;
  }

  function colorToCss(c) {
    if (!c || c.__type !== "Color") return "rgba(0,0,0,1)";
    const r = Math.round(clamp01(c.r) * 255);
    const g = Math.round(clamp01(c.g) * 255);
    const b = Math.round(clamp01(c.b) * 255);
    const a = clamp01(c.a);
    return `rgba(${r},${g},${b},${a})`;
  }

  // ---------------------------------------------------------------------------
  // 1. Parse enum PhotoSubject from clue script
  // ---------------------------------------------------------------------------
  function stripLineComment(line) {
    let inQuote = null;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (inQuote) {
        if (ch === "\\" && i + 1 < line.length) {
          i++;
        } else if (ch === inQuote) {
          inQuote = null;
        }
      } else {
        if (ch === '"' || ch === "'") {
          inQuote = ch;
        } else if (ch === "#") {
          return line.slice(0, i);
        }
      }
    }
    return line;
  }

  function parsePhotoSubjectEnum(clueGdSource) {
    const byName = {};
    const byValue = {};
    if (!clueGdSource || typeof clueGdSource !== "string") {
      return { byName, byValue };
    }
    const match = /\benum\s+PhotoSubject\s*\{([\s\S]*?)\}/.exec(clueGdSource);
    if (!match) return { byName, byValue };

    const cleaned = match[1]
      .split(/\r?\n/)
      .map((line) => stripLineComment(line))
      .join("\n");

    let nextVal = 0;
    for (const rawEntry of cleaned.split(/[,\n]/)) {
      const entry = rawEntry.trim();
      if (!entry) continue;
      const m = /^([A-Za-z_][A-Za-z0-9_]*)(?:\s*=\s*(-?\d+))?$/.exec(entry);
      if (!m) continue;
      const name = m[1];
      const val = m[2] !== undefined ? parseInt(m[2], 10) : nextVal;
      byName[name] = val;
      byValue[val] = name;
      nextVal = val + 1;
    }
    return { byName, byValue };
  }

  // ---------------------------------------------------------------------------
  // 2. Preprocessor & Tokenizer
  // ---------------------------------------------------------------------------
  function countIndent(line) {
    let spaces = 0;
    for (let i = 0; i < line.length; i++) {
      if (line[i] === " ") spaces++;
      else if (line[i] === "\t") spaces += 4;
      else break;
    }
    return spaces;
  }

  function bracketDelta(text) {
    let delta = 0;
    let inQuote = null;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (inQuote) {
        if (ch === "\\" && i + 1 < text.length) i++;
        else if (ch === inQuote) inQuote = null;
      } else if (ch === '"' || ch === "'") {
        inQuote = ch;
      } else if (ch === "(" || ch === "[" || ch === "{") {
        delta++;
      } else if (ch === ")" || ch === "]" || ch === "}") {
        delta--;
      }
    }
    return delta;
  }

  function preprocessLines(source) {
    const rawLines = String(source || "").replace(/\r\n/g, "\n").split("\n");
    const logical = [];
    let current = null;
    let depth = 0;

    for (const raw of rawLines) {
      const noComment = stripLineComment(raw);
      const trimmed = noComment.trim();
      if (!trimmed) continue;

      if (current !== null && depth > 0) {
        current.text += " " + trimmed;
        depth += bracketDelta(trimmed);
        if (depth < 0) depth = 0;
        continue;
      }

      const indent = countIndent(noComment);
      let text = trimmed;
      let explicitContinue = false;
      if (text.endsWith("\\")) {
        text = text.slice(0, -1).trimEnd();
        explicitContinue = true;
      }
      current = { indent, text };
      logical.push(current);
      depth = bracketDelta(text);
      if (explicitContinue && depth === 0) depth = 1;
    }
    return logical;
  }

  const TWO_CHAR_OPS = new Set([":=", "==", "!=", "<=", ">=", "+=", "-=", "*=", "/=", "->", "&&", "||"]);
  const KEYWORDS = new Set([
    "const",
    "var",
    "func",
    "static",
    "if",
    "elif",
    "else",
    "for",
    "in",
    "match",
    "return",
    "break",
    "continue",
    "pass",
    "and",
    "or",
    "not",
    "as",
    "true",
    "false",
    "null",
  ]);

  function tokenize(text) {
    const tokens = [];
    let i = 0;
    const n = text.length;

    while (i < n) {
      const ch = text[i];
      if (ch === " " || ch === "\t") {
        i++;
        continue;
      }

      // StringName &"..."
      if (ch === "&" && (text[i + 1] === '"' || text[i + 1] === "'")) {
        i++;
        const q = text[i++];
        let val = "";
        while (i < n && text[i] !== q) {
          if (text[i] === "\\" && i + 1 < n) {
            const nxt = text[i + 1];
            val += nxt === "n" ? "\n" : nxt === "t" ? "\t" : nxt;
            i += 2;
          } else {
            val += text[i++];
          }
        }
        i++;
        tokens.push({ type: "string", value: val });
        continue;
      }

      // String literal
      if (ch === '"' || ch === "'") {
        const q = ch;
        i++;
        let val = "";
        while (i < n && text[i] !== q) {
          if (text[i] === "\\" && i + 1 < n) {
            const nxt = text[i + 1];
            val += nxt === "n" ? "\n" : nxt === "t" ? "\t" : nxt;
            i += 2;
          } else {
            val += text[i++];
          }
        }
        i++;
        tokens.push({ type: "string", value: val });
        continue;
      }

      // Number literal
      if (/[0-9]/.test(ch)) {
        const rest = text.slice(i);
        const m = /^(?:0x[0-9a-fA-F]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(rest);
        if (m) {
          tokens.push({ type: "number", value: Number(m[0]) });
          i += m[0].length;
          continue;
        }
      }

      // Two-char operator
      const two = text.slice(i, i + 2);
      if (TWO_CHAR_OPS.has(two)) {
        tokens.push({ type: "op", value: two });
        i += 2;
        continue;
      }

      // Identifier / keyword
      if (/[A-Za-z_]/.test(ch)) {
        const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(i));
        const word = m[0];
        if (word === "true") tokens.push({ type: "bool", value: true });
        else if (word === "false") tokens.push({ type: "bool", value: false });
        else if (word === "null") tokens.push({ type: "null", value: null });
        else if (KEYWORDS.has(word)) tokens.push({ type: "kw", value: word });
        else tokens.push({ type: "ident", value: word });
        i += word.length;
        continue;
      }

      // Single-char punctuation / operator
      tokens.push({ type: "op", value: ch });
      i++;
    }

    tokens.push({ type: "eof", value: "" });
    return tokens;
  }

  // ---------------------------------------------------------------------------
  // 3. Expression Parser
  // ---------------------------------------------------------------------------
  class TokenStream {
    constructor(tokens) {
      this.tokens = tokens;
      this.pos = 0;
    }

    peek(offset = 0) {
      return this.tokens[this.pos + offset] || { type: "eof", value: "" };
    }

    next() {
      const t = this.peek();
      if (t.type !== "eof") this.pos++;
      return t;
    }

    isOp(op) {
      const t = this.peek();
      return t.type === "op" && t.value === op;
    }

    isKw(kw) {
      const t = this.peek();
      return t.type === "kw" && t.value === kw;
    }

    matchOp(op) {
      if (this.isOp(op)) {
        this.pos++;
        return true;
      }
      return false;
    }

    matchKw(kw) {
      if (this.isKw(kw)) {
        this.pos++;
        return true;
      }
      return false;
    }

    expectOp(op) {
      if (!this.matchOp(op)) {
        throw new Error(`Expected '${op}' near '${this.peek().value}'`);
      }
    }

    expectKw(kw) {
      if (!this.matchKw(kw)) {
        throw new Error(`Expected '${kw}' near '${this.peek().value}'`);
      }
    }
  }

  function skipTypeAnnotation(ts) {
    // Handles `Type`, `Array[Type]`, `Clue.PhotoSubject`
    if (ts.peek().type !== "ident") return;
    ts.next();
    while (ts.matchOp(".")) {
      if (ts.peek().type === "ident") ts.next();
    }
    if (ts.matchOp("[")) {
      let depth = 1;
      while (depth > 0 && ts.peek().type !== "eof") {
        const t = ts.next();
        if (t.type === "op" && t.value === "[") depth++;
        else if (t.type === "op" && t.value === "]") depth--;
      }
    }
  }

  function parseParamList(ts) {
    ts.expectOp("(");
    const params = [];
    while (!ts.isOp(")") && ts.peek().type !== "eof") {
      const nameTok = ts.next();
      if (nameTok.type !== "ident" && nameTok.type !== "kw") {
        throw new Error(`Invalid parameter name '${nameTok.value}'`);
      }
      if (ts.matchOp(":")) {
        skipTypeAnnotation(ts);
      }
      let defaultExpr = null;
      if (ts.matchOp("=")) {
        defaultExpr = parseExpr(ts);
      }
      params.push({ name: nameTok.value, defaultExpr });
      if (!ts.matchOp(",")) break;
    }
    ts.expectOp(")");
    if (ts.matchOp("->")) {
      skipTypeAnnotation(ts);
    }
    return params;
  }

  function parseExpr(ts) {
    return parseTernary(ts);
  }

  function parseTernary(ts) {
    const expr = parseOr(ts);
    if (ts.matchKw("if")) {
      const cond = parseOr(ts);
      ts.expectKw("else");
      const alt = parseTernary(ts);
      return { type: "Ternary", cond, cons: expr, alt };
    }
    return expr;
  }

  function parseOr(ts) {
    let left = parseAnd(ts);
    while (ts.matchKw("or") || ts.matchOp("||")) {
      const right = parseAnd(ts);
      left = { type: "Logical", op: "or", left, right };
    }
    return left;
  }

  function parseAnd(ts) {
    let left = parseNot(ts);
    while (ts.matchKw("and") || ts.matchOp("&&")) {
      const right = parseNot(ts);
      left = { type: "Logical", op: "and", left, right };
    }
    return left;
  }

  function parseNot(ts) {
    if (ts.matchKw("not") || ts.matchOp("!")) {
      return { type: "Unary", op: "not", arg: parseNot(ts) };
    }
    return parseComparison(ts);
  }

  function parseComparison(ts) {
    let left = parseAdd(ts);
    while (
      ts.isOp("==") ||
      ts.isOp("!=") ||
      ts.isOp("<") ||
      ts.isOp("<=") ||
      ts.isOp(">") ||
      ts.isOp(">=")
    ) {
      const op = ts.next().value;
      const right = parseAdd(ts);
      left = { type: "Binary", op, left, right };
    }
    return left;
  }

  function parseAdd(ts) {
    let left = parseMul(ts);
    while (ts.isOp("+") || ts.isOp("-")) {
      const op = ts.next().value;
      const right = parseMul(ts);
      left = { type: "Binary", op, left, right };
    }
    return left;
  }

  function parseMul(ts) {
    let left = parseUnary(ts);
    while (ts.isOp("*") || ts.isOp("/") || ts.isOp("%")) {
      const op = ts.next().value;
      const right = parseUnary(ts);
      left = { type: "Binary", op, left, right };
    }
    return left;
  }

  function parseUnary(ts) {
    if (ts.isOp("-") || ts.isOp("+")) {
      const op = ts.next().value;
      return { type: "Unary", op, arg: parseUnary(ts) };
    }
    return parseAs(ts);
  }

  function parseAs(ts) {
    const expr = parsePostfix(ts);
    while (ts.matchKw("as")) {
      skipTypeAnnotation(ts);
    }
    return expr;
  }

  function parseArgList(ts) {
    const args = [];
    ts.expectOp("(");
    while (!ts.isOp(")") && ts.peek().type !== "eof") {
      args.push(parseExpr(ts));
      if (!ts.matchOp(",")) break;
    }
    ts.expectOp(")");
    return args;
  }

  function parsePostfix(ts) {
    let node = parsePrimary(ts);
    while (true) {
      if (ts.matchOp(".")) {
        const propTok = ts.next();
        if (propTok.type !== "ident" && propTok.type !== "kw") {
          throw new Error(`Expected property name after '.' near '${propTok.value}'`);
        }
        if (ts.isOp("(")) {
          const args = parseArgList(ts);
          node = { type: "MethodCall", object: node, method: propTok.value, args };
        } else {
          node = { type: "Member", object: node, prop: propTok.value };
        }
      } else if (ts.isOp("(")) {
        const args = parseArgList(ts);
        node = { type: "Call", callee: node, args };
      } else if (ts.matchOp("[")) {
        const index = parseExpr(ts);
        ts.expectOp("]");
        node = { type: "Index", object: node, index };
      } else {
        break;
      }
    }
    return node;
  }

  function parsePrimary(ts) {
    const tok = ts.peek();
    if (tok.type === "number" || tok.type === "string" || tok.type === "bool" || tok.type === "null") {
      ts.next();
      return { type: "Literal", value: tok.value };
    }
    if (tok.type === "ident") {
      ts.next();
      return { type: "Ident", name: tok.value };
    }
    if (ts.matchOp("(")) {
      const expr = parseExpr(ts);
      ts.expectOp(")");
      return expr;
    }
    if (ts.matchOp("[")) {
      const items = [];
      while (!ts.isOp("]") && ts.peek().type !== "eof") {
        items.push(parseExpr(ts));
        if (!ts.matchOp(",")) break;
      }
      ts.expectOp("]");
      return { type: "Array", items };
    }
    throw new Error(`Unexpected token '${tok.value}' (${tok.type})`);
  }

  function parseExprString(str) {
    const ts = new TokenStream(tokenize(str));
    return parseExpr(ts);
  }

  // ---------------------------------------------------------------------------
  // 4. Statement & Block Parser
  // ---------------------------------------------------------------------------
  function parseBlock(lines, cursor, minIndent) {
    const stmts = [];
    if (cursor.i >= lines.length || lines[cursor.i].indent < minIndent) {
      return stmts;
    }
    const blockIndent = lines[cursor.i].indent;

    while (cursor.i < lines.length) {
      const line = lines[cursor.i];
      if (line.indent < blockIndent) break;
      if (line.indent > blockIndent) {
        // Unexpected extra indentation: skip safely
        cursor.i++;
        continue;
      }

      const ts = new TokenStream(tokenize(line.text));

      // pass / break / continue
      if (ts.matchKw("pass")) {
        cursor.i++;
        continue;
      }
      if (ts.matchKw("break")) {
        cursor.i++;
        stmts.push({ type: "Break" });
        continue;
      }
      if (ts.matchKw("continue")) {
        cursor.i++;
        stmts.push({ type: "Continue" });
        continue;
      }

      // return [expr]
      if (ts.matchKw("return")) {
        const value = ts.peek().type === "eof" ? null : parseExpr(ts);
        cursor.i++;
        stmts.push({ type: "Return", value });
        continue;
      }

      // var declaration (including inline `var p := func(...):`)
      if (ts.matchKw("var")) {
        const nameTok = ts.next();
        if (nameTok.type !== "ident") {
          throw new Error(`Expected variable name after 'var', got '${nameTok.value}'`);
        }
        if (ts.matchOp(":") && !ts.isOp("=")) {
          skipTypeAnnotation(ts);
        }
        let init = null;
        if (ts.matchOp(":=") || ts.matchOp("=")) {
          if (ts.matchKw("func")) {
            const params = parseParamList(ts);
            ts.expectOp(":");
            cursor.i++;
            const body = parseBlock(lines, cursor, blockIndent + 1);
            stmts.push({
              type: "VarDecl",
              name: nameTok.value,
              init: { type: "Lambda", params, body },
            });
            continue;
          }
          init = parseExpr(ts);
        }
        cursor.i++;
        stmts.push({ type: "VarDecl", name: nameTok.value, init });
        continue;
      }

      // for var [: Type] in expr:
      if (ts.matchKw("for")) {
        const varTok = ts.next();
        if (ts.matchOp(":")) {
          skipTypeAnnotation(ts);
        }
        ts.expectKw("in");
        const iterable = parseExpr(ts);
        ts.expectOp(":");
        cursor.i++;
        const body = parseBlock(lines, cursor, blockIndent + 1);
        stmts.push({ type: "For", varName: varTok.value, iterable, body });
        continue;
      }

      // if / elif / else
      if (ts.matchKw("if")) {
        const branches = [];
        const cond = parseExpr(ts);
        ts.expectOp(":");
        cursor.i++;
        branches.push({ cond, body: parseBlock(lines, cursor, blockIndent + 1) });

        let elseBody = [];
        while (cursor.i < lines.length && lines[cursor.i].indent === blockIndent) {
          const nxtTs = new TokenStream(tokenize(lines[cursor.i].text));
          if (nxtTs.matchKw("elif")) {
            const elifCond = parseExpr(nxtTs);
            nxtTs.expectOp(":");
            cursor.i++;
            branches.push({ cond: elifCond, body: parseBlock(lines, cursor, blockIndent + 1) });
          } else if (nxtTs.matchKw("else")) {
            nxtTs.expectOp(":");
            cursor.i++;
            elseBody = parseBlock(lines, cursor, blockIndent + 1);
            break;
          } else {
            break;
          }
        }
        stmts.push({ type: "If", branches, elseBody });
        continue;
      }

      // match expr:
      if (ts.matchKw("match")) {
        const subject = parseExpr(ts);
        ts.expectOp(":");
        cursor.i++;
        const arms = [];
        if (cursor.i < lines.length && lines[cursor.i].indent > blockIndent) {
          const armIndent = lines[cursor.i].indent;
          while (cursor.i < lines.length && lines[cursor.i].indent >= armIndent) {
            if (lines[cursor.i].indent > armIndent) {
              cursor.i++;
              continue;
            }
            const armTs = new TokenStream(tokenize(lines[cursor.i].text));
            const patterns = [];
            let isWildcard = false;
            while (!armTs.isOp(":") && armTs.peek().type !== "eof") {
              if (armTs.peek().type === "ident" && armTs.peek().value === "_") {
                armTs.next();
                isWildcard = true;
              } else {
                patterns.push(parseExpr(armTs));
              }
              if (!armTs.matchOp(",")) break;
            }
            armTs.expectOp(":");
            cursor.i++;
            const armBody = parseBlock(lines, cursor, armIndent + 1);
            arms.push({ isWildcard, patterns, body: armBody });
          }
        }
        stmts.push({ type: "Match", subject, arms });
        continue;
      }

      // Assignment (`lhs = rhs`, `lhs += rhs`, ...) or expression statement
      const lhs = parseExpr(ts);
      if (
        ts.isOp("=") ||
        ts.isOp("+=") ||
        ts.isOp("-=") ||
        ts.isOp("*=") ||
        ts.isOp("/=")
      ) {
        const op = ts.next().value;
        const rhs = parseExpr(ts);
        cursor.i++;
        stmts.push({ type: "Assign", op, target: lhs, value: rhs });
      } else {
        cursor.i++;
        stmts.push({ type: "ExprStmt", expr: lhs });
      }
    }

    return stmts;
  }

  function parseScript(source) {
    const lines = preprocessLines(source);
    const consts = [];
    const funcs = new Map();
    const cursor = { i: 0 };

    while (cursor.i < lines.length) {
      const line = lines[cursor.i];
      if (line.indent !== 0) {
        cursor.i++;
        continue;
      }

      const ts = new TokenStream(tokenize(line.text));

      if (ts.matchKw("const")) {
        const nameTok = ts.next();
        if (ts.matchOp(":") && !ts.isOp("=")) {
          skipTypeAnnotation(ts);
        }
        if (ts.matchOp(":=") || ts.matchOp("=")) {
          try {
            consts.push({ name: nameTok.value, expr: parseExpr(ts) });
          } catch {
            // Skip constants referencing runtime-only symbols
          }
        }
        cursor.i++;
        continue;
      }

      const isStatic = ts.matchKw("static");
      if (ts.matchKw("func")) {
        const nameTok = ts.next();
        let fnDef = null;
        try {
          const params = parseParamList(ts);
          ts.expectOp(":");
          cursor.i++;
          const body = parseBlock(lines, cursor, 1);
          fnDef = { name: nameTok.value, isStatic, params, body };
        } catch {
          // Advance past skipped function body
          cursor.i++;
          while (cursor.i < lines.length && lines[cursor.i].indent > 0) {
            cursor.i++;
          }
        }
        if (fnDef) funcs.set(fnDef.name, fnDef);
        continue;
      }

      cursor.i++;
    }

    return { consts, funcs };
  }

  // ---------------------------------------------------------------------------
  // 5. Interpreter & Godot Runtime Types
  // ---------------------------------------------------------------------------
  const SIGNAL_RETURN = 1;
  const SIGNAL_BREAK = 2;
  const SIGNAL_CONTINUE = 3;

  function createGlobalBuiltins(enumByName) {
    const env = new Map();

    const Vector2Ns = {
      __type: "Namespace",
      ZERO: makeVec2(0, 0),
      ONE: makeVec2(1, 1),
      __call: (args) => (args.length >= 2 ? makeVec2(args[0], args[1]) : makeVec2(0, 0)),
    };

    const Rect2Ns = {
      __type: "Namespace",
      __call: (args) => {
        if (args.length === 0) return makeRect2(0, 0, 0, 0);
        if (args.length === 2 && args[0] && args[0].__type === "Vector2" && args[1] && args[1].__type === "Vector2") {
          return makeRect2(args[0].x, args[0].y, args[1].x, args[1].y);
        }
        if (args.length >= 4) {
          return makeRect2(args[0], args[1], args[2], args[3]);
        }
        return makeRect2(0, 0, 0, 0);
      },
    };

    const ColorNs = {
      __type: "Namespace",
      WHITE: makeColor(1, 1, 1, 1),
      BLACK: makeColor(0, 0, 0, 1),
      TRANSPARENT: makeColor(0, 0, 0, 0),
      __call: (args) => {
        if (args.length === 2 && args[0] && args[0].__type === "Color") {
          return makeColor(args[0].r, args[0].g, args[0].b, args[1]);
        }
        if (args.length >= 3) {
          return makeColor(args[0], args[1], args[2], args.length >= 4 ? args[3] : 1);
        }
        return makeColor(0, 0, 0, 1);
      },
    };

    const PackedVec2Ns = {
      __type: "Namespace",
      __call: (args) => {
        if (args.length >= 1 && Array.isArray(args[0])) {
          return args[0].map((v) => cloneValue(v));
        }
        return [];
      },
    };

    env.set("Vector2", Vector2Ns);
    env.set("Rect2", Rect2Ns);
    env.set("Color", ColorNs);
    env.set("PackedVector2Array", PackedVec2Ns);
    env.set("Clue", { PhotoSubject: { ...enumByName } });

    env.set("minf", (a, b) => Math.min(Number(a), Number(b)));
    env.set("maxf", (a, b) => Math.max(Number(a), Number(b)));
    env.set("min", (...args) => Math.min(...args.map(Number)));
    env.set("max", (...args) => Math.max(...args.map(Number)));
    env.set("abs", (a) => Math.abs(Number(a)));
    env.set("absf", (a) => Math.abs(Number(a)));
    env.set("clamp", (v, lo, hi) => Math.min(Number(hi), Math.max(Number(lo), Number(v))));
    env.set("clampf", (v, lo, hi) => Math.min(Number(hi), Math.max(Number(lo), Number(v))));
    env.set("lerp", (a, b, t) => Number(a) + (Number(b) - Number(a)) * Number(t));
    env.set("lerpf", (a, b, t) => Number(a) + (Number(b) - Number(a)) * Number(t));
    env.set("float", (v) => Number(v) || 0);
    env.set("int", (v) => Math.trunc(Number(v) || 0));
    env.set("sin", (v) => Math.sin(Number(v)));
    env.set("cos", (v) => Math.cos(Number(v)));
    env.set("sqrt", (v) => Math.sqrt(Number(v)));
    env.set("floor", (v) => Math.floor(Number(v)));
    env.set("ceil", (v) => Math.ceil(Number(v)));
    env.set("round", (v) => Math.round(Number(v)));
    env.set("range", (...args) => {
      let start = 0;
      let stop = 0;
      let step = 1;
      if (args.length === 1) {
        stop = Math.trunc(Number(args[0]));
      } else if (args.length >= 2) {
        start = Math.trunc(Number(args[0]));
        stop = Math.trunc(Number(args[1]));
        if (args.length >= 3) step = Math.trunc(Number(args[2]));
      }
      const out = [];
      if (step === 0) return out;
      if (step > 0) {
        for (let x = start; x < stop; x += step) out.push(x);
      } else {
        for (let x = start; x > stop; x += step) out.push(x);
      }
      return out;
    });

    return env;
  }

  class Scope {
    constructor(parent = null) {
      this.parent = parent;
      this.vars = new Map();
    }

    define(name, value) {
      this.vars.set(name, cloneValue(value));
    }

    get(name) {
      if (this.vars.has(name)) return this.vars.get(name);
      if (this.parent) return this.parent.get(name);
      return undefined;
    }

    set(name, value) {
      if (this.vars.has(name)) {
        this.vars.set(name, cloneValue(value));
        return;
      }
      if (this.parent) {
        this.parent.set(name, value);
        return;
      }
      this.vars.set(name, cloneValue(value));
    }
  }

  function createCanvasAdapter(ctx) {
    return {
      __type: "CanvasAdapter",
      draw_rect(rect, color, filled = true, width = -1.0) {
        if (!rect || rect.__type !== "Rect2") return;
        let x = rect.position.x;
        let y = rect.position.y;
        let w = rect.size.x;
        let h = rect.size.y;
        if (w < 0) {
          x += w;
          w = -w;
        }
        if (h < 0) {
          y += h;
          h = -h;
        }
        const css = colorToCss(color);
        if (filled === false) {
          ctx.strokeStyle = css;
          ctx.lineWidth = width > 0 ? width : 1;
          ctx.strokeRect(x, y, w, h);
        } else {
          ctx.fillStyle = css;
          ctx.fillRect(x, y, w, h);
        }
      },
      draw_circle(pos, radius, color, filled = true, width = -1.0) {
        if (!pos || pos.__type !== "Vector2") return;
        const r = Number(radius);
        if (!(r > 0)) return;
        const css = colorToCss(color);
        ctx.beginPath();
        ctx.arc(pos.x, pos.y, r, 0, Math.PI * 2);
        if (filled === false) {
          ctx.strokeStyle = css;
          ctx.lineWidth = width > 0 ? width : 1;
          ctx.stroke();
        } else {
          ctx.fillStyle = css;
          ctx.fill();
        }
      },
      draw_line(from, to, color, width = 1.0) {
        if (!from || !to) return;
        ctx.beginPath();
        ctx.moveTo(from.x, from.y);
        ctx.lineTo(to.x, to.y);
        ctx.strokeStyle = colorToCss(color);
        ctx.lineWidth = width > 0 ? width : 1;
        ctx.lineCap = "round";
        ctx.stroke();
      },
      draw_colored_polygon(points, color) {
        if (!Array.isArray(points) || points.length < 3) return;
        ctx.beginPath();
        ctx.moveTo(points[0].x, points[0].y);
        for (let i = 1; i < points.length; i++) {
          ctx.lineTo(points[i].x, points[i].y);
        }
        ctx.closePath();
        ctx.fillStyle = colorToCss(color);
        ctx.fill();
      },
      draw_polyline(points, color, width = 1.0) {
        if (!Array.isArray(points) || points.length < 2) return;
        ctx.beginPath();
        ctx.moveTo(points[0].x, points[0].y);
        for (let i = 1; i < points.length; i++) {
          ctx.lineTo(points[i].x, points[i].y);
        }
        ctx.strokeStyle = colorToCss(color);
        ctx.lineWidth = width > 0 ? width : 1;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.stroke();
      },
    };
  }

  function createInterpreter(globalScope, funcs) {
    let steps = 0;

    function tick() {
      steps++;
      if (steps > MAX_STEPS) {
        throw new Error("Execution step limit exceeded");
      }
    }

    function isTruthy(v) {
      if (v === null || v === undefined || v === false || v === 0) return false;
      if (Array.isArray(v)) return v.length > 0;
      if (typeof v === "string") return v.length > 0;
      return true;
    }

    function applyBinary(op, a, b) {
      if (op === "+") {
        if (a && b && a.__type === "Vector2" && b.__type === "Vector2") {
          return makeVec2(a.x + b.x, a.y + b.y);
        }
        if (typeof a === "string" || typeof b === "string") return String(a) + String(b);
        return Number(a) + Number(b);
      }
      if (op === "-") {
        if (a && b && a.__type === "Vector2" && b.__type === "Vector2") {
          return makeVec2(a.x - b.x, a.y - b.y);
        }
        return Number(a) - Number(b);
      }
      if (op === "*") {
        if (a && b && a.__type === "Vector2" && b.__type === "Vector2") {
          return makeVec2(a.x * b.x, a.y * b.y);
        }
        if (a && a.__type === "Vector2" && typeof b === "number") {
          return makeVec2(a.x * b, a.y * b);
        }
        if (typeof a === "number" && b && b.__type === "Vector2") {
          return makeVec2(a * b.x, a * b.y);
        }
        return Number(a) * Number(b);
      }
      if (op === "/") {
        if (a && b && a.__type === "Vector2" && b.__type === "Vector2") {
          return makeVec2(a.x / b.x, a.y / b.y);
        }
        if (a && a.__type === "Vector2" && typeof b === "number") {
          return makeVec2(a.x / b, a.y / b);
        }
        return Number(a) / Number(b);
      }
      if (op === "%") return Number(a) % Number(b);
      if (op === "==") {
        if (a && b && a.__type === "Vector2" && b.__type === "Vector2") {
          return a.x === b.x && a.y === b.y;
        }
        return a === b;
      }
      if (op === "!=") {
        if (a && b && a.__type === "Vector2" && b.__type === "Vector2") {
          return a.x !== b.x || a.y !== b.y;
        }
        return a !== b;
      }
      if (op === "<") return Number(a) < Number(b);
      if (op === "<=") return Number(a) <= Number(b);
      if (op === ">") return Number(a) > Number(b);
      if (op === ">=") return Number(a) >= Number(b);
      throw new Error(`Unsupported binary operator '${op}'`);
    }

    function readMember(obj, prop) {
      if (obj === null || obj === undefined) {
        throw new Error(`Cannot read property '${prop}' of null`);
      }
      if (obj.__type === "Vector2") {
        if (prop === "x") return obj.x;
        if (prop === "y") return obj.y;
      } else if (obj.__type === "Rect2") {
        if (prop === "position") return obj.position;
        if (prop === "size") return obj.size;
        if (prop === "end") return makeVec2(obj.position.x + obj.size.x, obj.position.y + obj.size.y);
      } else if (obj.__type === "Color") {
        if (prop === "r") return obj.r;
        if (prop === "g") return obj.g;
        if (prop === "b") return obj.b;
        if (prop === "a") return obj.a;
      } else if (typeof obj === "object" && prop in obj) {
        return obj[prop];
      }
      throw new Error(`Unknown property '${prop}' on ${obj.__type || typeof obj}`);
    }

    function callMethod(obj, method, args) {
      if (obj === null || obj === undefined) {
        throw new Error(`Cannot call method '${method}' on null`);
      }
      if (obj.__type === "Lambda") {
        if (method === "call") {
          return invokeFunction(obj.fnDef, args, obj.closureScope);
        }
      } else if (obj.__type === "Color") {
        if (method === "lightened") {
          const p = Number(args[0]) || 0;
          return makeColor(
            obj.r + (1 - obj.r) * p,
            obj.g + (1 - obj.g) * p,
            obj.b + (1 - obj.b) * p,
            obj.a
          );
        }
        if (method === "darkened") {
          const p = Number(args[0]) || 0;
          return makeColor(obj.r * (1 - p), obj.g * (1 - p), obj.b * (1 - p), obj.a);
        }
      } else if (obj.__type === "Rect2") {
        if (method === "get_center") {
          return makeVec2(obj.position.x + obj.size.x * 0.5, obj.position.y + obj.size.y * 0.5);
        }
        if (method === "grow") {
          const amt = Number(args[0]) || 0;
          return makeRect2(
            obj.position.x - amt,
            obj.position.y - amt,
            obj.size.x + amt * 2,
            obj.size.y + amt * 2
          );
        }
        if (method === "has_point" && args[0]) {
          const pt = args[0];
          return (
            pt.x >= obj.position.x &&
            pt.x <= obj.position.x + obj.size.x &&
            pt.y >= obj.position.y &&
            pt.y <= obj.position.y + obj.size.y
          );
        }
      } else if (obj.__type === "Vector2") {
        if (method === "length") return Math.hypot(obj.x, obj.y);
        if (method === "normalized") {
          const len = Math.hypot(obj.x, obj.y);
          return len > 0 ? makeVec2(obj.x / len, obj.y / len) : makeVec2(0, 0);
        }
        if (method === "distance_to" && args[0]) {
          return Math.hypot(obj.x - args[0].x, obj.y - args[0].y);
        }
      } else if (Array.isArray(obj)) {
        if (method === "size") return obj.length;
        if (method === "is_empty") return obj.length === 0;
        if (method === "append" || method === "push_back") {
          obj.push(cloneValue(args[0]));
          return null;
        }
        if (method === "clear") {
          obj.length = 0;
          return null;
        }
      } else if (obj.__type === "CanvasAdapter" && typeof obj[method] === "function") {
        return obj[method](...args);
      }
      throw new Error(`Unknown method '${method}' on ${obj.__type || typeof obj}`);
    }

    function evalExpr(node, scope) {
      tick();
      switch (node.type) {
        case "Literal":
          return node.value;
        case "Ident": {
          const v = scope.get(node.name);
          if (v !== undefined) return v;
          if (funcs.has(node.name)) return { __type: "FuncRef", fnDef: funcs.get(node.name) };
          throw new Error(`Undefined identifier '${node.name}'`);
        }
        case "Array":
          return node.items.map((item) => cloneValue(evalExpr(item, scope)));
        case "Unary": {
          const v = evalExpr(node.arg, scope);
          if (node.op === "-") {
            if (v && v.__type === "Vector2") return makeVec2(-v.x, -v.y);
            return -Number(v);
          }
          if (node.op === "+") return +Number(v);
          if (node.op === "not") return !isTruthy(v);
          throw new Error(`Unknown unary op '${node.op}'`);
        }
        case "Binary":
          return applyBinary(node.op, evalExpr(node.left, scope), evalExpr(node.right, scope));
        case "Logical": {
          const l = evalExpr(node.left, scope);
          if (node.op === "or") return isTruthy(l) ? true : isTruthy(evalExpr(node.right, scope));
          return !isTruthy(l) ? false : isTruthy(evalExpr(node.right, scope));
        }
        case "Ternary":
          return isTruthy(evalExpr(node.cond, scope))
            ? evalExpr(node.cons, scope)
            : evalExpr(node.alt, scope);
        case "Member":
          return readMember(evalExpr(node.object, scope), node.prop);
        case "Index": {
          const arr = evalExpr(node.object, scope);
          const idx = Math.trunc(Number(evalExpr(node.index, scope)));
          if (Array.isArray(arr)) return arr[idx];
          throw new Error("Index access on non-array");
        }
        case "Call": {
          const args = node.args.map((a) => evalExpr(a, scope));
          if (node.callee.type === "Ident" && funcs.has(node.callee.name)) {
            return invokeFunction(funcs.get(node.callee.name), args, globalScope);
          }
          const callee = evalExpr(node.callee, scope);
          if (typeof callee === "function") return callee(...args);
          if (callee && callee.__type === "Namespace" && typeof callee.__call === "function") {
            return callee.__call(args);
          }
          if (callee && callee.__type === "FuncRef") {
            return invokeFunction(callee.fnDef, args, globalScope);
          }
          if (callee && callee.__type === "Lambda") {
            return invokeFunction(callee.fnDef, args, callee.closureScope);
          }
          throw new Error("Target is not callable");
        }
        case "MethodCall": {
          const obj = evalExpr(node.object, scope);
          const args = node.args.map((a) => evalExpr(a, scope));
          return callMethod(obj, node.method, args);
        }
        case "Lambda":
          return { __type: "Lambda", fnDef: node, closureScope: scope };
        default:
          throw new Error(`Unsupported expr type '${node.type}'`);
      }
    }

    function assignTarget(target, op, val, scope) {
      if (target.type === "Ident") {
        const nextVal = op === "=" ? val : applyBinary(op[0], scope.get(target.name), val);
        scope.set(target.name, nextVal);
        return;
      }
      if (target.type === "Member") {
        const obj = evalExpr(target.object, scope);
        if (!obj || typeof obj !== "object") throw new Error("Cannot assign property on non-object");
        const nextVal = op === "=" ? val : applyBinary(op[0], obj[target.prop], val);
        obj[target.prop] = cloneValue(nextVal);
        return;
      }
      if (target.type === "Index") {
        const arr = evalExpr(target.object, scope);
        const idx = Math.trunc(Number(evalExpr(target.index, scope)));
        const nextVal = op === "=" ? val : applyBinary(op[0], arr[idx], val);
        arr[idx] = cloneValue(nextVal);
        return;
      }
      throw new Error("Unsupported assignment target");
    }

    function execBlock(stmts, scope) {
      for (const stmt of stmts) {
        tick();
        switch (stmt.type) {
          case "VarDecl": {
            const val = stmt.init ? evalExpr(stmt.init, scope) : null;
            scope.define(stmt.name, val);
            break;
          }
          case "Assign": {
            const val = evalExpr(stmt.value, scope);
            assignTarget(stmt.target, stmt.op, val, scope);
            break;
          }
          case "ExprStmt":
            evalExpr(stmt.expr, scope);
            break;
          case "Return":
            return { signal: SIGNAL_RETURN, value: stmt.value ? evalExpr(stmt.value, scope) : null };
          case "Break":
            return { signal: SIGNAL_BREAK };
          case "Continue":
            return { signal: SIGNAL_CONTINUE };
          case "If": {
            let matched = false;
            for (const br of stmt.branches) {
              if (isTruthy(evalExpr(br.cond, scope))) {
                const res = execBlock(br.body, new Scope(scope));
                if (res) return res;
                matched = true;
                break;
              }
            }
            if (!matched && stmt.elseBody.length > 0) {
              const res = execBlock(stmt.elseBody, new Scope(scope));
              if (res) return res;
            }
            break;
          }
          case "For": {
            const iter = evalExpr(stmt.iterable, scope);
            let items;
            if (typeof iter === "number") {
              const count = Math.floor(iter);
              items = [];
              for (let k = 0; k < count; k++) items.push(k);
            } else if (Array.isArray(iter)) {
              items = iter;
            } else {
              items = [];
            }
            for (const item of items) {
              const loopScope = new Scope(scope);
              loopScope.define(stmt.varName, item);
              const res = execBlock(stmt.body, loopScope);
              if (res) {
                if (res.signal === SIGNAL_BREAK) break;
                if (res.signal === SIGNAL_CONTINUE) continue;
                if (res.signal === SIGNAL_RETURN) return res;
              }
            }
            break;
          }
          case "Match": {
            const subjectVal = evalExpr(stmt.subject, scope);
            for (const arm of stmt.arms) {
              let hit = arm.isWildcard;
              if (!hit) {
                for (const pat of arm.patterns) {
                  if (evalExpr(pat, scope) === subjectVal) {
                    hit = true;
                    break;
                  }
                }
              }
              if (hit) {
                const res = execBlock(arm.body, new Scope(scope));
                if (res) return res;
                break;
              }
            }
            break;
          }
          default:
            throw new Error(`Unsupported statement '${stmt.type}'`);
        }
      }
      return null;
    }

    function invokeFunction(fnDef, args, parentScope) {
      const fnScope = new Scope(parentScope);
      for (let i = 0; i < fnDef.params.length; i++) {
        const param = fnDef.params[i];
        let val = i < args.length ? args[i] : undefined;
        if (val === undefined && param.defaultExpr) {
          val = evalExpr(param.defaultExpr, parentScope);
        }
        fnScope.define(param.name, val);
      }
      const res = execBlock(fnDef.body, fnScope);
      return res && res.signal === SIGNAL_RETURN ? res.value : null;
    }

    return {
      evalExpr,
      invokeFunction,
      resetSteps() {
        steps = 0;
      },
    };
  }

  // ---------------------------------------------------------------------------
  // 6. Public Renderer API
  // ---------------------------------------------------------------------------
  function collectAvailableSubjects(funcs, evalFn) {
    const available = new Set();
    const subjectFn = funcs.get("_draw_subject") || funcs.get("draw_scene");
    if (!subjectFn) return available;

    for (const stmt of subjectFn.body) {
      if (stmt.type !== "Match") continue;
      for (const arm of stmt.arms) {
        if (arm.isWildcard || arm.body.length === 0) continue;
        // Ensure referenced function exists if arm directly calls a helper
        let validBody = true;
        for (const bs of arm.body) {
          if (
            bs.type === "ExprStmt" &&
            bs.expr.type === "Call" &&
            bs.expr.callee.type === "Ident" &&
            !funcs.has(bs.expr.callee.name)
          ) {
            validBody = false;
          }
        }
        if (!validBody) continue;
        for (const pat of arm.patterns) {
          try {
            const val = evalFn(pat);
            if (typeof val === "number" && val > 0) {
              available.add(val);
            }
          } catch {
            // ignore unresolved pattern
          }
        }
      }
    }
    return available;
  }

  function createRenderer(clueGdSource, photoPrintGdSource) {
    const { byName, byValue } = parsePhotoSubjectEnum(clueGdSource);
    const subjectNames = {};
    for (const [k, v] of Object.entries(byValue)) {
      subjectNames[Number(k)] = v;
    }

    if (!photoPrintGdSource || typeof photoPrintGdSource !== "string") {
      return {
        subjectNames,
        hasSubject: () => false,
        renderToCanvas: () => false,
        renderToDataUrl: () => "",
      };
    }

    let parsed;
    try {
      parsed = parseScript(photoPrintGdSource);
    } catch (err) {
      if (typeof console !== "undefined") console.warn("PhotoPreview parse error:", err);
      return {
        subjectNames,
        hasSubject: () => false,
        renderToCanvas: () => false,
        renderToDataUrl: () => "",
      };
    }

    const globalScope = new Scope(null);
    const builtins = createGlobalBuiltins(byName);
    for (const [k, v] of builtins.entries()) {
      globalScope.vars.set(k, v);
    }

    const interp = createInterpreter(globalScope, parsed.funcs);
    for (const c of parsed.consts) {
      try {
        interp.resetSteps();
        const val = interp.evalExpr(c.expr, globalScope);
        globalScope.define(c.name, val);
      } catch {
        // Ignore constants relying on unavailable types
      }
    }

    const availableSubjects = collectAvailableSubjects(parsed.funcs, (expr) => {
      interp.resetSteps();
      return interp.evalExpr(expr, globalScope);
    });

    const entryFn = parsed.funcs.get("draw_scene") || parsed.funcs.get("_draw_subject");

    function hasSubject(subjectInt) {
      const n = Number(subjectInt);
      return Boolean(entryFn && Number.isFinite(n) && n > 0 && availableSubjects.has(n));
    }

    function renderToCanvas(canvas, subjectInt, width, height, figureX = 0.5) {
      if (!canvas || !hasSubject(subjectInt)) return false;
      const w = Math.max(1, Math.round(Number(width) || 0));
      const h = Math.max(1, Math.round(Number(height) || 0));
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (!ctx) return false;

      ctx.save();
      ctx.globalAlpha = 1.0;
      ctx.clearRect(0, 0, w, h);
      try {
        interp.resetSteps();
        const adapter = createCanvasAdapter(ctx);
        interp.invokeFunction(
          entryFn,
          [adapter, Number(subjectInt), makeRect2(0, 0, w, h), Number(figureX)],
          globalScope
        );
        ctx.restore();
        return true;
      } catch (err) {
        ctx.restore();
        if (typeof console !== "undefined") {
          console.warn(`PhotoPreview render failed for subject ${subjectInt}:`, err);
        }
        return false;
      }
    }

    function renderToDataUrl(subjectInt, width, height, figureX = 0.5) {
      if (typeof document === "undefined" || !hasSubject(subjectInt)) return "";
      const canvas = document.createElement("canvas");
      if (!renderToCanvas(canvas, subjectInt, width, height, figureX)) return "";
      try {
        return canvas.toDataURL("image/png");
      } catch {
        return "";
      }
    }

    return {
      subjectNames,
      hasSubject,
      renderToCanvas,
      renderToDataUrl,
    };
  }

  return {
    parsePhotoSubjectEnum,
    createRenderer,
  };
});
