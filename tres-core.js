/**
 * Pure client-side lossless Godot .tres parser, serializer, domain loader,
 * unified diff generator, and CSV exporter/importer.
 * Zero external dependencies — runs in any modern browser.
 */
window.TresCore = (() => {
  "use strict";

  const RE_HEADER = /^\[gd_resource\b[^\]]*\]$/;
  const RE_LOAD_STEPS = /\bload_steps=(\d+)/;
  const RE_EXT = /^\[ext_resource\b([^\]]*)\]$/;
  const RE_SUB = /^\[sub_resource\b([^\]]*)\]$/;
  const RE_RES = /^\[resource\]$/;
  const RE_ATTR = /(\w+)="((?:[^"\\]|\\.)*)"/g;
  const RE_PROP = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/;
  const RE_RECT2 = /Rect2\(\s*([-+0-9.eE]+)\s*,\s*([-+0-9.eE]+)\s*,\s*([-+0-9.eE]+)\s*,\s*([-+0-9.eE]+)\s*\)/;
  const RE_VEC2 = /Vector2\(\s*([-+0-9.eE]+)\s*,\s*([-+0-9.eE]+)\s*\)/;
  const RE_EXT_REF = /^ExtResource\("([^"]+)"\)$/;
  const RE_SUB_REF = /SubResource\("([^"]+)"\)/g;

  const CLUE_KIND_LABELS = {
    0: "물증",
    1: "증언",
    2: "사진",
    3: "인물",
    4: "녹음",
    5: "메모",
  };

  const PHOTO_SUBJECT_NAMES = {};

  function parseAttrs(str) {
    const out = {};
    let m;
    RE_ATTR.lastIndex = 0;
    while ((m = RE_ATTR.exec(str)) !== null) {
      out[m[1]] = m[2];
    }
    return out;
  }

  function parseGdString(raw) {
    let s = String(raw || "").trim();
    if (s.length >= 2 && s[0] === '"' && s[s.length - 1] === '"') {
      s = s.slice(1, -1);
    }
    let out = "";
    for (let i = 0; i < s.length; i++) {
      if (s[i] === "\\" && i + 1 < s.length) {
        const nxt = s[i + 1];
        if (nxt === "n") out += "\n";
        else if (nxt === "r") out += "\r";
        else if (nxt === "t") out += "\t";
        else if (nxt === '"') out += '"';
        else if (nxt === "\\") out += "\\";
        else out += s[i] + nxt;
        i++;
      } else {
        out += s[i];
      }
    }
    return out;
  }

  function formatGdString(text) {
    const escaped = String(text ?? "")
      .replace(/\\/g, "\\\\")
      .replace(/"/g, '\\"')
      .replace(/\r\n/g, "\n")
      .replace(/\r/g, "\n")
      .replace(/\n/g, "\\n")
      .replace(/\t/g, "\\t");
    return `"${escaped}"`;
  }

  function parseGdStringName(raw) {
    const s = String(raw || "").trim();
    if (s.startsWith('&"') && s.endsWith('"')) return parseGdString(s.slice(1));
    if (s.startsWith('"') && s.endsWith('"')) return parseGdString(s);
    return s;
  }

  function formatGdStringName(name) {
    return `&${formatGdString(name)}`;
  }

  function scanQuotedStrings(inner) {
    const items = [];
    let i = 0;
    const n = inner.length;
    while (i < n) {
      if (inner[i] === '"') {
        let j = i + 1;
        while (j < n) {
          if (inner[j] === "\\" && j + 1 < n) j += 2;
          else if (inner[j] === '"') break;
          else j++;
        }
        items.push(parseGdString(inner.slice(i, j + 1)));
        i = j + 1;
      } else {
        i++;
      }
    }
    return items;
  }

  function parseGdStringArray(raw) {
    const s = String(raw || "").trim();
    if (s.startsWith("PackedStringArray(") && s.endsWith(")")) {
      return [scanQuotedStrings(s.slice("PackedStringArray(".length, -1)), "PackedStringArray"];
    }
    if (s.startsWith("Array[String]([") && s.endsWith("])")) {
      return [scanQuotedStrings(s.slice("Array[String]([".length, -2)), "Array[String]"];
    }
    if (s.startsWith("[") && s.endsWith("]")) {
      return [scanQuotedStrings(s.slice(1, -1)), "Array"];
    }
    return [[], "PackedStringArray"];
  }

  function formatGdStringArray(items, arrayKind = "PackedStringArray") {
    const formatted = items.map((x) => formatGdString(x)).join(", ");
    if (arrayKind === "Array[String]") return `Array[String]([${formatted}])`;
    if (arrayKind === "Array") return `[${formatted}]`;
    return `PackedStringArray(${formatted})`;
  }

  function fmtNum(val) {
    let v = Math.round(Number(val || 0) * 10000) / 10000;
    if (Object.is(v, -0)) v = 0;
    let s = v.toFixed(4).replace(/0+$/, "").replace(/\.$/, "");
    return s || "0";
  }

  function parseGdRect2(raw) {
    const m = RE_RECT2.exec(raw || "");
    if (!m) return { x: 0, y: 0, w: 0, h: 0 };
    return { x: parseFloat(m[1]), y: parseFloat(m[2]), w: parseFloat(m[3]), h: parseFloat(m[4]) };
  }

  function formatGdRect2(r) {
    return `Rect2(${fmtNum(r.x)}, ${fmtNum(r.y)}, ${fmtNum(r.w)}, ${fmtNum(r.h)})`;
  }

  function parseGdVec2(raw) {
    const m = RE_VEC2.exec(raw || "");
    if (!m) return { x: 0, y: 0 };
    return { x: parseFloat(m[1]), y: parseFloat(m[2]) };
  }

  function formatGdVec2(v) {
    return `Vector2(${fmtNum(v.x)}, ${fmtNum(v.y)})`;
  }

  function parseGdSubRefs(raw) {
    const out = [];
    let m;
    RE_SUB_REF.lastIndex = 0;
    while ((m = RE_SUB_REF.exec(raw || "")) !== null) out.push(m[1]);
    return out;
  }

  function parseGdScoreDict(raw) {
    const out = {};
    const s = String(raw || "").trim();
    if (!s) return out;
    const re = /&?"((?:[^"\\]|\\.)+)"\s*:\s*([-+]?\d+)/g;
    let m;
    while ((m = re.exec(s)) !== null) {
      const k = parseGdString(`"${m[1]}"`).trim();
      const v = parseInt(m[2], 10);
      if (k && !Number.isNaN(v)) out[k] = v;
    }
    return out;
  }

  function formatGdScoreDict(obj) {
    const entries = Object.entries(obj || {})
      .map(([k, v]) => [String(k || "").trim(), parseInt(v, 10)])
      .filter(([k, v]) => k && !Number.isNaN(v) && v !== 0);
    if (entries.length === 0) return "";
    return `{ ${entries.map(([k, v]) => `${formatGdStringName(k)}: ${v}`).join(", ")} }`;
  }

  // -------------------------------------------------------------------------
  // Story 247: 메모 나누기. 게임과 같은 규칙이에요 (src/interview/text_cuts.gd,
  // record_point_picker.gd split_phrases). 함께 고치세요.
  // -------------------------------------------------------------------------
  const textCuts = (() => {
    // GDScript strip_edges()처럼 32번 이하 글자만 떼어요.
    const strip = (t) => String(t).replace(/^[\x00-\x20]+|[\x00-\x20]+$/g, "");

    function parse(marked) {
      const src = String(marked || "");
      let text = "";
      const cuts = [];
      let i = 0;
      while (i < src.length) {
        const ch = src[i];
        if (ch !== "/") {
          text += ch;
          i++;
          continue;
        }
        if (src[i + 1] === "/") {
          text += "/";
          i += 2;
          continue;
        }
        i++;
        if (text === "" || " \t\n".includes(text[text.length - 1])) {
          while (i < src.length && (src[i] === " " || src[i] === "\t")) i++;
        }
        if (i >= src.length || src[i] === "\n") text = text.replace(/[ \t]+$/, "");
        cuts.push(text.length);
      }
      return { text, cuts };
    }

    function spans(text, marked) {
      const out = [];
      if (!marked) return out;
      const parsed = parse(marked);
      if (!parsed.cuts.length || parsed.text !== text) return out;
      let from = 0;
      for (const cut of [...parsed.cuts, text.length]) {
        const to = Math.min(Math.max(cut, from), text.length);
        const piece = text.slice(from, to);
        const stripped = strip(piece);
        if (stripped !== "") {
          const start = from + piece.indexOf(stripped);
          out.push({ text: stripped, start, end: start + stripped.length });
        }
        from = to;
      }
      return out;
    }

    function overlaps(span, text, part) {
      const at = text.indexOf(part);
      return part !== "" && at >= 0 && span.start < at + part.length && span.end > at;
    }

    // 글 칸에 보여 줄 모습: 표시가 지금 글과 맞으면 표시한 글, 아니면 글 그대로("/"는 "//").
    function view(text, marked) {
      const t = String(text ?? "");
      if (marked && parse(marked).text === t) return marked;
      return t.replace(/\//g, "//");
    }

    // 글 칸에 적은 것 → 게임에 보이는 글과, 따로 저장할 표시 (끊는 곳이 없으면 "").
    function read(value) {
      const parsed = parse(value);
      return { text: parsed.text, marked: parsed.cuts.length ? String(value) : "" };
    }

    // 메모 글의 문구 [{text, span?}]
    function memoPhrases(body, marked) {
      const cut = spans(body, marked);
      if (cut.length) return cut.map((sp) => ({ text: sp.text, span: sp }));
      const out = [];
      let current = "";
      for (let i = 0; i < body.length; i++) {
        const ch = body[i];
        current += ch;
        if (".!?,".includes(ch) && (i + 1 >= body.length || body[i + 1] === " ")) {
          if (strip(current)) out.push({ text: strip(current) });
          current = "";
        }
      }
      if (strip(current)) out.push({ text: strip(current) });
      return out;
    }

    return { parse, spans, overlaps, view, read, memoPhrases, strip };
  })();

  class TresSection {
    constructor(kind, headerLine, resType = "", id = "") {
      this.kind = kind;
      this.headerLine = headerLine;
      this.resType = resType;
      this.id = id;
      this.lines = [];
    }

    getRaw(key) {
      for (const line of this.lines) {
        const m = RE_PROP.exec(line);
        if (m && m[1] === key) return m[2];
      }
      return null;
    }

    setRaw(key, rawValue) {
      const newLine = `${key} = ${rawValue}`;
      for (let i = 0; i < this.lines.length; i++) {
        const m = RE_PROP.exec(this.lines[i]);
        if (m && m[1] === key) {
          if (this.lines[i] === newLine) return false;
          this.lines[i] = newLine;
          return true;
        }
      }
      let insertAt = this.lines.length;
      while (insertAt > 0 && this.lines[insertAt - 1].trim() === "") insertAt--;
      this.lines.splice(insertAt, 0, newLine);
      return true;
    }

    deleteKey(key) {
      for (let i = 0; i < this.lines.length; i++) {
        const m = RE_PROP.exec(this.lines[i]);
        if (m && m[1] === key) {
          this.lines.splice(i, 1);
          return true;
        }
      }
      return false;
    }

    getString(key, def = "") {
      const raw = this.getRaw(key);
      return raw !== null ? parseGdString(raw) : def;
    }

    setString(key, val) {
      return this.setRaw(key, formatGdString(val));
    }

    getStringName(key, def = "") {
      const raw = this.getRaw(key);
      return raw !== null ? parseGdStringName(raw) : def;
    }

    getInt(key, def = 0) {
      const raw = this.getRaw(key);
      if (raw === null) return def;
      const n = parseInt(raw.trim(), 10);
      return Number.isNaN(n) ? def : n;
    }

    getFloat(key, def = 0) {
      const raw = this.getRaw(key);
      if (raw === null) return def;
      const n = parseFloat(raw.trim());
      return Number.isNaN(n) ? def : n;
    }

    getBool(key, def = false) {
      const raw = this.getRaw(key);
      return raw === null ? def : raw.trim().toLowerCase() === "true";
    }

    // 흔들림·진동 표시: PackedInt32Array(0, 2) = 0부터 센 줄 번호
    getIntArray(key) {
      const m = /^PackedInt32Array\(([^)]*)\)$/.exec((this.getRaw(key) || "").trim());
      return m ? m[1].split(",").map((v) => parseInt(v, 10)).filter((v) => !Number.isNaN(v)) : [];
    }

    // 글 속성 여러 개의 표시를 한 번에: {line_shake: true, ...} / {lines_shake: [0, 2], ...}
    getShakeFlags(...props) {
      return Object.fromEntries(props.map((p) => [`${p}_shake`, this.getBool(`${p}_shake`)]));
    }

    getShakeLines(...props) {
      return Object.fromEntries(props.map((p) => [`${p}_shake`, this.getIntArray(`${p}_shake`)]));
    }

    getStringArray(key) {
      const raw = this.getRaw(key);
      return raw === null ? [[], "PackedStringArray"] : parseGdStringArray(raw);
    }

    setStringArray(key, items, defaultKind = "PackedStringArray") {
      const raw = this.getRaw(key);
      const kind = raw !== null ? parseGdStringArray(raw)[1] : defaultKind;
      return this.setRaw(key, formatGdStringArray(items, kind));
    }

    _findBlockSpan(key) {
      for (let i = 0; i < this.lines.length; i++) {
        const m = RE_PROP.exec(this.lines[i]);
        if (m && m[1] === key) {
          let end = i;
          const val = m[2].trim();
          if (val.startsWith("{") && !val.includes("}")) {
            while (end + 1 < this.lines.length) {
              end++;
              if (this.lines[end].includes("}")) break;
            }
          }
          return [i, end, m[2]];
        }
      }
      return null;
    }

    // Story 247: memo_marks = { &"<증거 id>": "<표시한 글>" }
    _dictSpan(key) {
      for (let i = 0; i < this.lines.length; i++) {
        const m = RE_PROP.exec(this.lines[i]);
        if (m && m[1] === key) {
          let end = i;
          if (!m[2].trim().endsWith("}") && !m[2].trim().endsWith("})")) {
            while (end + 1 < this.lines.length && !["}", "})"].includes(this.lines[end].trim())) end++;
          }
          return [i, end];
        }
      }
      return null;
    }

    getStringDict(key) {
      const span = this._dictSpan(key);
      const out = {};
      if (!span) return out;
      const raw = this.lines.slice(span[0], span[1] + 1).join("\n");
      const re = /&?("(?:[^"\\]|\\.)*")\s*:\s*("(?:[^"\\]|\\.)*")/g;
      let m;
      while ((m = re.exec(raw)) !== null) out[parseGdString(m[1])] = parseGdString(m[2]);
      return out;
    }

    setStringDictEntry(key, entry, value) {
      const dict = this.getStringDict(key);
      if (value) dict[entry] = value;
      else delete dict[entry];
      const span = this._dictSpan(key);
      const body = Object.entries(dict).map(([k, v]) => `${formatGdStringName(k)}: ${formatGdString(v)}`).join(", ");
      if (!body) {
        if (span) this.lines.splice(span[0], span[1] - span[0] + 1);
        return;
      }
      const newLine = `${key} = { ${body} }`;
      if (span) this.lines.splice(span[0], span[1] - span[0] + 1, newLine);
      else this.setRaw(key, `{ ${body} }`);
    }

    getScoreDict(key) {
      const span = this._findBlockSpan(key);
      if (!span) return {};
      const [start, end, firstVal] = span;
      if (start === end) return parseGdScoreDict(firstVal);
      const combined = [firstVal, ...this.lines.slice(start + 1, end + 1)].join(" ");
      return parseGdScoreDict(combined);
    }

    setScoreDict(key, obj) {
      const formatted = formatGdScoreDict(obj);
      const span = this._findBlockSpan(key);
      if (!formatted) {
        if (!span) return false;
        this.lines.splice(span[0], span[1] - span[0] + 1);
        return true;
      }
      const newLine = `${key} = ${formatted}`;
      if (span) {
        const [start, end] = span;
        if (start === end && this.lines[start] === newLine) return false;
        this.lines.splice(start, end - start + 1, newLine);
        return true;
      }
      let insertAt = this.lines.length;
      while (insertAt > 0 && this.lines[insertAt - 1].trim() === "") insertAt--;
      this.lines.splice(insertAt, 0, newLine);
      return true;
    }
  }

  class TresDocument {
    constructor(text) {
      this.originalText = text;
      this.hasTrailingNewline = text.endsWith("\n");
      this.headerLine = "";
      this.preambleLines = [];
      this.extResources = [];
      this.sections = [];
      this.loadStepsDirty = false;
      this._parse(text);
    }

    _parse(text) {
      const lines = text.replace(/\r\n/g, "\n").split("\n");
      if (this.hasTrailingNewline && lines.length > 0 && lines[lines.length - 1] === "") {
        lines.pop();
      }
      let current = null;
      let seenSection = false;
      for (const line of lines) {
        if (!this.headerLine && RE_HEADER.test(line)) {
          this.headerLine = line;
          continue;
        }
        if (!seenSection) {
          const mExt = RE_EXT.exec(line);
          if (mExt) {
            const attrs = parseAttrs(mExt[1]);
            this.extResources.push({
              rawLine: line,
              resType: attrs.type || "",
              path: attrs.path || "",
              id: attrs.id || "",
            });
            this.preambleLines.push(line);
            continue;
          }
        }
        const mSub = RE_SUB.exec(line);
        if (mSub) {
          seenSection = true;
          const attrs = parseAttrs(mSub[1]);
          current = new TresSection("sub_resource", line, attrs.type || "", attrs.id || "");
          this.sections.push(current);
          continue;
        }
        if (RE_RES.test(line)) {
          seenSection = true;
          current = new TresSection("resource", line);
          this.sections.push(current);
          continue;
        }
        if (current === null) this.preambleLines.push(line);
        else current.lines.push(line);
      }
    }

    getResource() {
      const sec = this.sections.find((s) => s.kind === "resource");
      if (!sec) throw new Error("Missing [resource] section in .tres");
      return sec;
    }

    getSubResource(id) {
      return this.sections.find((s) => s.kind === "sub_resource" && s.id === id) || null;
    }

    getExtById(id) {
      return this.extResources.find((e) => e.id === id) || null;
    }

    resolveExtPath(rawValue) {
      if (!rawValue) return "";
      const m = RE_EXT_REF.exec(rawValue.trim());
      if (!m) return "";
      const ext = this.getExtById(m[1]);
      return ext ? ext.path : "";
    }

    ensureExtResource(resType, resPath, preferredId) {
      const existing = this.extResources.find((e) => e.path === resPath && e.resType === resType);
      if (existing) return existing.id;
      const used = new Set(this.extResources.map((e) => e.id));
      let newId = preferredId;
      let suffix = 2;
      while (used.has(newId)) newId = `${preferredId}_${suffix++}`;
      const rawLine = `[ext_resource type="${resType}" path="${resPath}" id="${newId}"]`;
      this.extResources.push({ rawLine, resType, path: resPath, id: newId });
      let lastExt = -1;
      this.preambleLines.forEach((l, idx) => {
        if (RE_EXT.test(l)) lastExt = idx;
      });
      if (lastExt >= 0) this.preambleLines.splice(lastExt + 1, 0, rawLine);
      else this.preambleLines.push(rawLine, "");
      this.loadStepsDirty = true;
      return newId;
    }

    removeExtResourceById(extId) {
      const target = this.getExtById(extId);
      if (!target) return;
      this.extResources = this.extResources.filter((e) => e.id !== extId);
      this.preambleLines = this.preambleLines.filter((l) => l !== target.rawLine);
      this.loadStepsDirty = true;
    }

    addSubResource(subId, lines, beforeSubId = null) {
      const header = `[sub_resource type="Resource" id="${subId}"]`;
      const sec = new TresSection("sub_resource", header, "Resource", subId);
      sec.lines = [...lines, ""];
      let insertIdx = this.sections.findIndex((s) => s.kind === "resource");
      if (beforeSubId) {
        const bIdx = this.sections.findIndex((s) => s.kind === "sub_resource" && s.id === beforeSubId);
        if (bIdx >= 0) insertIdx = bIdx;
      }
      if (insertIdx >= 0) this.sections.splice(insertIdx, 0, sec);
      else this.sections.push(sec);
      this.loadStepsDirty = true;
      return sec;
    }

    removeSubResource(subId) {
      const before = this.sections.length;
      this.sections = this.sections.filter((s) => !(s.kind === "sub_resource" && s.id === subId));
      if (this.sections.length !== before) {
        this.loadStepsDirty = true;
        return true;
      }
      return false;
    }

    serialize() {
      let header = this.headerLine;
      if (this.loadStepsDirty) {
        const subCount = this.sections.filter((s) => s.kind === "sub_resource").length;
        const steps = this.extResources.length + subCount + 1;
        if (RE_LOAD_STEPS.test(header)) {
          header = header.replace(RE_LOAD_STEPS, `load_steps=${steps}`);
        }
      }
      const out = [header, ...this.preambleLines];
      for (const sec of this.sections) {
        out.push(sec.headerLine, ...sec.lines);
      }
      let result = out.join("\n");
      if (this.hasTrailingNewline && !result.endsWith("\n")) result += "\n";
      return result;
    }
  }

  // 법정 화면에 쓰는 글: [속성, 편집기에서 부르는 이름]
  const COURT_SCREEN_TEXTS = [
    ["board_title", "왼쪽 장 제목"],
    ["witness_format", "증인 이름 줄 (%s 자리에 증인 이름)"],
    ["defendant_format", "피고인 이름 줄 (%s 자리에 피고인 이름. 핵심 증인에게 써요)"],
    ["tab_format", "회차 탭 (%d 자리에 회차 숫자)"],
    ["state_waiting", "카드: 아직 안 터짐"],
    ["state_active", "카드: 터지는 중"],
    ["state_done", "도장 글자"],
    ["state_missing", "카드: 안 낸 증거"],
    ["trigger_tag", "발동 블록 띠"],
    ["media_photo", "발동 블록 종류: 사진"],
    ["media_recording", "발동 블록 종류: 녹음"],
    ["media_memo", "발동 블록 종류: 메모"],
    ["continue_text", "다음 단추"],
    ["silence_text", "증거가 빠졌을 때의 침묵"],
    ["evolution_tag", "감정서: 블록 띠와 카드 상태"],
    ["evolution_agency", "감정서: 감정한 기관"],
    ["evolution_stamp", "감정서: 도장 글자"],
  ];

  // -------------------------------------------------------------------------
  // Domain Builder (matches server.py /api/data schema 1:1)
  // -------------------------------------------------------------------------
  // 맵 편집기가 내보낸 씬(assets/maps/*.tscn)에 놓인 것들의 아이디. 빛, 계단, 인물은 뺀다.
  // place는 작가가 아는 이름: 층은 층 이름, 방은 그 방으로 들어가는 문의 이름.
  function readMapItems(fileMap, floors) {
    const maps = new Map();
    for (const [rel, text] of fileMap) {
      const m = rel.match(/^assets\/maps\/(\w+)\.tscn$/);
      if (!m) continue;
      const nodes = [];
      for (const chunk of text.split(/^(?=\[)/m)) {
        if (!chunk.startsWith("[node ")) continue;
        const meta = (key) => {
          const found = chunk.match(new RegExp(`^metadata/${key} = &?"((?:[^"\\\\]|\\\\.)*)"`, "m"));
          return found ? found[1] : "";
        };
        const num = (key) => Number((chunk.match(new RegExp(`^metadata/${key} = (\\d+)`, "m")) || [0, 0])[1]);
        if (meta("id")) nodes.push({ id: meta("id"), kind: meta("kind"), name: meta("display_name"), first_phase: num("first_phase"), last_phase: num("last_phase"), target: meta("target_map") });
      }
      maps.set(m[1], nodes);
    }
    const places = new Map();
    for (const fl of floors) if (maps.has(fl.floor_id)) places.set(fl.floor_id, { map: fl.floor_id, label: fl.floor_label, floor_id: fl.floor_id });
    const queue = [...places.keys()];
    while (queue.length) {
      const from = queue.shift();
      for (const n of maps.get(from)) {
        if (!n.target || places.has(n.target) || !maps.has(n.target)) continue;
        places.set(n.target, { map: n.target, label: n.name.replace(/ 문$/, "") || n.target, floor_id: places.get(from).floor_id });
        queue.push(n.target);
      }
    }
    for (const id of maps.keys()) if (!places.has(id)) places.set(id, { map: id, label: id, floor_id: floors.length ? floors[0].floor_id : "" });
    const items = [];
    for (const [id, place] of places) {
      for (const n of maps.get(id)) if (!["light", "stairs", "person"].includes(n.kind)) items.push({ id: n.id, kind: n.kind, name: n.name, first_phase: n.first_phase, last_phase: n.last_phase, map: place.map });
    }
    return { places: [...places.values()], items };
  }

  function buildDomainData(fileMap, resolveAssetUrl) {
    const getDoc = (rel) => (fileMap.has(rel) ? new TresDocument(fileMap.get(rel)) : null);
    const urlOf = (resPath) => (resPath && resPath.startsWith("res://") ? resolveAssetUrl(resPath.slice(6)) : "");

    // Clues
    const clueFiles = Array.from(fileMap.keys())
      .filter((p) => p.startsWith("assets/data/clues/") && p.endsWith(".tres"))
      .sort((a, b) => {
        const na = a.split("/").pop();
        const nb = b.split("/").pop();
        const rank = (n) => (n.startsWith("ev") ? 0 : n.startsWith("person_") ? 1 : n.startsWith("photo_") ? 2 : 3);
        return rank(na) - rank(nb) || na.localeCompare(nb);
      });

    const clues = clueFiles.map((rel) => {
      const fname = rel.split("/").pop();
      const doc = getDoc(rel);
      const res = doc.getResource();
      const photoResPath = doc.resolveExtPath(res.getRaw("photo"));
      const kind = res.getInt("kind", 0);
      return {
        file: rel,
        filename: fname,
        id: res.getStringName("id", fname.replace(/\.tres$/, "")),
        kind,
        kind_label: CLUE_KIND_LABELS[kind] || "물증",
        display_name: res.getString("display_name"),
        description: res.getString("description"),
        photo_caption: res.getString("photo_caption"),
        person_note: res.getString("person_note"),
        transcript_line: res.getString("transcript_line"),
        memo_text: res.getString("memo_text"),
        photo_subject: res.getInt("photo_subject", 0),
        photo_path: photoResPath,
        photo_url: urlOf(photoResPath),
      };
    });

    // Opening
    const opRel = Array.from(fileMap.keys()).filter((p) => p.startsWith("assets/data/opening/") && p.endsWith(".tres")).sort()[0] || "assets/data/opening/opening.tres";
    const opening = { file: opRel, reporter_speaker: "기자", steps: [] };
    const opDoc = getDoc(opRel);
    if (opDoc) {
      const res = opDoc.getResource();
      opening.reporter_speaker = res.getString("reporter_speaker", "기자");
      parseGdSubRefs(res.getRaw("steps")).forEach((sid, idx) => {
        const sec = opDoc.getSubResource(sid);
        if (!sec) return;
        const imgPath = opDoc.resolveExtPath(sec.getRaw("image"));
        opening.steps.push({
          sub_id: sid,
          index: idx + 1,
          kind: sec.getInt("kind", 1),
          speaker: sec.getString("speaker"),
          text: sec.getString("text"),
          text_shake: sec.getBool("text_shake"),
          note: sec.getString("note"),
          image_path: imgPath,
          image_url: urlOf(imgPath),
        });
      });
    }

    // Field floors & timeline
    const floors = [];
    const fieldFiles = Array.from(fileMap.keys()).filter((p) => p.startsWith("assets/data/field/") && p.endsWith(".tres")).sort();
    for (const rel of fieldFiles) {
      const raw = fileMap.get(rel) || "";
      if (!raw.includes('script_class="FieldData"')) continue;
      const fname = rel.split("/").pop();
      const doc = getDoc(rel);
      if (!doc) continue;
      const res = doc.getResource();

      const people = parseGdSubRefs(res.getRaw("people"))
        .map((pid) => {
          const psec = doc.getSubResource(pid);
          if (!psec) return null;
          const questions = parseGdSubRefs(psec.getRaw("questions"))
            .map((qid) => {
              const qsec = doc.getSubResource(qid);
              if (!qsec) return null;
              return {
                sub_id: qid,
                id: qsec.getStringName("id", qid),
                label: qsec.getString("label"),
                label_shake: qsec.getBool("label_shake"),
                lines: qsec.getStringArray("lines")[0],
                lines_shake: qsec.getIntArray("lines_shake"), lines_ids: qsec.getStringArray("lines_ids")[0],
                variant_lines_shake: qsec.getIntArray("variant_lines_shake"), variant_lines_ids: qsec.getStringArray("variant_lines_ids")[0],
                post_clue_lines_shake: qsec.getIntArray("post_clue_lines_shake"), post_clue_lines_ids: qsec.getStringArray("post_clue_lines_ids")[0],
                variant_lines: qsec.getStringArray("variant_lines")[0],
                post_clue_lines: qsec.getStringArray("post_clue_lines")[0],
                has_variant: qsec.getRaw("variant_lines") !== null,
                has_post_clue: qsec.getRaw("post_clue_lines") !== null,
                evidence_id: qsec.getStringName("evidence_id"),
                record_id: qsec.getStringName("record_id"),
                clue_path: doc.resolveExtPath(qsec.getRaw("clue")),
                first_phase: qsec.getInt("first_phase", 0),
                last_phase: qsec.getInt("last_phase", 0),
                required_clue: qsec.getStringName("required_clue"),
              };
            })
            .filter(Boolean);
          return {
            sub_id: pid,
            id: psec.getStringName("id", pid),
            display_name: psec.getString("display_name"),
            first_phase: psec.getInt("first_phase", 1),
            last_phase: psec.getInt("last_phase", 0),
            appear_clue: psec.getStringName("appear_clue"),
            return_clue: psec.getStringName("return_clue"),
            intro_clue_path: doc.resolveExtPath(psec.getRaw("intro_clue")),
            greeting_lines: psec.getStringArray("greeting_lines")[0],
            leave_lines: psec.getStringArray("leave_lines")[0],
            greeting_lines_shake: psec.getIntArray("greeting_lines_shake"), greeting_lines_ids: psec.getStringArray("greeting_lines_ids")[0],
            leave_lines_shake: psec.getIntArray("leave_lines_shake"), leave_lines_ids: psec.getStringArray("leave_lines_ids")[0],
            resume_line: psec.getString("resume_line"),
            resume_line_shake: psec.getBool("resume_line_shake"),
            farewell_lines: psec.getStringArray("farewell_lines")[0],
            farewell_lines_shake: psec.getIntArray("farewell_lines_shake"), farewell_lines_ids: psec.getStringArray("farewell_lines_ids")[0],
            repeat_line: psec.getString("repeat_line"),
            repeat_line_shake: psec.getBool("repeat_line_shake"),
            questions,
          };
        })
        .filter(Boolean);

      const objects = parseGdSubRefs(res.getRaw("objects"))
        .map((oid) => {
          const osec = doc.getSubResource(oid);
          if (!osec) return null;
          const phase_states = parseGdSubRefs(osec.getRaw("phase_states"))
            .map((sid) => {
              const ssec = doc.getSubResource(sid);
              if (!ssec) return null;
              return {
                sub_id: sid,
                first_phase: ssec.getInt("first_phase", 1),
                last_phase: ssec.getInt("last_phase", 0),
                required_clue: ssec.getStringName("required_clue"),
                gives_evidence: ssec.getBool("gives_evidence", false),
                photo_shot_id: ssec.getStringName("photo_shot_id"),
                line: ssec.getString("line"),
                line_shake: ssec.getBool("line_shake"),
                result_lines: ssec.getStringArray("result_lines")[0],
                result_lines_shake: ssec.getIntArray("result_lines_shake"), result_lines_ids: ssec.getStringArray("result_lines_ids")[0],
                has_result_lines: ssec.getRaw("result_lines") !== null,
              };
            })
            .filter(Boolean);
          return {
            sub_id: oid,
            id: osec.getStringName("id", oid),
            display_name: osec.getString("display_name"),
            lines: osec.getStringArray("lines")[0],
            lines_shake: osec.getIntArray("lines_shake"), lines_ids: osec.getStringArray("lines_ids")[0],
            repeat_line: osec.getString("repeat_line"),
            repeat_line_shake: osec.getBool("repeat_line_shake"),
            empty_refill_line: osec.getString("empty_refill_line"),
            empty_refill_line_shake: osec.getBool("empty_refill_line_shake"),
            has_empty_refill_line: osec.getRaw("empty_refill_line") !== null,
            clue_path: doc.resolveExtPath(osec.getRaw("clue")),
            needs_photo: osec.getBool("needs_photo", false),
            film_refill: osec.getInt("film_refill", 0),
            outline_door: osec.getStringName("outline_door"),
            opens_from_phase: osec.getInt("opens_from_phase", 0),
            opens_with_clue: osec.getStringName("opens_with_clue"),
            phase_states,
          };
        })
        .filter(Boolean);

      floors.push({
        file: rel,
        floor_id: res.getStringName("floor_id", fname),
        floor_label: res.getString("floor_label", fname),
        people,
        objects,
      });
    }

    const tlRel = fieldFiles.find((p) => (fileMap.get(p) || "").includes('script_class="FieldTimeline"')) || "assets/data/field/timeline.tres";
    const timeline = { file: tlRel, phases: [], cutscenes: [], final_lines: [], final_lines_shake: [], final_lines_ids: [] };
    const tlDoc = getDoc(tlRel);
    if (tlDoc) {
      const res = tlDoc.getResource();
      timeline.final_lines = res.getStringArray("final_lines")[0] || [];
      timeline.final_lines_shake = res.getIntArray("final_lines_shake");
      timeline.final_lines_ids = res.getStringArray("final_lines_ids")[0];
      parseGdSubRefs(res.getRaw("phases")).forEach((pid) => {
        const sec = tlDoc.getSubResource(pid);
        if (sec) {
          timeline.phases.push({
            sub_id: pid,
            time_label: sec.getString("time_label"),
            transition_lines: sec.getStringArray("transition_lines")[0],
            transition_lines_shake: sec.getIntArray("transition_lines_shake"),
            transition_lines_ids: sec.getStringArray("transition_lines_ids")[0],
            card_line: sec.getString("card_line"),
            required_clues: scanQuotedStrings(sec.getRaw("required_clues") || ""),
          });
        }
      });
      parseGdSubRefs(res.getRaw("cutscenes")).forEach((cid) => {
        const sec = tlDoc.getSubResource(cid);
        if (sec) {
          timeline.cutscenes.push({
            sub_id: cid,
            phase: sec.getInt("phase", 1),
            floor_id: sec.getStringName("floor_id"),
            clue_path: tlDoc.resolveExtPath(sec.getRaw("clue")),
            speaker: sec.getString("speaker"),
            lines: sec.getStringArray("lines")[0],
            lines_shake: sec.getIntArray("lines_shake"),
            lines_ids: sec.getStringArray("lines_ids")[0],
            photo_card_caption: sec.getString("photo_card_caption"),
            photo_shot_id: sec.getStringName("photo_shot_id"),
            picture_urls: Array.from((sec.getRaw("pictures") || "").matchAll(/ExtResource\("[^"]+"\)/g), (m) => urlOf(tlDoc.resolveExtPath(m[0]))),
          });
        }
      });
    }

    // 증거를 얻을 때와 사진을 찍을 때의 문구 (현장 취재 > 획득 · 촬영 문구, 사물 카드)
    const findByClass = (dir, cls) =>
      Array.from(fileMap.keys())
        .filter((p) => p.startsWith(dir) && p.endsWith(".tres"))
        .sort()
        .find((p) => (fileMap.get(p) || "").includes(`script_class="${cls}"`)) || "";
    const buildingRel = findByClass("assets/data/field/", "BuildingData");
    const buildingDoc = buildingRel ? getDoc(buildingRel) : null;
    const startFloorId = buildingDoc ? buildingDoc.getResource().getStringName("start_floor_id") : "";
    const startFloor = floors.find((f) => f.floor_id === startFloorId) || floors[0];
    const cardRel = findByClass("assets/data/clue_card/", "ClueCardTuning");
    const photoRel = findByClass("assets/data/photo/", "PhotoTuning");
    const boardRel = findByClass("assets/data/board/", "BoardData");

    // [묶음, 파일, 속성, 화면 이름, 여러 줄인지]
    const ACQUIRE_FIELDS = [
      ["획득 카드", cardRel, "photo_title", "사진을 얻었을 때 카드 제목", false],
      ["획득 카드", cardRel, "memo_title", "메모를 얻었을 때 카드 제목", false],
      ["획득 카드", cardRel, "band_format", "카드 띠 모양 (앞 %s = 제목, 뒤 %s = 증거 이름)", false],
      ["획득 카드", cardRel, "hint_text", "카드를 닫을 수 있을 때 안내", false],
      ["수첩 알림", startFloor && startFloor.file, "clue_notice_format", "증거를 얻었을 때 (%s = 증거 이름)", false],
      ["수첩 알림", startFloor && startFloor.file, "person_notice_format", "인물이 수첩에 적힐 때 (%s = 인물 이름)", false],
      ["수첩 알림", startFloor && startFloor.file, "film_notice_format", "필름을 구했을 때 (%d = 장 수)", false],
      ["소지품", boardRel, "sheet_title", "소지품 버튼과 화면 제목", false],
      ["소지품", boardRel, "tab_notebook_text", "수첩 탭 이름", false],
      ["소지품", boardRel, "tab_recorder_text", "녹음기 탭 이름", false],
      ["소지품", boardRel, "tab_photo_text", "사진첩 탭 이름", false],
      ["소지품", boardRel, "tab_manuscript_text", "원고지 탭 이름", false],
      ["소지품", boardRel, "empty_notebook_text", "수첩 탭이 비었을 때", false],
      ["소지품", boardRel, "empty_recorder_text", "녹음기 탭이 비었을 때", false],
      ["소지품", boardRel, "recorder_play_text", "녹음 재생 버튼", false],
      ["소지품", boardRel, "recorder_pause_text", "재생 중인 녹음을 멈추는 버튼", false],
      ["소지품", boardRel, "recorder_unheard_text", "아직 듣지 않은 녹음의 안내", false],
      ["소지품", boardRel, "empty_photo_text", "사진첩 탭이 비었을 때", false],
      ["원고지 버튼", startFloor && startFloor.file, "write_manuscript_text", "현장 화면 오른쪽 아래 버튼 (다음 시간대로)", false],
      ["사건 발생", startFloor && startFloor.file, "scream_text", "비명", false],
      ["사진 찍기", photoRel, "prompt_focus", "찍을 때 안내 (단계마다 따로 정하지 않으면)", false],
      ["사진 찍기", photoRel, "success_line", "잘 찍었을 때 (사진마다 따로 정하지 않으면)", true],
      ["사진 찍기", photoRel, "fail_line", "놓쳤을 때 (사진마다 따로 정하지 않으면)", true],
      ["사진 찍기", photoRel, "composition_fail_line", "핵심이 사진 틀에 다 안 들어왔을 때", true],
      ["사진 찍기", photoRel, "film_empty_text", "필름이 다 떨어졌을 때", true],
      ["사진 찍기", photoRel, "film_format", "남은 필름 표시 (%d = 장 수)", false],
      ["사진 찍기", photoRel, "stage_progress_format", "단계 표시 (앞 %d = 지금 단계, 뒤 %d = 단계 수)", false],
      ["사진 찍기", photoRel, "failed_name_format", "같은 곳에서 또 찍은 사진 이름 (%s = 증거 이름, %d = 번호)", false],
      ["사진 찍기 버튼", photoRel, "shutter_text", "찍기", false],
      ["사진 찍기 버튼", photoRel, "retry_text", "다시 찍기", false],
      ["사진 찍기 버튼", photoRel, "quit_text", "그만두기", false],
      ["사진 찍기 버튼", photoRel, "continue_text", "현장으로 돌아가기", false],
    ];
    const acquire_texts = [];
    for (const [group, rel, prop, label, multiline] of ACQUIRE_FIELDS) {
      const doc = rel ? getDoc(rel) : null;
      if (!doc) continue;
      const raw = doc.getResource().getRaw(prop);
      if (raw === null) continue;
      const item = { group, file: rel, section: "__resource__", prop, label, multiline, value: parseGdString(raw) };
      if (prop === "scream_text") item.shake = doc.getResource().getBool("scream_text_shake");
      acquire_texts.push(item);
    }

    const photo_shots = { file: photoRel, shots: [] };
    const photoDoc = photoRel ? getDoc(photoRel) : null;
    if (photoDoc) {
      parseGdSubRefs(photoDoc.getResource().getRaw("shots")).forEach((sid) => {
        const sec = photoDoc.getSubResource(sid);
        if (!sec) return;
        photo_shots.shots.push({
          sub_id: sid,
          object_id: sec.getStringName("object_id"),
          clue_path: photoDoc.resolveExtPath(sec.getRaw("clue")),
          success_line: sec.getString("success_line"),
          monologue_lines: sec.getStringArray("monologue_lines")[0],
          monologue_lines_shake: sec.getIntArray("monologue_lines_shake"),
          monologue_lines_ids: sec.getStringArray("monologue_lines_ids")[0],
          monologue_speaker: sec.getString("monologue_speaker"),
          stages: parseGdSubRefs(sec.getRaw("stages"))
            .map((tid) => {
              const tsec = photoDoc.getSubResource(tid);
              return tsec ? { sub_id: tid, label: tsec.getString("label"), pass_line: tsec.getString("pass_line") } : null;
            })
            .filter(Boolean),
        });
      });
    }

    // Interviews
    const sessions = [];
    const ivFiles = Array.from(fileMap.keys()).filter((p) => p.startsWith("assets/data/interviews/") && p.endsWith(".tres")).sort();
    for (const rel of ivFiles) {
      const raw = fileMap.get(rel) || "";
      if (!raw.includes('script_class="InterviewData"')) continue;
      const fname = rel.split("/").pop();
      const doc = getDoc(rel);
      if (!doc) continue;
      const res = doc.getResource();
      const statements = parseGdSubRefs(res.getRaw("statements"))
        .map((sid) => {
          const ssec = doc.getSubResource(sid);
          if (!ssec) return null;
          const challenges = parseGdSubRefs(ssec.getRaw("challenges"))
            .map((cid) => {
              const csec = doc.getSubResource(cid);
              if (!csec) return null;
              let follow_up = null;
              const fuRefs = parseGdSubRefs(csec.getRaw("follow_up"));
              if (fuRefs.length > 0) {
                const fsec = doc.getSubResource(fuRefs[0]);
                if (fsec) {
                  const witnesses = parseGdSubRefs(fsec.getRaw("witnesses"))
                    .map((wid) => {
                      const wsec = doc.getSubResource(wid);
                      if (!wsec) return null;
                      return {
                        sub_id: wid,
                        id: wsec.getStringName("id", wid),
                        text: wsec.getString("text"),
                        is_correct: wsec.getBool("is_correct", false),
                        suspect_scores: wsec.getScoreDict("suspect_scores"),
                        success_line: wsec.getString("success_line"),
                        detective_line: wsec.getString("detective_line"),
                        reporter_lines: wsec.getStringArray("reporter_lines")[0],
                        ...wsec.getShakeFlags("success_line", "detective_line"),
                        ...wsec.getShakeLines("reporter_lines"),
                      };
                    })
                    .filter(Boolean);
                  follow_up = {
                    sub_id: fuRefs[0],
                    prompt_line: fsec.getString("prompt_line"),
                    witness_option_text: fsec.getString("witness_option_text"),
                    present_option_text: fsec.getString("present_option_text"),
                    witness_prompt: fsec.getString("witness_prompt"),
                    same_clue_line: fsec.getString("same_clue_line"),
                    present_clue_id: fsec.getStringName("present_clue_id"),
                    present_reporter_lines: fsec.getStringArray("present_reporter_lines")[0],
                    present_success_line: fsec.getString("present_success_line"),
                    ...fsec.getShakeFlags("prompt_line", "witness_prompt", "same_clue_line", "present_success_line"),
                    ...fsec.getShakeLines("present_reporter_lines"),
                    suspect_scores: fsec.getScoreDict("suspect_scores"),
                    witnesses,
                  };
                }
              }
              const quiz_options = parseGdSubRefs(csec.getRaw("quiz_options"))
                .map((qid) => {
                  const qsec = doc.getSubResource(qid);
                  if (!qsec) return null;
                  return {
                    sub_id: qid,
                    id: qsec.getStringName("id", qid),
                    text: qsec.getString("text"),
                    is_correct: qsec.getBool("is_correct", false),
                    suspect_scores: qsec.getScoreDict("suspect_scores"),
                    success_line: qsec.getString("success_line"),
                    detective_line: qsec.getString("detective_line"),
                    reporter_lines: qsec.getStringArray("reporter_lines")[0],
                    ...qsec.getShakeFlags("text", "success_line", "detective_line"),
                    ...qsec.getShakeLines("reporter_lines"),
                  };
                })
                .filter(Boolean);
              return {
                sub_id: cid,
                clue_id: csec.getStringName("clue_id"),
                reaction_line: csec.getString("reaction_line"),
                reveal_statement_id: csec.getStringName("reveal_statement_id"),
                also_reveal_statement_id: csec.getStringName("also_reveal_statement_id"),
                reveal_info: csec.getString("reveal_info"),
                suspect_scores: csec.getScoreDict("suspect_scores"),
                follow_up,
                quiz_prompt: csec.getString("quiz_prompt"),
                ...csec.getShakeFlags("reaction_line", "quiz_prompt"),
                quiz_options,
                is_quiz: quiz_options.length > 0,
                point_id: csec.getStringName("point_id"),
                correct_phrases: csec.getStringArray("correct_phrases")[0],
                correct_lines: csec.getStringArray("correct_lines")[0],
              };
            })
            .filter(Boolean);
          return {
            sub_id: sid,
            id: ssec.getStringName("id", sid),
            line: ssec.getString("line"),
            ask_again_line: ssec.getString("ask_again_line"),
            has_ask_again_line: ssec.getRaw("ask_again_line") !== null,
            skip_answer: ssec.getString("skip_answer"),
            has_skip_answer: ssec.getRaw("skip_answer") !== null,
            is_hidden: ssec.getBool("is_hidden", false),
            blocks_advance_until_resolved: ssec.getBool("blocks_advance_until_resolved", false),
            blocks_advance_line: ssec.getString("blocks_advance_line"),
            has_blocks_advance_line: ssec.getRaw("blocks_advance_line") !== null,
            ...ssec.getShakeFlags("line", "ask_again_line", "skip_answer", "blocks_advance_line"),
            withheld_at_attitude: ssec.getInt("withheld_at_attitude", 0),
            challenges,
          };
        })
        .filter(Boolean);

      const choices = parseGdSubRefs(res.getRaw("choices"))
        .map((chid) => {
          const chsec = doc.getSubResource(chid);
          if (!chsec) return null;
          return {
            sub_id: chid,
            id: chsec.getStringName("id", chid),
            question: chsec.getString("question"),
            answer_line: chsec.getString("answer_line"),
            ...chsec.getShakeFlags("question", "answer_line"),
            available_after_statement_id: chsec.getStringName("available_after_statement_id"),
            reveal_statement_id: chsec.getStringName("reveal_statement_id"),
            suspect_scores: chsec.getScoreDict("suspect_scores"),
          };
        })
        .filter(Boolean);

      const baseName = fname.replace(/\.tres$/, "");
      const detName = res.getString("detective_name");
      let friendlyTitle = baseName;
      if (baseName.includes("detective")) {
        friendlyTitle = `형사 면담${detName ? ` (${detName})` : ""}`;
      } else if (detName) {
        friendlyTitle = `${detName} — ${baseName}`;
      }

      sessions.push({
        file: rel,
        filename: fname,
        title: friendlyTitle,
        detective_name: res.getString("detective_name"),
        wrong_reaction_line: res.getString("wrong_reaction_line"),
        already_resolved_line: res.getString("already_resolved_line"),
        closing_line: res.getString("closing_line"),
        initial_suspect_scores: res.getScoreDict("initial_suspect_scores"),
        near_miss_allowance: res.getInt("near_miss_allowance", 0),
        wrong_point_line: res.getString("wrong_point_line"),
        ...res.getShakeFlags("wrong_reaction_line", "already_resolved_line", "closing_line", "wrong_point_line"),
        statements,
        choices,
      });
    }

    const attRel = "assets/data/interviews/attitude_tuning.tres";
    const attitude = { file: attRel, accusation_line: "", withhold_level: 4, levels: [] };
    const attDoc = getDoc(attRel);
    if (attDoc) {
      const attRes = attDoc.getResource();
      attitude.accusation_line = attRes.getString("accusation_line");
      attitude.accusation_line_shake = attRes.getBool("accusation_line_shake");
      attitude.withhold_level = attRes.getInt("withhold_level", 4);
      // 태도 단계(1~5): 파일에 적힌 순서
      attitude.levels = attDoc.sections
        .filter((sec) => sec.kind !== "resource" && sec.id && sec.getRaw("level_name") !== null)
        .map((sec) => ({
          sub_id: sec.id,
          level_name: sec.getString("level_name"),
          wrong_line: sec.getString("wrong_line"),
          repeat_line: sec.getString("repeat_line"),
          ...sec.getShakeFlags("wrong_line", "repeat_line"),
        }));
    }

    // Court (match script_class="CourtData" so eunha_front_page.tres doesn't sort ahead of eunha_trial.tres)
    const courtCandidates = Array.from(fileMap.keys()).filter((p) => p.startsWith("assets/data/court/") && p.endsWith(".tres")).sort();
    const courtRel =
      courtCandidates.find((p) => (fileMap.get(p) || "").includes('script_class="CourtData"')) ||
      courtCandidates.find((p) => !p.includes("front_page")) ||
      "assets/data/court/trial.tres";
    const court = { file: courtRel, stages: [], endings: [], investigation: null };
    const cDoc = getDoc(courtRel);
    if (cDoc) {
      const res = cDoc.getResource();
      court.transcript_title = res.getString("transcript_title");
      court.transcript_round_format = res.getString("transcript_round_format");
      parseGdSubRefs(res.getRaw("stages")).forEach((sid) => {
        const sec = cDoc.getSubResource(sid);
        if (!sec) return;
        court.stages.push({
          sub_id: sid,
          round_number: sec.getInt("round_number", 1),
          is_key_witness: sec.getBool("is_key_witness", false),
          requires_broken_stage: sec.getInt("requires_broken_stage", -1),
          witness_name: sec.getString("witness_name"),
          call_reason_line: sec.getString("call_reason_line"),
          testimony_text: sec.getString("testimony_text"),
          prosecutor_line_broken: sec.getString("prosecutor_line_broken"),
          fallback_prosecutor_line_broken: sec.getString("fallback_prosecutor_line_broken"),
          evidence_lines: sec.getStringArray("evidence_lines")[0],
          optional_evidence_lines: sec.getStringArray("optional_evidence_lines")[0],
          fallback_evidence_lines: sec.getStringArray("fallback_evidence_lines")[0],
          missing_lines: sec.getStringArray("missing_lines")[0],
          has_missing_lines: sec.getRaw("missing_lines") !== null,
          missing_wrong_lines: sec.getStringArray("missing_wrong_lines")[0],
          has_missing_wrong_lines: sec.getRaw("missing_wrong_lines") !== null,
          fallback_missing_lines: sec.getStringArray("fallback_missing_lines")[0],
          has_fallback_missing_lines: sec.getRaw("fallback_missing_lines") !== null,
          fallback_wrong_line: sec.getString("fallback_wrong_line"),
          prosecutor_line_standing: sec.getString("prosecutor_line_standing"),
          correct_line: sec.getString("correct_line"),
          link_line: sec.getString("link_line"),
          wrong_line: sec.getString("wrong_line"),
          correct_clue_ids: scanQuotedStrings(sec.getRaw("correct_clue_ids") || ""),
          optional_clue_ids: scanQuotedStrings(sec.getRaw("optional_clue_ids") || ""),
          evolutions: parseGdSubRefs(sec.getRaw("evolutions"))
            .map((eid) => {
              const esec = cDoc.getSubResource(eid);
              if (!esec) return null;
              return {
                sub_id: eid,
                clue_id: esec.getStringName("clue_id"),
                required_clue_ids: scanQuotedStrings(esec.getRaw("required_clue_ids") || ""),
                display_name: esec.getString("display_name"),
                content_line: esec.getString("content_line"),
                prosecutor_line: esec.getString("prosecutor_line"),
                ...esec.getShakeFlags("prosecutor_line"),
              };
            })
            .filter(Boolean),
          ...sec.getShakeFlags("fallback_wrong_line", "call_reason_line", "link_line", "testimony_text", "prosecutor_line_broken", "fallback_prosecutor_line_broken", "prosecutor_line_standing", "correct_line", "wrong_line"),
          ...sec.getShakeLines("evidence_lines", "optional_evidence_lines", "fallback_evidence_lines", "missing_lines", "missing_wrong_lines", "fallback_missing_lines"),
        });
      });

      const parseEnding = (eid, sec, is_unlisted) => ({
        sub_id: eid,
        id: sec.getStringName("id", eid),
        title: sec.getString("title"),
        text: sec.getString("text"),
        requires_culprit_caught: sec.getBool("requires_culprit_caught", false),
        requires_manuscript_correct: sec.getBool("requires_manuscript_correct", false),
        required_clue_ids: scanQuotedStrings(sec.getRaw("required_clue_ids") || ""),
        allows_interview_return: sec.getBool("allows_interview_return", false),
        is_unlisted,
      });

      const seenEndings = new Set();
      parseGdSubRefs(res.getRaw("endings")).forEach((eid) => {
        const sec = cDoc.getSubResource(eid);
        if (!sec) return;
        seenEndings.add(eid);
        court.endings.push(parseEnding(eid, sec, false));
      });

      const invRefs = parseGdSubRefs(res.getRaw("investigation"));
      if (invRefs.length > 0) {
        const isec = cDoc.getSubResource(invRefs[0]);
        if (isec) {
          const unlistedRefs = parseGdSubRefs(isec.getRaw("unlisted_ending"));
          const wrongRules = parseGdSubRefs(isec.getRaw("wrong_suspect_rules"))
            .map((rid) => {
              const rsec = cDoc.getSubResource(rid);
              if (!rsec) return null;
              const endRefs = parseGdSubRefs(rsec.getRaw("ending"));
              return {
                sub_id: rid,
                suspect_clue_id: rsec.getStringName("suspect_clue_id"),
                trigger_mode: rsec.getInt("trigger_mode", 0),
                clue_id: rsec.getStringName("clue_id"),
                announce_line: rsec.getString("announce_line"),
                ending_sub_id: endRefs[0] || "",
              };
            })
            .filter(Boolean);
          court.investigation = {
            sub_id: invRefs[0],
            culprit_clue_id: isec.getStringName("culprit_clue_id"),
            culprit_evidence_clue_ids: scanQuotedStrings(isec.getRaw("culprit_evidence_clue_ids") || ""),
            min_culprit_evidence: isec.getInt("min_culprit_evidence", 1),
            wrong_suspect_clue_id: isec.getStringName("wrong_suspect_clue_id"),
            unlisted_ending_sub_id: unlistedRefs[0] || "",
            wrong_suspect_rules: wrongRules,
            secret_statement_ids: scanQuotedStrings(isec.getRaw("secret_statement_ids") || ""),
            announce_line_culprit: isec.getString("announce_line_culprit"),
            announce_line_wrong: isec.getString("announce_line_wrong"),
            wrong_game_over_message: isec.getString("wrong_game_over_message"),
          };
          unlistedRefs.forEach((ueid) => {
            if (seenEndings.has(ueid)) return;
            const usec = cDoc.getSubResource(ueid);
            if (usec) {
              seenEndings.add(ueid);
              court.endings.push(parseEnding(ueid, usec, true));
            }
          });
        }
      }
    }

    // 법정 화면 글과 증거 카드의 짧은 이름 (court_trigger_tuning.tres, 스토리 132)
    const screenRel = "assets/data/ui/court_trigger_tuning.tres";
    court.screen = { file: screenRel, texts: {}, cards: [] };
    const scDoc = getDoc(screenRel);
    if (scDoc) {
      const res = scDoc.getResource();
      for (const [prop] of COURT_SCREEN_TEXTS) court.screen.texts[prop] = res.getString(prop);
      parseGdSubRefs(res.getRaw("cards")).forEach((sid) => {
        const sec = scDoc.getSubResource(sid);
        if (!sec) return;
        court.screen.cards.push({
          sub_id: sid,
          clue_id: sec.getStringName("clue_id"),
          card_name: sec.getString("card_name"),
          fact_line: sec.getString("fact_line"),
        });
      });
    }

    // Rediscovery (RecordPoint, RediscoveryItem, CourtKeyword)
    const rdCandidates = Array.from(fileMap.keys()).filter((p) => p.startsWith("assets/data/rediscovery/") && p.endsWith(".tres")).sort();
    const rdRel =
      rdCandidates.find((p) => (fileMap.get(p) || "").includes('script_class="RediscoveryData"')) ||
      rdCandidates[0] ||
      "assets/data/rediscovery/eunha_rediscovery.tres";
    const rediscovery = { file: rdRel, exists: false, wind_step_seconds: 0.35, title_recording: "", title_memo: "", points: [], items: [], keywords: [], memo_marks: {} };
    const rdDoc = getDoc(rdRel);
    if (rdDoc) {
      rediscovery.exists = true;
      const res = rdDoc.getResource();
      rediscovery.wind_step_seconds = res.getFloat("wind_step_seconds", 0.35);
      rediscovery.memo_marks = res.getStringDict("memo_marks");
      rediscovery.title_recording = res.getString("title_recording");
      rediscovery.title_memo = res.getString("title_memo");
      rediscovery.points = parseGdSubRefs(res.getRaw("points"))
        .map((pid) => {
          const sec = rdDoc.getSubResource(pid);
          if (!sec) return null;
          return {
            sub_id: pid,
            point_id: sec.getStringName("point_id", pid),
            evidence_id: sec.getStringName("evidence_id"),
            kind: sec.getInt("kind", 0),
            text: sec.getString("text"),
          };
        })
        .filter(Boolean);
      rediscovery.items = parseGdSubRefs(res.getRaw("items"))
        .map((iid) => {
          const sec = rdDoc.getSubResource(iid);
          if (!sec) return null;
          return {
            sub_id: iid,
            evidence_id: sec.getStringName("evidence_id"),
            triggers: scanQuotedStrings(sec.getRaw("triggers") || ""),
            display_name: sec.getString("display_name"),
            memo_text: sec.getString("memo_text"),
          };
        })
        .filter(Boolean);
      rediscovery.keywords = parseGdSubRefs(res.getRaw("keywords"))
        .map((kid) => {
          const sec = rdDoc.getSubResource(kid);
          if (!sec) return null;
          return {
            sub_id: kid,
            id: sec.getStringName("id", kid),
            text: sec.getString("text"),
            match_text: sec.getString("match_text"),
            stage_index: sec.getInt("stage_index", 0),
          };
        })
        .filter(Boolean);
    }

    // Manuscript (time-slot manuscript paragraphs, blanks, chips)
    const msCandidates = Array.from(fileMap.keys()).filter((p) => p.startsWith("assets/data/manuscript/") && p.endsWith(".tres")).sort();
    const msRel =
      msCandidates.find((p) => (fileMap.get(p) || "").includes('script_class="ManuscriptData"')) ||
      msCandidates[0] ||
      "assets/data/manuscript/eunha_manuscript.tres";
    const manuscript = { file: msRel, exists: false, blanks_per_paragraph: 3, look_around_text: "", next_text: "", paragraphs: [] };
    const msDoc = getDoc(msRel);
    if (msDoc) {
      manuscript.exists = true;
      const res = msDoc.getResource();
      manuscript.blanks_per_paragraph = res.getInt("blanks_per_paragraph", 3);
      manuscript.look_around_text = res.getString("look_around_text");
      manuscript.next_text = res.getString("next_text");
      manuscript.paragraphs = parseGdSubRefs(res.getRaw("paragraphs"))
        .map((pid) => {
          const psec = msDoc.getSubResource(pid);
          if (!psec) return null;
          const blanks = parseGdSubRefs(psec.getRaw("blanks"))
            .map((bid) => {
              const bsec = msDoc.getSubResource(bid);
              if (!bsec) return null;
              return {
                sub_id: bid,
                kind: bsec.getInt("kind", 0),
                correct_chip_id: bsec.getStringName("correct_chip_id"),
              };
            })
            .filter(Boolean);
          const chips = parseGdSubRefs(psec.getRaw("chips"))
            .map((cid) => {
              const csec = msDoc.getSubResource(cid);
              if (!csec) return null;
              return {
                sub_id: cid,
                kind: csec.getInt("kind", 0),
                id: csec.getStringName("id", cid),
                text: csec.getString("text"),
                unlock: csec.getInt("unlock", 0),
                unlock_target: csec.getStringName("unlock_target"),
              };
            })
            .filter(Boolean);
          return {
            sub_id: pid,
            id: psec.getStringName("id", pid),
            opens_after_phase: psec.getInt("opens_after_phase", 1),
            template: psec.getString("template"),
            blanks,
            chips,
          };
        })
        .filter(Boolean);
    }

    // Front page layout & aftermath ending
    const fpRel =
      courtCandidates.find((p) => (fileMap.get(p) || "").includes('script_class="FrontPageData"')) ||
      courtCandidates.find((p) => p.includes("front_page")) ||
      "assets/data/court/eunha_front_page.tres";
    const front_page = {
      file: fpRel,
      exists: false,
      axes: ["power", "drama", "ensemble", "unconfirmed"],
      headline_slots: 2,
      vote_headline: 2,
      vote_photo: 1,
      vote_paragraph: 1,
      no_draft_text: "취재 초고 없음",
      blank_text: "□",
      words: [],
      photos: [],
      paragraphs: [],
      aftermaths: [],
      default_aftermaths: [],
    };
    const fpDoc = getDoc(fpRel);
    if (fpDoc) {
      front_page.exists = true;
      const res = fpDoc.getResource();
      const parsedAxes = scanQuotedStrings(res.getRaw("axes") || "");
      if (parsedAxes.length > 0) front_page.axes = parsedAxes;
      front_page.headline_slots = res.getInt("headline_slots", 2);
      front_page.vote_headline = res.getInt("vote_headline", 2);
      front_page.vote_photo = res.getInt("vote_photo", 1);
      front_page.vote_paragraph = res.getInt("vote_paragraph", 1);
      front_page.no_draft_text = res.getString("no_draft_text", "취재 초고 없음");
      front_page.blank_text = res.getString("blank_text", "□");
      front_page.words = parseGdSubRefs(res.getRaw("words"))
        .map((wid) => {
          const sec = fpDoc.getSubResource(wid);
          if (!sec) return null;
          return {
            sub_id: wid,
            id: sec.getStringName("id", wid),
            text: sec.getString("text"),
            axis: sec.getStringName("axis"),
            requires: scanQuotedStrings(sec.getRaw("requires") || ""),
          };
        })
        .filter(Boolean);
      front_page.photos = parseGdSubRefs(res.getRaw("photos"))
        .map((pid) => {
          const sec = fpDoc.getSubResource(pid);
          if (!sec) return null;
          return {
            sub_id: pid,
            clue_id: sec.getStringName("clue_id"),
            axis: sec.getStringName("axis"),
          };
        })
        .filter(Boolean);
      front_page.paragraphs = parseGdSubRefs(res.getRaw("paragraphs"))
        .map((pid) => {
          const sec = fpDoc.getSubResource(pid);
          if (!sec) return null;
          return {
            sub_id: pid,
            paragraph_id: sec.getStringName("paragraph_id"),
            axis: sec.getStringName("axis"),
          };
        })
        .filter(Boolean);
      const parseAftermath = (aid) => {
        const sec = fpDoc.getSubResource(aid);
        if (!sec) return null;
        return {
          sub_id: aid,
          axis: sec.getStringName("axis"),
          ending_ids: scanQuotedStrings(sec.getRaw("ending_ids") || ""),
          requires: scanQuotedStrings(sec.getRaw("requires") || ""),
          text: sec.getString("text"),
        };
      };
      front_page.aftermaths = parseGdSubRefs(res.getRaw("aftermaths")).map(parseAftermath).filter(Boolean);
      front_page.default_aftermaths = parseGdSubRefs(res.getRaw("default_aftermaths")).map(parseAftermath).filter(Boolean);
    }

    // Photo regions
    const prRel = "assets/data/photo/photo_regions.tres";
    const photo_regions = { file: prRel, tuning: {}, photos: [] };
    const prDoc = getDoc(prRel);
    if (prDoc) {
      const res = prDoc.getResource();
      photo_regions.tuning = {
        reask_line: res.getString("reask_line"),
        original_photo_hint_line: res.getString("original_photo_hint_line"),
        ...res.getShakeFlags("reask_line", "original_photo_hint_line"),
        exit_confirm_line: res.getString("exit_confirm_line"),
        exit_evidence_line: res.getString("exit_evidence_line"),
        loupe_hint_line: res.getString("loupe_hint_line"),
        loupe_miss_line: res.getString("loupe_miss_line"),
        loupe_point_hint_line: res.getString("loupe_point_hint_line"),
        loupe_unset_line: res.getString("loupe_unset_line"),
        loupe_set_line: res.getString("loupe_set_line"),
      };
      parseGdSubRefs(res.getRaw("photos")).forEach((setId) => {
        const setSec = prDoc.getSubResource(setId);
        if (!setSec) return;
        const regions = parseGdSubRefs(setSec.getRaw("regions"))
          .map((regId) => {
            const rsec = prDoc.getSubResource(regId);
            if (!rsec) return null;
            return {
              sub_id: regId,
              region_id: rsec.getStringName("region_id", regId),
              shape: rsec.getInt("shape", 0),
              rect: parseGdRect2(rsec.getRaw("rect")),
              circle_center: parseGdVec2(rsec.getRaw("circle_center")),
              circle_radius: rsec.getFloat("circle_radius", 0.1),
              crop_name: rsec.getString("crop_name"),
              memo_text: rsec.getString("memo_text"),
            };
          })
          .filter(Boolean);
        photo_regions.photos.push({ set_sub_id: setId, clue_id: setSec.getStringName("clue_id"), regions });
      });
    }

    const clueIdSet = new Set(clues.map((c) => c.id));
    const recorderEvidenceSet = new Set();
    for (const fl of floors) {
      for (const p of fl.people) {
        for (const q of p.questions) {
          if (q.evidence_id && !clueIdSet.has(q.evidence_id)) recorderEvidenceSet.add(q.evidence_id);
          if (q.record_id && !clueIdSet.has(q.record_id)) recorderEvidenceSet.add(q.record_id);
        }
      }
    }
    for (const s of sessions) {
      for (const st of s.statements) {
        for (const ch of st.challenges) {
          if (ch.clue_id && !clueIdSet.has(ch.clue_id)) recorderEvidenceSet.add(ch.clue_id);
        }
      }
    }

    // Auto-discover any text/string-array fields across all assets/data/*.tres not already covered by dedicated tabs
    const covered = new Set();
    const mark = (file, section, prop) => covered.add(`${file}|${section}|${prop}`);
    for (const c of clues) {
      for (const p of ["display_name", "description", "photo_caption", "person_note", "transcript_line", "memo_text"]) {
        mark(c.file, "__resource__", p);
      }
    }
    mark(opening.file, "__resource__", "reporter_speaker");
    for (const s of opening.steps) {
      for (const p of ["speaker", "text", "note"]) mark(opening.file, s.sub_id, p);
    }
    for (const fl of floors) {
      for (const p of fl.people) {
        for (const k of ["display_name", "greeting_lines", "leave_lines", "resume_line", "farewell_lines", "repeat_line"]) {
          mark(fl.file, p.sub_id, k);
        }
        for (const q of p.questions) {
          for (const k of ["label", "lines", "variant_lines", "post_clue_lines"]) mark(fl.file, q.sub_id, k);
        }
      }
      for (const o of fl.objects) {
        for (const k of ["display_name", "lines", "repeat_line", "empty_refill_line"]) mark(fl.file, o.sub_id, k);
        for (const st of o.phase_states) {
          for (const k of ["line", "result_lines"]) mark(fl.file, st.sub_id, k);
        }
      }
    }
    for (const ph of timeline.phases) {
      for (const k of ["time_label", "transition_lines", "card_line"]) mark(timeline.file, ph.sub_id, k);
    }
    mark(timeline.file, "__resource__", "final_lines");
    for (const cs of timeline.cutscenes) {
      for (const k of ["speaker", "lines", "photo_card_caption"]) mark(timeline.file, cs.sub_id, k);
    }
    for (const t of acquire_texts) mark(t.file, t.section, t.prop);
    for (const sh of photo_shots.shots) {
      for (const k of ["success_line", "monologue_lines", "monologue_speaker"]) mark(photo_shots.file, sh.sub_id, k);
      for (const st of sh.stages) for (const k of ["label", "pass_line"]) mark(photo_shots.file, st.sub_id, k);
    }
    for (const sess of sessions) {
      for (const k of ["detective_name", "wrong_reaction_line", "already_resolved_line", "closing_line"]) {
        mark(sess.file, "__resource__", k);
      }
      for (const st of sess.statements) {
        for (const k of ["line", "ask_again_line", "skip_answer", "blocks_advance_line"]) mark(sess.file, st.sub_id, k);
        for (const ch of st.challenges) {
          for (const k of ["reaction_line", "reveal_info", "quiz_prompt"]) mark(sess.file, ch.sub_id, k);
          for (const q of ch.quiz_options || []) {
            for (const k of ["text", "detective_line", "reporter_lines"]) mark(sess.file, q.sub_id, k);
          }
          if (ch.follow_up) {
            const fu = ch.follow_up;
            for (const k of [
              "prompt_line", "witness_option_text", "present_option_text", "witness_prompt",
              "same_clue_line", "present_reporter_lines", "present_success_line",
            ]) {
              mark(sess.file, fu.sub_id, k);
            }
            for (const w of fu.witnesses || []) {
              for (const k of ["text", "detective_line", "reporter_lines"]) mark(sess.file, w.sub_id, k);
            }
          }
        }
      }
      for (const ch of sess.choices) {
        for (const k of ["question", "answer_line"]) mark(sess.file, ch.sub_id, k);
      }
    }
    mark(attitude.file, "__resource__", "accusation_line");
    for (const st of court.stages) {
      for (const k of [
        "witness_name", "testimony_text", "prosecutor_line_broken", "fallback_prosecutor_line_broken",
        "evidence_lines", "optional_evidence_lines", "fallback_evidence_lines",
        "missing_lines", "missing_wrong_lines", "fallback_missing_lines",
        "prosecutor_line_standing", "correct_line", "wrong_line", "call_reason_line", "link_line",
        "fallback_wrong_line",
      ]) {
        mark(court.file, st.sub_id, k);
      }
      for (const ev of st.evolutions || []) {
        for (const k of ["display_name", "content_line", "prosecutor_line"]) mark(court.file, ev.sub_id, k);
      }
    }
    for (const k of ["transcript_title", "transcript_round_format"]) mark(court.file, "__resource__", k);
    for (const [prop] of COURT_SCREEN_TEXTS) mark(court.screen.file, "__resource__", prop);
    for (const card of court.screen.cards) {
      for (const k of ["card_name", "fact_line"]) mark(court.screen.file, card.sub_id, k);
    }
    for (const ed of court.endings) {
      for (const k of ["title", "text"]) mark(court.file, ed.sub_id, k);
    }
    if (court.investigation) {
      for (const k of ["announce_line_culprit", "announce_line_wrong", "wrong_game_over_message"]) {
        mark(court.file, court.investigation.sub_id, k);
      }
      for (const r of court.investigation.wrong_suspect_rules || []) {
        mark(court.file, r.sub_id, "announce_line");
      }
    }
    if (rediscovery.exists) {
      for (const k of ["title_recording", "title_memo"]) mark(rediscovery.file, "__resource__", k);
      for (const p of rediscovery.points) mark(rediscovery.file, p.sub_id, "text");
      for (const it of rediscovery.items) {
        mark(rediscovery.file, it.sub_id, "display_name");
        mark(rediscovery.file, it.sub_id, "memo_text");
      }
      for (const kw of rediscovery.keywords) {
        mark(rediscovery.file, kw.sub_id, "text");
        mark(rediscovery.file, kw.sub_id, "match_text");
      }
    }
    if (manuscript.exists) {
      for (const k of ["look_around_text", "next_text"]) mark(manuscript.file, "__resource__", k);
      for (const para of manuscript.paragraphs) {
        mark(manuscript.file, para.sub_id, "template");
        for (const ch of para.chips) mark(manuscript.file, ch.sub_id, "text");
      }
    }
    if (front_page.exists) {
      mark(front_page.file, "__resource__", "no_draft_text");
      mark(front_page.file, "__resource__", "blank_text");
      for (const w of front_page.words) mark(front_page.file, w.sub_id, "text");
      for (const af of [...front_page.aftermaths, ...front_page.default_aftermaths]) mark(front_page.file, af.sub_id, "text");
    }
    for (const k of ["reask_line", "original_photo_hint_line", "exit_confirm_line", "exit_evidence_line",
      "loupe_hint_line", "loupe_miss_line", "loupe_point_hint_line", "loupe_unset_line", "loupe_set_line"]) {
      mark(photo_regions.file, "__resource__", k);
    }
    for (const ph of photo_regions.photos) {
      for (const reg of ph.regions) {
        for (const k of ["crop_name", "memo_text"]) mark(photo_regions.file, reg.sub_id, k);
      }
    }

    const IGNORED_KEYS = new Set([
      "id", "script", "path", "uid", "resource_name", "floor_id", "region_id", "clue_id",
      "evidence_id", "record_id", "required_clue", "source_clue_id", "person_id",
      "reveal_statement_id", "also_reveal_statement_id", "available_after_statement_id", "variant_until_clue",
      "return_clue", "appear_clue", "required_clues", "culprit_clue_id", "wrong_suspect_clue_id",
      "point_id", "correct_chip_id", "unlock_target", "paragraph_id", "axis",
      "correct_phrases", "correct_lines", ...LINE_ID_PROPS.map((prop) => `${prop}_ids`),
      "digit_syllables", "short_pause_marks", // 녹음 재생의 읽기 규칙이라 고칠 문구가 아니다
    ]);

    // 기타 문구에 있는 면담·법정 대사: [흔들림·진동] 체크가 붙어요
    const SHAKE_EXTRAS = new Set([
      "intro_line", "defense_rebuttal_line", "blocked_line",
    ]);

    const extra_texts = [];
    const allTresPaths = Array.from(fileMap.keys())
      .filter((p) => p.startsWith("assets/data/") && p.endsWith(".tres"))
      .sort();

    for (const rel of allTresPaths) {
      const doc = getDoc(rel);
      if (!doc) continue;
      const sectionsOut = [];
      for (const sec of doc.sections) {
        const secId = sec.kind === "resource" ? "__resource__" : sec.id;
        const fields = [];
        for (const line of sec.lines) {
          const m = RE_PROP.exec(line);
          if (!m) continue;
          const prop = m[1];
          const rawVal = m[2].trim();
          if (IGNORED_KEYS.has(prop) || prop.endsWith("_id") || prop.endsWith("_ids") || prop.endsWith("_path")) continue;
          if (covered.has(`${rel}|${secId}|${prop}`)) continue;

          if (rawVal.startsWith('"') && rawVal.endsWith('"')) {
            const val = parseGdString(rawVal);
            if (!val.trim()) continue;
            const field = { prop, kind: "string", value: val };
            if (SHAKE_EXTRAS.has(prop)) field.shake = sec.getBool(`${prop}_shake`);
            fields.push(field);
          } else if (
            (rawVal.startsWith("PackedStringArray(") && rawVal.endsWith(")")) ||
            (rawVal.startsWith("Array[String]([") && rawVal.endsWith("])"))
          ) {
            const [items, array_kind] = parseGdStringArray(rawVal);
            if (items.length === 0) continue;
            fields.push({ prop, kind: "string_array", array_kind, value: items });
          }
        }
        if (fields.length > 0) {
          sectionsOut.push({ section: secId, fields });
        }
      }
      if (sectionsOut.length > 0) {
        extra_texts.push({ file: rel, sections: sectionsOut });
      }
    }

    return {
      clues,
      opening,
      field: { floors, timeline },
      map_items: readMapItems(fileMap, floors),
      interviews: { sessions, attitude_tuning: attitude },
      court,
      rediscovery,
      manuscript,
      front_page,
      photo_regions,
      acquire_texts,
      photo_shots,
      extra_texts,
      meta: {
        clue_kind_labels: CLUE_KIND_LABELS,
        photo_subject_names: PHOTO_SUBJECT_NAMES,
        recorder_evidence_ids: Array.from(recorderEvidenceSet).sort(),
        picture_aspect: (1.0 - 2.0 * 0.07) / ((1.0 - 0.22) / 0.82 - 0.07),
        photo_print_source: fileMap.get("src/photo/photo_print.gd") || "",
        clue_script_source: fileMap.get("src/clues/clue.gd") || "",
      },
    };
  }

  // -------------------------------------------------------------------------
  // Apply Edits, Structural Ops, New Clues & Photo Region Updates
  // -------------------------------------------------------------------------
  function applyPhotoRegionsUpdate(doc, photos) {
    const res = doc.getResource();
    let setScriptId = "2_s";
    let regScriptId = "3_r";
    for (const ext of doc.extResources) {
      if (ext.path.endsWith("photo_region_set.gd")) setScriptId = ext.id;
      else if (ext.path.endsWith("photo_region.gd")) regScriptId = ext.id;
    }

    const oldSubIds = doc.sections.filter((s) => s.kind === "sub_resource").map((s) => s.id);
    oldSubIds.forEach((id) => doc.removeSubResource(id));

    const usedIds = new Set();
    const uniqueId = (base) => {
      const clean = String(base || "item").replace(/[^A-Za-z0-9_]/g, "_") || "item";
      let cand = clean;
      let i = 2;
      while (usedIds.has(cand)) cand = `${clean}_${i++}`;
      usedIds.add(cand);
      return cand;
    };

    const builtSets = [];
    for (const pe of photos || []) {
      const clueId = String(pe.clue_id || "").trim();
      const regions = pe.regions || [];
      if (!clueId || regions.length === 0) continue;
      const regRefs = [];
      for (const reg of regions) {
        const regIdName = String(reg.region_id || "").trim() || `${clueId}_region`;
        const subId = uniqueId(reg.sub_id || `r_${regIdName}`);
        const shape = Number(reg.shape || 0);
        const lines = [
          `script = ExtResource("${regScriptId}")`,
          `region_id = ${formatGdStringName(regIdName)}`,
        ];
        if (shape !== 0) lines.push(`shape = ${shape}`);
        if (reg.crop_name) lines.push(`crop_name = ${formatGdString(reg.crop_name)}`);
        if (shape === 0) lines.push(`rect = ${formatGdRect2(reg.rect || {})}`);
        else {
          lines.push(`circle_center = ${formatGdVec2(reg.circle_center || {})}`);
          lines.push(`circle_radius = ${fmtNum(reg.circle_radius ?? 0.1)}`);
        }
        lines.push(`memo_text = ${formatGdString(reg.memo_text || "")}`);
        doc.addSubResource(subId, lines);
        regRefs.push(`SubResource("${subId}")`);
      }
      builtSets.push([uniqueId(pe.set_sub_id || `s_${clueId}`), clueId, regRefs]);
    }

    const setRefs = [];
    for (const [setSubId, clueId, regRefs] of builtSets) {
      doc.addSubResource(setSubId, [
        `script = ExtResource("${setScriptId}")`,
        `clue_id = ${formatGdStringName(clueId)}`,
        `regions = Array[ExtResource("${regScriptId}")]([${regRefs.join(", ")}])`,
      ]);
      setRefs.push(`SubResource("${setSubId}")`);
    }
    res.setRaw("photos", `Array[ExtResource("${setScriptId}")]([${setRefs.join(", ")}])`);
  }

  function findScriptExtId(doc, suffix, resPath, preferredId) {
    for (const ext of doc.extResources) {
      if (ext.path.endsWith(suffix)) return ext.id;
    }
    return doc.ensureExtResource("Script", resPath, preferredId);
  }

  function formatSubRefArray(scriptExtId, ids) {
    const refs = ids.map((id) => `SubResource("${id}")`).join(", ");
    return `Array[ExtResource("${scriptExtId}")]([${refs}])`;
  }

  function buildNewClueTres(nc) {
    const id = String(nc.id || "").trim();
    const kind = Number(nc.kind ?? 0);
    const lines = [
      `[gd_resource type="Resource" script_class="Clue" load_steps=2 format=3]`,
      ``,
      `[ext_resource type="Script" path="res://src/clues/clue.gd" id="1_clue"]`,
      ``,
      `[resource]`,
      `script = ExtResource("1_clue")`,
      `id = ${formatGdStringName(id)}`,
      `display_name = ${formatGdString(nc.display_name || id)}`,
      `description = ${formatGdString(nc.description || "")}`,
      `kind = ${kind}`,
    ];
    if (kind === 2 && nc.photo_caption) lines.push(`photo_caption = ${formatGdString(nc.photo_caption)}`);
    if (kind === 3 && nc.person_note) lines.push(`person_note = ${formatGdString(nc.person_note)}`);
    if (kind === 4 && nc.transcript_line) lines.push(`transcript_line = ${formatGdString(nc.transcript_line)}`);
    if (kind === 5 && nc.memo_text) lines.push(`memo_text = ${formatGdString(nc.memo_text)}`);
    lines.push(``);
    return lines.join("\n");
  }

  // -------------------------------------------------------------------------
  // Structured interview ids (story 234, design/registry/id-scheme.md).
  //   top-level statement sNN · hidden statement <top>-aNN · unlinked hidden xNN
  //   reporter question <owner>-cNN · quiz option -qNN · follow-up witness -wNN
  //   Challenge_/FollowUp_/Statement_/... resource names use "_" where the id has "-".
  // -------------------------------------------------------------------------
  const RE_TOP_STATEMENT = /^s(\d+)$/;
  const RE_HIDDEN_STATEMENT = /^(s\d+)-a(\d+)$/;
  const RE_UNLINKED_STATEMENT = /^x(\d+)$/;
  const RE_UNOWNED_CHOICE = /^c(\d+)$/;

  function escapeRegExp(text) {
    return String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  function interviewResName(id) {
    return String(id).replace(/-/g, "_");
  }

  function uniqueSubName(base, usedNames) {
    const used = new Set(usedNames);
    if (!used.has(base)) return base;
    let n = 2;
    while (used.has(`${base}_${n}`)) n++;
    return `${base}_${n}`;
  }

  function numberedId(prefix, re, ids) {
    let max = 0;
    for (const id of ids) {
      const m = re.exec(id);
      if (m) max = Math.max(max, Number(m[m.length - 1]));
    }
    return `${prefix}${String(max + 1).padStart(2, "0")}`;
  }

  function nextTopStatementId(ids) {
    return numberedId("s", RE_TOP_STATEMENT, ids);
  }

  function nextUnlinkedStatementId(ids) {
    return numberedId("x", RE_UNLINKED_STATEMENT, ids);
  }

  function nextUnownedChoiceId(ids) {
    return numberedId("c", RE_UNOWNED_CHOICE, ids);
  }

  function nextChildId(ownerId, kind, ids) {
    return numberedId(`${ownerId}-${kind}`, new RegExp(`^${escapeRegExp(ownerId)}-${kind}(\\d+)$`), ids);
  }

  function topOfStatementId(id) {
    if (RE_TOP_STATEMENT.test(id)) return id;
    const m = RE_HIDDEN_STATEMENT.exec(id);
    return m ? m[1] : "";
  }

  function nextHiddenStatementId(ownerId, ids) {
    const top = topOfStatementId(ownerId);
    return top ? nextChildId(top, "a", ids) : nextUnlinkedStatementId(ids);
  }

  function collectInterviewIds(doc) {
    const ids = [];
    for (const sec of doc.sections) {
      if (sec.kind !== "sub_resource") continue;
      const v = sec.getStringName("id");
      if (v) ids.push(v);
    }
    return ids;
  }

  function interviewStatements(doc) {
    const res = doc.getResource();
    const out = [];
    for (const sid of parseGdSubRefs(res.getRaw("statements") || "")) {
      const sec = doc.getSubResource(sid);
      if (sec) out.push({ sec, id: sec.getStringName("id"), hidden: sec.getBool("is_hidden") });
    }
    return out;
  }

  function interviewChoices(doc) {
    const res = doc.getResource();
    return parseGdSubRefs(res.getRaw("choices") || "").map((sid) => doc.getSubResource(sid)).filter(Boolean);
  }

  function renumberInterviewIds(doc) {
    const statements = interviewStatements(doc);
    const hiddenById = new Map(statements.map((s) => [s.id, s.hidden]));
    const parentOf = new Map();
    for (const st of statements) {
      for (const cid of parseGdSubRefs(st.sec.getRaw("challenges") || "")) {
        const csec = doc.getSubResource(cid);
        for (const prop of ["reveal_statement_id", "also_reveal_statement_id"]) {
          const rev = csec ? csec.getStringName(prop) : "";
          if (rev && !parentOf.has(rev)) parentOf.set(rev, st.id);
        }
      }
    }
    for (const csec of interviewChoices(doc)) {
      const rev = csec.getStringName("reveal_statement_id");
      if (rev && !parentOf.has(rev)) parentOf.set(rev, csec.getStringName("available_after_statement_id"));
    }
    const topOf = (id) => {
      const seen = new Set();
      let cur = id;
      while (cur && !seen.has(cur) && hiddenById.has(cur)) {
        if (!hiddenById.get(cur)) return cur;
        seen.add(cur);
        cur = parentOf.get(cur) || "";
      }
      return "";
    };
    const used = collectInterviewIds(doc);
    const renames = [];
    for (const st of statements) {
      let to = "";
      if (!st.hidden) {
        if (!RE_TOP_STATEMENT.test(st.id)) to = nextTopStatementId(used);
      } else if (!parentOf.has(st.id)) {
        if (!RE_UNLINKED_STATEMENT.test(st.id)) to = nextUnlinkedStatementId(used);
      } else {
        const top = topOf(st.id);
        if (top && top !== topOfStatementId(st.id)) to = nextChildId(top, "a", used);
      }
      if (to) {
        used.push(to);
        renames.push({ from: st.id, to });
      }
    }
    for (const r of renames) renameInterviewId(doc, r.from, r.to, true);
    const usedAfter = collectInterviewIds(doc);
    for (const csec of interviewChoices(doc)) {
      const id = csec.getStringName("id");
      const owner = csec.getStringName("available_after_statement_id");
      const fits = owner ? new RegExp(`^${escapeRegExp(owner)}-c\\d+$`).test(id) : RE_UNOWNED_CHOICE.test(id);
      if (fits) continue;
      const to = owner ? nextChildId(owner, "c", usedAfter) : nextUnownedChoiceId(usedAfter);
      usedAfter.push(to);
      renameInterviewId(doc, id, to, false);
    }
    return renames;
  }

  function renameInterviewId(doc, from, to, isStatement) {
    const fromRes = interviewResName(from);
    const toRes = interviewResName(to);
    const reName = new RegExp(`(^|_)${escapeRegExp(fromRes)}(?=_|$)`);
    const renameValue = (v) => (v === from || v.startsWith(`${from}-`) ? to + v.slice(from.length) : v);
    const subNames = new Map();
    const usedNames = doc.sections.filter((s) => s.kind === "sub_resource").map((s) => s.id);
    for (const sec of doc.sections) {
      if (sec.kind !== "sub_resource") continue;
      const idVal = sec.getStringName("id");
      if (idVal && renameValue(idVal) !== idVal) sec.setRaw("id", formatGdStringName(renameValue(idVal)));
      if (reName.test(sec.id)) {
        const newName = uniqueSubName(sec.id.replace(reName, `$1${toRes}`), usedNames);
        usedNames.push(newName);
        subNames.set(sec.id, newName);
        sec.headerLine = sec.headerLine.replace(`id="${sec.id}"`, `id="${newName}"`);
        sec.id = newName;
      }
    }
    for (const sec of doc.sections) {
      for (let i = 0; i < sec.lines.length; i++) {
        let line = sec.lines[i];
        if (subNames.size > 0) {
          line = line.replace(/SubResource\("([^"]*)"\)/g, (m, sid) => (subNames.has(sid) ? `SubResource("${subNames.get(sid)}")` : m));
        }
        const m = isStatement ? RE_PROP.exec(line) : null;
        if (m && m[2].trim().startsWith('&"')) {
          const key = m[1];
          const v = parseGdStringName(m[2].trim());
          let nv = v;
          if (key === "reveal_statement_id" || key === "also_reveal_statement_id" || key === "available_after_statement_id") nv = v === from ? to : v;
          else if (key === "clue_id") nv = v === `mc_${from}` ? `mc_${to}` : v;
          if (nv !== v) line = `${key} = ${formatGdStringName(nv)}`;
        }
        sec.lines[i] = line;
      }
    }
  }

  function renameCourtSecretStatementIds(courtDoc, renames) {
    if (renames.length === 0) return;
    const map = new Map(renames.map((r) => [r.from, r.to]));
    for (const sec of courtDoc.sections) {
      const raw = sec.getRaw("secret_statement_ids");
      if (raw === null) continue;
      const ids = scanQuotedStrings(raw);
      if (!ids.some((id) => map.has(id))) continue;
      const next = ids.map((id) => map.get(id) || id);
      sec.setRaw("secret_statement_ids", `Array[StringName]([${next.map(formatGdStringName).join(", ")}])`);
    }
  }

  function applyStructuralOp(doc, op) {
    const res = doc.getResource();
    switch (op.op) {
      case "add_opening_step": {
        const stepExt = findScriptExtId(doc, "opening_step.gd", "res://src/ui/opening/opening_step.gd", "2_step");
        const lines = [`script = ExtResource("${stepExt}")`];
        if (op.image_path) {
          const imgExt = doc.ensureExtResource("Texture2D", op.image_path, "scene_img");
          lines.push(`image = ExtResource("${imgExt}")`);
        }
        lines.push(`kind = ${Number(op.kind ?? 1)}`);
        lines.push(`text = ${formatGdString(op.text || "")}`);
        if (Number(op.kind ?? 1) === 1) lines.push(`speaker = ${formatGdString(op.speaker || "")}`);
        doc.addSubResource(op.sub_id, lines);
        const ids = parseGdSubRefs(res.getRaw("steps"));
        if (!ids.includes(op.sub_id)) ids.push(op.sub_id);
        res.setRaw("steps", formatSubRefArray(stepExt, ids));
        break;
      }
      // Story 258: 사물의 시간대 상태 목록을 op.states 모습으로 맞춰요. 있는 상태는 지우지 않고, 바뀐 값만 적어요.
      case "set_object_states": {
        const obj = doc.getSubResource(op.sub_id);
        if (!obj) break;
        const wasDirty = doc.loadStepsDirty;
        const count = () => doc.extResources.length + doc.sections.filter((s) => s.kind === "sub_resource").length;
        const before = count();
        const stateExt = findScriptExtId(doc, "field_object_state.gd", "res://src/field/field_object_state.gd", "st_state");
        for (const st of op.states) {
          let sec = doc.getSubResource(st.sub_id);
          if (!sec) {
            const base = st.from ? doc.getSubResource(st.from) : null;
            const lines = base
              ? [...base.lines]
              : [`script = ExtResource("${stateExt}")`, "first_phase = 1", "last_phase = 0", "gives_evidence = false", 'line = ""', "lamp_on = false"];
            while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
            // 나눈 상태는 원래 상태 바로 뒤에, 새로 만든 상태는 사물 바로 앞에 둬요
            const next = base ? doc.sections[doc.sections.indexOf(base) + 1] : obj;
            sec = doc.addSubResource(st.sub_id, lines, next && next.id);
          }
          if (sec.getInt("first_phase", 1) !== st.first_phase) sec.setRaw("first_phase", String(st.first_phase));
          if (sec.getInt("last_phase", 0) !== st.last_phase) sec.setRaw("last_phase", String(st.last_phase));
          if (sec.getBool("gives_evidence") !== st.gives_evidence) sec.setRaw("gives_evidence", String(st.gives_evidence));
          if (sec.getStringName("photo_shot_id") !== st.photo_shot_id) {
            if (st.photo_shot_id) sec.setRaw("photo_shot_id", formatGdStringName(st.photo_shot_id));
            else sec.deleteKey("photo_shot_id");
          }
          if (st.required_clue !== undefined && sec.getStringName("required_clue") !== st.required_clue) {
            if (st.required_clue) sec.setRaw("required_clue", formatGdStringName(st.required_clue));
            else sec.deleteKey("required_clue");
          }
        }
        const ids = op.states.map((st) => st.sub_id);
        if (ids.join() !== parseGdSubRefs(obj.getRaw("phase_states")).join()) {
          obj.setRaw("phase_states", formatSubRefArray(stateExt, ids));
        }
        // 작가가 지운 상황 (사물 카드의 삭제)
        for (const id of op.removed || []) if (!ids.includes(id)) doc.removeSubResource(id);
        // load_steps는 늘거나 준 만큼만 고쳐요. 원래 값이 개수와 달라도 다른 줄은 건드리지 않아요.
        const added = count() - before;
        doc.loadStepsDirty = wasDirty;
        if (added) doc.headerLine = doc.headerLine.replace(RE_LOAD_STEPS, (m, n) => `load_steps=${Number(n) + added}`);
        break;
      }
      case "remove_opening_step": {
        const stepExt = findScriptExtId(doc, "opening_step.gd", "res://src/ui/opening/opening_step.gd", "2_step");
        doc.removeSubResource(op.sub_id);
        const ids = parseGdSubRefs(res.getRaw("steps")).filter((id) => id !== op.sub_id);
        res.setRaw("steps", formatSubRefArray(stepExt, ids));
        break;
      }
      case "add_field_question": {
        const qExt = findScriptExtId(doc, "field_question.gd", "res://src/field/field_question.gd", "8_q");
        const psec = doc.getSubResource(op.person_sub_id);
        if (!psec) break;
        const lines = [
          `script = ExtResource("${qExt}")`,
          `id = ${formatGdStringName(op.q_id || op.sub_id)}`,
          `label = ${formatGdString(op.label || "")}`,
          `lines = ${formatGdStringArray(op.lines || [""], "PackedStringArray")}`,
        ];
        doc.addSubResource(op.sub_id, lines, op.person_sub_id);
        const ids = parseGdSubRefs(psec.getRaw("questions"));
        if (!ids.includes(op.sub_id)) ids.push(op.sub_id);
        psec.setRaw("questions", formatSubRefArray(qExt, ids));
        break;
      }
      // 사물 대사 화면: 맵에 놓인 사물에 대사를 새로 만들고, 지운다. 자리와 그림은 맵의 같은 아이디에서 온다.
      case "add_field_object": {
        const oExt = findScriptExtId(doc, "field_object.gd", "res://src/field/field_object.gd", "6_obj");
        doc.addSubResource(op.sub_id, [
          `script = ExtResource("${oExt}")`,
          `id = ${formatGdStringName(op.id)}`,
          `display_name = ${formatGdString(op.display_name || "")}`,
          `lines = ${formatGdStringArray([""], "PackedStringArray")}`,
        ]);
        const res = doc.getResource();
        const ids = parseGdSubRefs(res.getRaw("objects"));
        if (!ids.includes(op.sub_id)) ids.push(op.sub_id);
        res.setRaw("objects", formatSubRefArray(oExt, ids));
        break;
      }
      case "remove_field_object": {
        const oExt = findScriptExtId(doc, "field_object.gd", "res://src/field/field_object.gd", "6_obj");
        const osec = doc.getSubResource(op.sub_id);
        for (const id of osec ? parseGdSubRefs(osec.getRaw("phase_states")) : []) doc.removeSubResource(id);
        doc.removeSubResource(op.sub_id);
        const res = doc.getResource();
        res.setRaw("objects", formatSubRefArray(oExt, parseGdSubRefs(res.getRaw("objects")).filter((id) => id !== op.sub_id)));
        break;
      }
      case "remove_field_question": {
        const qExt = findScriptExtId(doc, "field_question.gd", "res://src/field/field_question.gd", "8_q");
        const psec = doc.getSubResource(op.person_sub_id);
        doc.removeSubResource(op.sub_id);
        if (psec) {
          const ids = parseGdSubRefs(psec.getRaw("questions")).filter((id) => id !== op.sub_id);
          psec.setRaw("questions", formatSubRefArray(qExt, ids));
        }
        break;
      }
      case "add_interview_statement": {
        const stExt = findScriptExtId(doc, "interview_statement.gd", "res://src/interview/interview_statement.gd", "2_statement");
        const lines = [
          `script = ExtResource("${stExt}")`,
          `id = ${formatGdStringName(op.st_id || op.sub_id)}`,
          `line = ${formatGdString(op.line || "")}`,
          `is_hidden = ${op.is_hidden ? "true" : "false"}`,
        ];
        doc.addSubResource(op.sub_id, lines);
        const ids = parseGdSubRefs(res.getRaw("statements"));
        if (!ids.includes(op.sub_id)) {
          if (op.insert_after_sub_id) {
            const afterIdx = ids.indexOf(op.insert_after_sub_id);
            if (afterIdx >= 0) ids.splice(afterIdx + 1, 0, op.sub_id);
            else ids.push(op.sub_id);
          } else {
            ids.push(op.sub_id);
          }
        }
        res.setRaw("statements", formatSubRefArray(stExt, ids));
        break;
      }
      case "move_interview_statement": {
        const stExt = findScriptExtId(doc, "interview_statement.gd", "res://src/interview/interview_statement.gd", "2_statement");
        const ids = parseGdSubRefs(res.getRaw("statements"));
        const idx = ids.indexOf(op.sub_id);
        const target = idx + (op.direction < 0 ? -1 : 1);
        if (idx >= 0 && target >= 0 && target < ids.length) {
          const [moved] = ids.splice(idx, 1);
          ids.splice(target, 0, moved);
          res.setRaw("statements", formatSubRefArray(stExt, ids));
        }
        break;
      }
      case "remove_interview_statement": {
        const stExt = findScriptExtId(doc, "interview_statement.gd", "res://src/interview/interview_statement.gd", "2_statement");
        const ssec = doc.getSubResource(op.sub_id);
        if (ssec) {
          for (const cid of parseGdSubRefs(ssec.getRaw("challenges"))) {
            doc.removeSubResource(cid);
          }
        }
        doc.removeSubResource(op.sub_id);
        const ids = parseGdSubRefs(res.getRaw("statements")).filter((id) => id !== op.sub_id);
        res.setRaw("statements", formatSubRefArray(stExt, ids));
        break;
      }
      case "add_interview_challenge": {
        const chExt = findScriptExtId(doc, "interview_challenge.gd", "res://src/interview/interview_challenge.gd", "3_challenge");
        const ssec = doc.getSubResource(op.statement_sub_id);
        if (!ssec) break;
        const lines = [
          `script = ExtResource("${chExt}")`,
          `clue_id = ${formatGdStringName(op.clue_id || "")}`,
          `reaction_line = ${formatGdString(op.reaction_line || "")}`,
        ];
        lines.push(`reveal_statement_id = &""`);
        lines.push(`reveal_info = ${formatGdString(op.reveal_info || "")}`);
        if (op.is_quiz) {
          const wExt = findScriptExtId(doc, "interview_witness_option.gd", "res://src/interview/interview_witness_option.gd", "6_witness");
          const qIds = [];
          for (const opt of op.quiz_options || []) {
            const qLines = [
              `script = ExtResource("${wExt}")`,
              `id = ${formatGdStringName(opt.id || opt.sub_id)}`,
              `text = ${formatGdString(opt.text || "")}`,
              `is_correct = ${opt.is_correct ? "true" : "false"}`,
              `detective_line = ${formatGdString(opt.detective_line || "")}`,
            ];
            doc.addSubResource(opt.sub_id, qLines, op.statement_sub_id);
            qIds.push(opt.sub_id);
          }
          lines.push(`quiz_prompt = ${formatGdString(op.quiz_prompt || "")}`);
          lines.push(`quiz_options = ${formatSubRefArray(wExt, qIds)}`);
        }
        doc.addSubResource(op.sub_id, lines, op.statement_sub_id);
        const ids = parseGdSubRefs(ssec.getRaw("challenges"));
        if (!ids.includes(op.sub_id)) ids.push(op.sub_id);
        ssec.setRaw("challenges", formatSubRefArray(chExt, ids));
        break;
      }
      case "remove_interview_challenge": {
        const chExt = findScriptExtId(doc, "interview_challenge.gd", "res://src/interview/interview_challenge.gd", "3_challenge");
        const ssec = doc.getSubResource(op.statement_sub_id);
        const csec = doc.getSubResource(op.sub_id);
        if (csec) {
          for (const qid of parseGdSubRefs(csec.getRaw("quiz_options"))) {
            doc.removeSubResource(qid);
          }
          for (const fuid of parseGdSubRefs(csec.getRaw("follow_up"))) {
            const fsec = doc.getSubResource(fuid);
            if (fsec) {
              for (const wid of parseGdSubRefs(fsec.getRaw("witnesses"))) {
                doc.removeSubResource(wid);
              }
            }
            doc.removeSubResource(fuid);
          }
        }
        doc.removeSubResource(op.sub_id);
        if (ssec) {
          const ids = parseGdSubRefs(ssec.getRaw("challenges")).filter((id) => id !== op.sub_id);
          if (ids.length === 0) ssec.deleteKey("challenges");
          else ssec.setRaw("challenges", formatSubRefArray(chExt, ids));
        }
        break;
      }
      case "add_quiz_option": {
        const wExt = findScriptExtId(doc, "interview_witness_option.gd", "res://src/interview/interview_witness_option.gd", "6_witness");
        const csec = doc.getSubResource(op.challenge_sub_id);
        if (!csec) break;
        const lines = [
          `script = ExtResource("${wExt}")`,
          `id = ${formatGdStringName(op.q_id || op.sub_id)}`,
          `text = ${formatGdString(op.text || "")}`,
          `is_correct = ${op.is_correct ? "true" : "false"}`,
          `detective_line = ${formatGdString(op.detective_line || "")}`,
        ];
        doc.addSubResource(op.sub_id, lines, op.challenge_sub_id);
        const ids = parseGdSubRefs(csec.getRaw("quiz_options"));
        if (!ids.includes(op.sub_id)) ids.push(op.sub_id);
        csec.setRaw("quiz_options", formatSubRefArray(wExt, ids));
        break;
      }
      case "remove_quiz_option": {
        const wExt = findScriptExtId(doc, "interview_witness_option.gd", "res://src/interview/interview_witness_option.gd", "6_witness");
        const csec = doc.getSubResource(op.challenge_sub_id);
        doc.removeSubResource(op.sub_id);
        if (csec) {
          const ids = parseGdSubRefs(csec.getRaw("quiz_options")).filter((id) => id !== op.sub_id);
          if (ids.length === 0) csec.deleteKey("quiz_options");
          else csec.setRaw("quiz_options", formatSubRefArray(wExt, ids));
        }
        break;
      }
      case "add_interview_followup": {
        const fExt = findScriptExtId(doc, "interview_follow_up.gd", "res://src/interview/interview_follow_up.gd", "5_followup");
        const wExt = findScriptExtId(doc, "interview_witness_option.gd", "res://src/interview/interview_witness_option.gd", "6_witness");
        const csec = doc.getSubResource(op.challenge_sub_id);
        if (!csec) break;
        const wIds = [];
        for (const w of op.witnesses || []) {
          const wLines = [
            `script = ExtResource("${wExt}")`,
            `id = ${formatGdStringName(w.id || w.sub_id)}`,
            `text = ${formatGdString(w.text || "")}`,
            `is_correct = ${w.is_correct ? "true" : "false"}`,
            `detective_line = ${formatGdString(w.detective_line || "")}`,
          ];
          doc.addSubResource(w.sub_id, wLines, op.challenge_sub_id);
          wIds.push(w.sub_id);
        }
        const fLines = [
          `script = ExtResource("${fExt}")`,
          `prompt_line = ${formatGdString(op.prompt_line || "")}`,
          `witness_option_text = ${formatGdString(op.witness_option_text || "")}`,
          `present_option_text = ${formatGdString(op.present_option_text || "")}`,
          `witness_prompt = ${formatGdString(op.witness_prompt || "")}`,
          `witnesses = ${formatSubRefArray(wExt, wIds)}`,
          `same_clue_line = ${formatGdString(op.same_clue_line || "")}`,
        ];
        doc.addSubResource(op.sub_id, fLines, op.challenge_sub_id);
        csec.setRaw("follow_up", `SubResource("${op.sub_id}")`);
        break;
      }
      case "remove_interview_followup": {
        const csec = doc.getSubResource(op.challenge_sub_id);
        const fsec = doc.getSubResource(op.sub_id);
        if (fsec) {
          for (const wid of parseGdSubRefs(fsec.getRaw("witnesses"))) {
            doc.removeSubResource(wid);
          }
        }
        doc.removeSubResource(op.sub_id);
        if (csec) csec.deleteKey("follow_up");
        break;
      }
      case "add_interview_choice": {
        const cExt = findScriptExtId(doc, "interview_choice.gd", "res://src/interview/interview_choice.gd", "4_choice");
        const lines = [
          `script = ExtResource("${cExt}")`,
          `id = ${formatGdStringName(op.ch_id || op.sub_id)}`,
          `question = ${formatGdString(op.question || "")}`,
          `answer_line = ${formatGdString(op.answer_line || "")}`,
        ];
        if (op.available_after_statement_id) {
          lines.push(`available_after_statement_id = ${formatGdStringName(op.available_after_statement_id)}`);
        }
        doc.addSubResource(op.sub_id, lines);
        const ids = parseGdSubRefs(res.getRaw("choices"));
        if (!ids.includes(op.sub_id)) ids.push(op.sub_id);
        res.setRaw("choices", formatSubRefArray(cExt, ids));
        break;
      }
      case "remove_interview_choice": {
        const cExt = findScriptExtId(doc, "interview_choice.gd", "res://src/interview/interview_choice.gd", "4_choice");
        doc.removeSubResource(op.sub_id);
        const ids = parseGdSubRefs(res.getRaw("choices")).filter((id) => id !== op.sub_id);
        if (ids.length === 0) res.deleteKey("choices");
        else res.setRaw("choices", formatSubRefArray(cExt, ids));
        break;
      }
      case "add_court_stage": {
        const stExt = findScriptExtId(doc, "court_stage.gd", "res://src/court/court_stage.gd", "2_stage");
        const clueRefs = (op.correct_clue_ids || []).map((id) => formatGdStringName(id)).join(", ");
        const lines = [
          `script = ExtResource("${stExt}")`,
          `witness_name = ${formatGdString(op.witness_name || "")}`,
          `testimony_text = ${formatGdString(op.testimony_text || "")}`,
          `correct_clue_ids = Array[StringName]([${clueRefs}])`,
          `round_number = ${Number(op.round_number || 1)}`,
          `prosecutor_line_broken = ${formatGdString(op.prosecutor_line_broken || "")}`,
          `prosecutor_line_standing = ${formatGdString(op.prosecutor_line_standing || "")}`,
          `correct_line = ${formatGdString(op.correct_line || "")}`,
          `wrong_line = ${formatGdString(op.wrong_line || "")}`,
        ];
        doc.addSubResource(op.sub_id, lines);
        const ids = parseGdSubRefs(res.getRaw("stages"));
        if (!ids.includes(op.sub_id)) ids.push(op.sub_id);
        res.setRaw("stages", formatSubRefArray(stExt, ids));
        break;
      }
      case "remove_court_stage": {
        const stExt = findScriptExtId(doc, "court_stage.gd", "res://src/court/court_stage.gd", "2_stage");
        const stSec = doc.getSubResource(op.sub_id);
        for (const eid of stSec ? parseGdSubRefs(stSec.getRaw("evolutions")) : []) doc.removeSubResource(eid);
        doc.removeSubResource(op.sub_id);
        const ids = parseGdSubRefs(res.getRaw("stages")).filter((id) => id !== op.sub_id);
        res.setRaw("stages", formatSubRefArray(stExt, ids));
        break;
      }
      case "add_court_ending": {
        const edExt = findScriptExtId(doc, "court_ending.gd", "res://src/court/court_ending.gd", "3_ending");
        const lines = [
          `script = ExtResource("${edExt}")`,
          `id = ${formatGdStringName(op.ending_id || op.sub_id)}`,
          `title = ${formatGdString(op.title || "")}`,
          `text = ${formatGdString(op.text || "")}`,
        ];
        doc.addSubResource(op.sub_id, lines);
        const ids = parseGdSubRefs(res.getRaw("endings"));
        if (!ids.includes(op.sub_id)) ids.push(op.sub_id);
        res.setRaw("endings", formatSubRefArray(edExt, ids));
        break;
      }
      case "remove_court_ending": {
        const edExt = findScriptExtId(doc, "court_ending.gd", "res://src/court/court_ending.gd", "3_ending");
        doc.removeSubResource(op.sub_id);
        const ids = parseGdSubRefs(res.getRaw("endings")).filter((id) => id !== op.sub_id);
        res.setRaw("endings", formatSubRefArray(edExt, ids));
        break;
      }
      case "move_court_ending": {
        const edExt = findScriptExtId(doc, "court_ending.gd", "res://src/court/court_ending.gd", "3_ending");
        const ids = parseGdSubRefs(res.getRaw("endings"));
        const idx = ids.indexOf(op.sub_id);
        const nextIdx = idx + Number(op.direction || 0);
        if (idx >= 0 && nextIdx >= 0 && nextIdx < ids.length) {
          const [moved] = ids.splice(idx, 1);
          ids.splice(nextIdx, 0, moved);
          res.setRaw("endings", formatSubRefArray(edExt, ids));
        }
        break;
      }
      case "add_wrong_suspect_rule": {
        const rExt = findScriptExtId(doc, "wrong_suspect_rule.gd", "res://src/court/wrong_suspect_rule.gd", "5_wrong_rule");
        const isec = doc.getSubResource(op.investigation_sub_id);
        if (!isec) break;
        const lines = [
          `script = ExtResource("${rExt}")`,
          `suspect_clue_id = ${formatGdStringName(op.suspect_clue_id || "")}`,
          `trigger_mode = ${Number(op.trigger_mode || 0)}`,
          `clue_id = ${formatGdStringName(op.clue_id || "")}`,
          `announce_line = ${formatGdString(op.announce_line || "")}`,
        ];
        if (op.ending_sub_id) lines.push(`ending = SubResource("${op.ending_sub_id}")`);
        doc.addSubResource(op.sub_id, lines, op.investigation_sub_id);
        const ids = parseGdSubRefs(isec.getRaw("wrong_suspect_rules"));
        if (!ids.includes(op.sub_id)) ids.push(op.sub_id);
        isec.setRaw("wrong_suspect_rules", formatSubRefArray(rExt, ids));
        break;
      }
      case "remove_wrong_suspect_rule": {
        const rExt = findScriptExtId(doc, "wrong_suspect_rule.gd", "res://src/court/wrong_suspect_rule.gd", "5_wrong_rule");
        const isec = doc.getSubResource(op.investigation_sub_id);
        doc.removeSubResource(op.sub_id);
        if (isec) {
          const ids = parseGdSubRefs(isec.getRaw("wrong_suspect_rules")).filter((id) => id !== op.sub_id);
          if (ids.length === 0) isec.deleteKey("wrong_suspect_rules");
          else isec.setRaw("wrong_suspect_rules", formatSubRefArray(rExt, ids));
        }
        break;
      }
      case "move_wrong_suspect_rule": {
        const rExt = findScriptExtId(doc, "wrong_suspect_rule.gd", "res://src/court/wrong_suspect_rule.gd", "5_wrong_rule");
        const isec = doc.getSubResource(op.investigation_sub_id);
        if (!isec) break;
        const ids = parseGdSubRefs(isec.getRaw("wrong_suspect_rules"));
        const idx = ids.indexOf(op.sub_id);
        const nextIdx = idx + Number(op.direction || 0);
        if (idx >= 0 && nextIdx >= 0 && nextIdx < ids.length) {
          const [moved] = ids.splice(idx, 1);
          ids.splice(nextIdx, 0, moved);
          isec.setRaw("wrong_suspect_rules", formatSubRefArray(rExt, ids));
        }
        break;
      }
      case "add_witness_option": {
        const wExt = findScriptExtId(doc, "interview_witness_option.gd", "res://src/interview/interview_witness_option.gd", "6_witness");
        const fsec = doc.getSubResource(op.followup_sub_id);
        if (!fsec) break;
        const lines = [
          `script = ExtResource("${wExt}")`,
          `id = ${formatGdStringName(op.w_id || op.sub_id)}`,
          `text = ${formatGdString(op.text || "")}`,
          `is_correct = ${op.is_correct ? "true" : "false"}`,
          `detective_line = ${formatGdString(op.detective_line || "")}`,
        ];
        doc.addSubResource(op.sub_id, lines, op.followup_sub_id);
        const ids = parseGdSubRefs(fsec.getRaw("witnesses"));
        if (!ids.includes(op.sub_id)) ids.push(op.sub_id);
        fsec.setRaw("witnesses", formatSubRefArray(wExt, ids));
        break;
      }
      case "remove_witness_option": {
        const wExt = findScriptExtId(doc, "interview_witness_option.gd", "res://src/interview/interview_witness_option.gd", "6_witness");
        const fsec = doc.getSubResource(op.followup_sub_id);
        doc.removeSubResource(op.sub_id);
        if (fsec) {
          const ids = parseGdSubRefs(fsec.getRaw("witnesses")).filter((id) => id !== op.sub_id);
          fsec.setRaw("witnesses", formatSubRefArray(wExt, ids));
        }
        break;
      }
      case "add_record_point": {
        const pExt = findScriptExtId(doc, "record_point.gd", "res://src/rediscovery/record_point.gd", "2_point");
        const lines = [
          `script = ExtResource("${pExt}")`,
          `point_id = ${formatGdStringName(op.point_id)}`,
          `evidence_id = ${formatGdStringName(op.evidence_id || "")}`,
          `kind = ${parseInt(op.kind, 10) || 0}`,
          `text = ${formatGdString(op.text || "")}`,
        ];
        doc.addSubResource(op.sub_id, lines);
        const ids = parseGdSubRefs(res.getRaw("points"));
        if (!ids.includes(op.sub_id)) ids.push(op.sub_id);
        res.setRaw("points", formatSubRefArray(pExt, ids));
        break;
      }
      case "remove_record_point": {
        const pExt = findScriptExtId(doc, "record_point.gd", "res://src/rediscovery/record_point.gd", "2_point");
        doc.removeSubResource(op.sub_id);
        const ids = parseGdSubRefs(res.getRaw("points")).filter((id) => id !== op.sub_id);
        res.setRaw("points", formatSubRefArray(pExt, ids));
        break;
      }
      case "add_rediscovery_item": {
        const iExt = findScriptExtId(doc, "rediscovery_item.gd", "res://src/rediscovery/rediscovery_item.gd", "3_item");
        const triggers = (op.triggers || []).map((t) => String(t).trim()).filter(Boolean);
        const lines = [
          `script = ExtResource("${iExt}")`,
          `evidence_id = ${formatGdStringName(op.evidence_id || "")}`,
          `triggers = Array[StringName]([${triggers.map(formatGdStringName).join(", ")}])`,
          `display_name = ${formatGdString(op.display_name || "")}`,
          `memo_text = ${formatGdString(op.memo_text || "")}`,
        ];
        doc.addSubResource(op.sub_id, lines);
        const ids = parseGdSubRefs(res.getRaw("items"));
        if (!ids.includes(op.sub_id)) ids.push(op.sub_id);
        res.setRaw("items", formatSubRefArray(iExt, ids));
        break;
      }
      case "remove_rediscovery_item": {
        const iExt = findScriptExtId(doc, "rediscovery_item.gd", "res://src/rediscovery/rediscovery_item.gd", "3_item");
        doc.removeSubResource(op.sub_id);
        const ids = parseGdSubRefs(res.getRaw("items")).filter((id) => id !== op.sub_id);
        res.setRaw("items", formatSubRefArray(iExt, ids));
        break;
      }
      case "add_court_keyword": {
        const kExt = findScriptExtId(doc, "court_keyword.gd", "res://src/rediscovery/court_keyword.gd", "4_kw");
        const lines = [
          `script = ExtResource("${kExt}")`,
          `id = ${formatGdStringName(op.id)}`,
          `text = ${formatGdString(op.text || "")}`,
          `stage_index = ${parseInt(op.stage_index, 10) || 0}`,
        ];
        if (op.match_text) lines.push(`match_text = ${formatGdString(op.match_text)}`);
        doc.addSubResource(op.sub_id, lines);
        const ids = parseGdSubRefs(res.getRaw("keywords"));
        if (!ids.includes(op.sub_id)) ids.push(op.sub_id);
        res.setRaw("keywords", formatSubRefArray(kExt, ids));
        break;
      }
      case "remove_court_keyword": {
        const kExt = findScriptExtId(doc, "court_keyword.gd", "res://src/rediscovery/court_keyword.gd", "4_kw");
        doc.removeSubResource(op.sub_id);
        const ids = parseGdSubRefs(res.getRaw("keywords")).filter((id) => id !== op.sub_id);
        res.setRaw("keywords", formatSubRefArray(kExt, ids));
        break;
      }
      case "add_manuscript_paragraph": {
        const pExt = findScriptExtId(doc, "manuscript_paragraph.gd", "res://src/manuscript/manuscript_paragraph.gd", "2_para");
        const bExt = findScriptExtId(doc, "manuscript_blank.gd", "res://src/manuscript/manuscript_blank.gd", "3_blank");
        const cExt = findScriptExtId(doc, "manuscript_chip.gd", "res://src/manuscript/manuscript_chip.gd", "4_chip");
        const lines = [
          `script = ExtResource("${pExt}")`,
          `id = ${formatGdStringName(op.id)}`,
          `opens_after_phase = ${parseInt(op.opens_after_phase, 10) || 1}`,
          `template = ${formatGdString(op.template || "")}`,
          `blanks = ${formatSubRefArray(bExt, [])}`,
          `chips = ${formatSubRefArray(cExt, [])}`,
        ];
        doc.addSubResource(op.sub_id, lines);
        const ids = parseGdSubRefs(res.getRaw("paragraphs"));
        if (!ids.includes(op.sub_id)) ids.push(op.sub_id);
        res.setRaw("paragraphs", formatSubRefArray(pExt, ids));
        break;
      }
      case "remove_manuscript_paragraph": {
        const pExt = findScriptExtId(doc, "manuscript_paragraph.gd", "res://src/manuscript/manuscript_paragraph.gd", "2_para");
        const psec = doc.getSubResource(op.sub_id);
        if (psec) {
          for (const bid of parseGdSubRefs(psec.getRaw("blanks"))) doc.removeSubResource(bid);
          for (const cid of parseGdSubRefs(psec.getRaw("chips"))) doc.removeSubResource(cid);
        }
        doc.removeSubResource(op.sub_id);
        const ids = parseGdSubRefs(res.getRaw("paragraphs")).filter((id) => id !== op.sub_id);
        res.setRaw("paragraphs", formatSubRefArray(pExt, ids));
        break;
      }
      case "add_manuscript_blank": {
        const bExt = findScriptExtId(doc, "manuscript_blank.gd", "res://src/manuscript/manuscript_blank.gd", "3_blank");
        const psec = doc.getSubResource(op.paragraph_sub_id);
        if (!psec) break;
        const lines = [
          `script = ExtResource("${bExt}")`,
          `kind = ${parseInt(op.kind, 10) || 0}`,
          `correct_chip_id = ${formatGdStringName(op.correct_chip_id || "")}`,
        ];
        doc.addSubResource(op.sub_id, lines, op.paragraph_sub_id);
        const ids = parseGdSubRefs(psec.getRaw("blanks"));
        if (!ids.includes(op.sub_id)) ids.push(op.sub_id);
        psec.setRaw("blanks", formatSubRefArray(bExt, ids));
        break;
      }
      case "remove_manuscript_blank": {
        const bExt = findScriptExtId(doc, "manuscript_blank.gd", "res://src/manuscript/manuscript_blank.gd", "3_blank");
        const psec = doc.getSubResource(op.paragraph_sub_id);
        doc.removeSubResource(op.sub_id);
        if (psec) {
          const ids = parseGdSubRefs(psec.getRaw("blanks")).filter((id) => id !== op.sub_id);
          psec.setRaw("blanks", formatSubRefArray(bExt, ids));
        }
        break;
      }
      case "add_manuscript_chip": {
        const cExt = findScriptExtId(doc, "manuscript_chip.gd", "res://src/manuscript/manuscript_chip.gd", "4_chip");
        const psec = doc.getSubResource(op.paragraph_sub_id);
        if (!psec) break;
        const lines = [
          `script = ExtResource("${cExt}")`,
          `kind = ${parseInt(op.kind, 10) || 0}`,
          `id = ${formatGdStringName(op.id)}`,
          `text = ${formatGdString(op.text || "")}`,
          `unlock = ${parseInt(op.unlock, 10) || 0}`,
          `unlock_target = ${formatGdStringName(op.unlock_target || "")}`,
        ];
        doc.addSubResource(op.sub_id, lines, op.paragraph_sub_id);
        const ids = parseGdSubRefs(psec.getRaw("chips"));
        if (!ids.includes(op.sub_id)) ids.push(op.sub_id);
        psec.setRaw("chips", formatSubRefArray(cExt, ids));
        break;
      }
      case "remove_manuscript_chip": {
        const cExt = findScriptExtId(doc, "manuscript_chip.gd", "res://src/manuscript/manuscript_chip.gd", "4_chip");
        const psec = doc.getSubResource(op.paragraph_sub_id);
        doc.removeSubResource(op.sub_id);
        if (psec) {
          const ids = parseGdSubRefs(psec.getRaw("chips")).filter((id) => id !== op.sub_id);
          psec.setRaw("chips", formatSubRefArray(cExt, ids));
        }
        break;
      }
      case "add_fp_word": {
        const wExt = findScriptExtId(doc, "front_page_word.gd", "res://src/front_page/front_page_word.gd", "2_word");
        const reqs = (op.requires || []).map((v) => String(v).trim()).filter(Boolean);
        const lines = [
          `script = ExtResource("${wExt}")`,
          `id = ${formatGdStringName(op.id)}`,
          `text = ${formatGdString(op.text || "")}`,
          `axis = ${formatGdStringName(op.axis || "power")}`,
          `requires = Array[StringName]([${reqs.map(formatGdStringName).join(", ")}])`,
        ];
        doc.addSubResource(op.sub_id, lines);
        const ids = parseGdSubRefs(res.getRaw("words"));
        if (!ids.includes(op.sub_id)) ids.push(op.sub_id);
        res.setRaw("words", formatSubRefArray(wExt, ids));
        break;
      }
      case "remove_fp_word": {
        const wExt = findScriptExtId(doc, "front_page_word.gd", "res://src/front_page/front_page_word.gd", "2_word");
        doc.removeSubResource(op.sub_id);
        const ids = parseGdSubRefs(res.getRaw("words")).filter((id) => id !== op.sub_id);
        res.setRaw("words", formatSubRefArray(wExt, ids));
        break;
      }
      case "add_fp_photo": {
        const pExt = findScriptExtId(doc, "front_page_photo.gd", "res://src/front_page/front_page_photo.gd", "3_photo");
        const lines = [
          `script = ExtResource("${pExt}")`,
          `clue_id = ${formatGdStringName(op.clue_id || "")}`,
          `axis = ${formatGdStringName(op.axis || "power")}`,
        ];
        doc.addSubResource(op.sub_id, lines);
        const ids = parseGdSubRefs(res.getRaw("photos"));
        if (!ids.includes(op.sub_id)) ids.push(op.sub_id);
        res.setRaw("photos", formatSubRefArray(pExt, ids));
        break;
      }
      case "remove_fp_photo": {
        const pExt = findScriptExtId(doc, "front_page_photo.gd", "res://src/front_page/front_page_photo.gd", "3_photo");
        doc.removeSubResource(op.sub_id);
        const ids = parseGdSubRefs(res.getRaw("photos")).filter((id) => id !== op.sub_id);
        res.setRaw("photos", formatSubRefArray(pExt, ids));
        break;
      }
      case "add_fp_paragraph": {
        const pExt = findScriptExtId(doc, "front_page_paragraph.gd", "res://src/front_page/front_page_paragraph.gd", "4_para");
        const lines = [
          `script = ExtResource("${pExt}")`,
          `paragraph_id = ${formatGdStringName(op.paragraph_id || "")}`,
          `axis = ${formatGdStringName(op.axis || "power")}`,
        ];
        doc.addSubResource(op.sub_id, lines);
        const ids = parseGdSubRefs(res.getRaw("paragraphs"));
        if (!ids.includes(op.sub_id)) ids.push(op.sub_id);
        res.setRaw("paragraphs", formatSubRefArray(pExt, ids));
        break;
      }
      case "remove_fp_paragraph": {
        const pExt = findScriptExtId(doc, "front_page_paragraph.gd", "res://src/front_page/front_page_paragraph.gd", "4_para");
        doc.removeSubResource(op.sub_id);
        const ids = parseGdSubRefs(res.getRaw("paragraphs")).filter((id) => id !== op.sub_id);
        res.setRaw("paragraphs", formatSubRefArray(pExt, ids));
        break;
      }
      case "add_fp_aftermath": {
        const aExt = findScriptExtId(doc, "front_page_aftermath.gd", "res://src/front_page/front_page_aftermath.gd", "5_after");
        const listProp = op.is_default ? "default_aftermaths" : "aftermaths";
        const endings = (op.ending_ids || []).map((v) => String(v).trim()).filter(Boolean);
        const reqs = (op.requires || []).map((v) => String(v).trim()).filter(Boolean);
        const lines = [
          `script = ExtResource("${aExt}")`,
          `axis = ${formatGdStringName(op.axis || "power")}`,
          `ending_ids = Array[StringName]([${endings.map(formatGdStringName).join(", ")}])`,
          `requires = Array[StringName]([${reqs.map(formatGdStringName).join(", ")}])`,
          `text = ${formatGdString(op.text || "")}`,
        ];
        doc.addSubResource(op.sub_id, lines);
        const ids = parseGdSubRefs(res.getRaw(listProp));
        if (!ids.includes(op.sub_id)) ids.push(op.sub_id);
        res.setRaw(listProp, formatSubRefArray(aExt, ids));
        break;
      }
      case "remove_fp_aftermath": {
        const aExt = findScriptExtId(doc, "front_page_aftermath.gd", "res://src/front_page/front_page_aftermath.gd", "5_after");
        const listProp = op.is_default ? "default_aftermaths" : "aftermaths";
        doc.removeSubResource(op.sub_id);
        const ids = parseGdSubRefs(res.getRaw(listProp)).filter((id) => id !== op.sub_id);
        res.setRaw(listProp, formatSubRefArray(aExt, ids));
        break;
      }
    }
  }

  // ---- 취재 대사 id (design/registry/id-scheme.md)
  // 여러 줄 대사 P의 id는 옆 속성 P_ids에 같은 순서로 적는다. 글을 고쳐도 id는 그대로다.
  const LINE_ID_PROPS = [
    "lines", "variant_lines", "post_clue_lines", "greeting_lines", "leave_lines", "farewell_lines",
    "result_lines", "transition_lines", "final_lines", "monologue_lines",
  ];

  const lineIds = {
    // 질문의 답변마다 id 앞부분
    questionPrefixes(personId, questionId) {
      const base = `${personId}_${questionId}`;
      return { lines: `${base}-l`, variant_lines: `${base}-v`, post_clue_lines: `${base}-p` };
    },
    labelId: (personId, questionId) => `${personId}_${questionId}-q`,
    // used: 다시 쓰면 안 되는 id (지운 줄, 면담 정답에 남은 줄)
    next(prefix, used) {
      let max = 0;
      for (const id of used) {
        if (String(id).startsWith(prefix)) max = Math.max(max, parseInt(String(id).slice(prefix.length), 10) || 0);
      }
      return `${prefix}${String(max + 1).padStart(2, "0")}`;
    },
    // 줄 수에 맞춘 id. 없거나 겹치거나 다른 대사에서 복사된 id는 새로 만든다.
    // 화면과 저장이 같은 id를 내야 하므로 줄과 저장된 id만 보고 정한다.
    fit(ids, count, prefix) {
      const out = [];
      const all = new Set(ids);
      for (let i = 0; i < count; i++) {
        let id = ids[i] || "";
        if (!id.startsWith(prefix) || out.includes(id)) {
          id = lineIds.next(prefix, all);
          all.add(id);
        }
        out.push(id);
      }
      return out;
    },
  };

  // 문서 안의 대사 묶음: [{sec, prop, prefix}]
  function lineIdTargets(doc) {
    const out = [];
    const add = (sec, prefixes) => {
      for (const [prop, prefix] of Object.entries(prefixes)) out.push({ sec, prop, prefix });
    };
    const res = doc.getResource();
    const subs = (sec, prop) => parseGdSubRefs(sec.getRaw(prop)).map((id) => doc.getSubResource(id)).filter(Boolean);
    for (const p of subs(res, "people")) {
      const pid = p.getStringName("id", p.id);
      add(p, { greeting_lines: `${pid}_greeting-l`, leave_lines: `${pid}_leave-l`, farewell_lines: `${pid}_farewell-l` });
      for (const q of subs(p, "questions")) add(q, lineIds.questionPrefixes(pid, q.getStringName("id", q.id)));
    }
    for (const o of subs(res, "objects")) {
      add(o, { lines: `${o.getStringName("id", o.id)}-l` });
      for (const st of subs(o, "phase_states")) add(st, { result_lines: `${st.id}-l` });
    }
    for (const ph of subs(res, "phases")) add(ph, { transition_lines: `${ph.id}-l` });
    for (const cs of subs(res, "cutscenes")) add(cs, { lines: `${cs.id}-l` });
    for (const sh of subs(res, "shots")) add(sh, { monologue_lines: `${sh.id}-l` });
    add(res, { final_lines: "final-l" });
    return out;
  }

  // 저장할 때 대사마다 id가 하나씩 있게 맞춘다
  function fitLineIds(doc) {
    for (const { sec, prop, prefix } of lineIdTargets(doc)) {
      const count = sec.getRaw(prop) === null ? 0 : sec.getStringArray(prop)[0].length;
      const key = `${prop}_ids`;
      const now = sec.getRaw(key) === null ? [] : sec.getStringArray(key)[0];
      if (!count) {
        if (sec.getRaw(key) !== null) sec.deleteKey(key);
        continue;
      }
      const fitted = lineIds.fit(now, count, prefix);
      if (fitted.join("|") !== now.join("|")) sec.setStringArray(key, fitted);
    }
  }

  const hasFieldLines = (rel) => rel.startsWith("assets/data/field/") || rel.startsWith("assets/data/photo/");

  function computeUpdatedFiles(fileMap, payload) {
    const docs = new Map();
    const newFiles = new Set();

    for (const nc of payload.new_clues || []) {
      const rel = nc.file;
      if (!rel || fileMap.has(rel)) continue;
      const doc = new TresDocument(buildNewClueTres(nc));
      doc.originalText = "";
      docs.set(rel, doc);
      newFiles.add(rel);
    }

    const getDoc = (rel) => {
      if (!docs.has(rel)) {
        if (!fileMap.has(rel)) return null;
        docs.set(rel, new TresDocument(fileMap.get(rel)));
      }
      return docs.get(rel);
    };

    for (const op of payload.structural_ops || []) {
      const doc = getDoc(op.file);
      if (doc) applyStructuralOp(doc, op);
    }

    for (const edit of payload.field_edits || []) {
      const doc = getDoc(edit.file);
      if (!doc) continue;
      const sec = edit.section === "__resource__" ? doc.getResource() : doc.getSubResource(edit.section);
      if (!sec) continue;
      // Story 124: new ending conditions replace the old ones; drop old keys when saving.
      if (edit.prop === "requires_culprit_caught" || edit.prop === "required_clue_ids") {
        for (const oldKey of ["min_solved", "requires_key_broken", "requires_secret"]) sec.deleteKey(oldKey);
      }
      if (edit.kind === "dict_entry") {
        const at = edit.prop.indexOf(":");
        sec.setStringDictEntry(edit.prop.slice(0, at), edit.prop.slice(at + 1), String(edit.value ?? ""));
      } else if (edit.kind === "string_array" && edit.delete_if_empty && !(edit.value || []).length) {
        sec.deleteKey(edit.prop);
      } else if (edit.kind === "string_array") {
        sec.setStringArray(edit.prop, (edit.value || []).map(String), edit.array_kind || "PackedStringArray");
      } else if (edit.kind === "string_name_array") {
        const items = (edit.value || []).map((v) => String(v || "").trim()).filter(Boolean);
        sec.setRaw(edit.prop, `Array[StringName]([${items.map(formatGdStringName).join(", ")}])`);
      } else if (edit.kind === "flag") {
        // 흔들림·진동 표시(한 줄): 꺼져 있으면 속성을 남기지 않아요
        if (edit.value) sec.setRaw(edit.prop, "true");
        else sec.deleteKey(edit.prop);
      } else if (edit.kind === "int_array") {
        const nums = (edit.value || []).map((v) => parseInt(v, 10));
        if (nums.length) sec.setRaw(edit.prop, `PackedInt32Array(${nums.join(", ")})`);
        else sec.deleteKey(edit.prop);
      } else if (edit.kind === "int") {
        sec.setRaw(edit.prop, String(parseInt(edit.value, 10) || 0));
      } else if (edit.kind === "float") {
        const n = Number(edit.value);
        sec.setRaw(edit.prop, Number.isFinite(n) ? fmtNum(n) : "0");
      } else if (edit.kind === "bool") {
        sec.setRaw(edit.prop, edit.value ? "true" : "false");
      } else if (edit.kind === "string_name") {
        const v = String(edit.value ?? "").trim();
        if (!v && edit.delete_if_empty) sec.deleteKey(edit.prop);
        else sec.setRaw(edit.prop, formatGdStringName(v));
      } else if (edit.kind === "ext_resource") {
        const resPath = String(edit.value ?? "").trim();
        if (!resPath) {
          sec.deleteKey(edit.prop);
        } else {
          const base = resPath.split("/").pop().replace(/\.tres$/, "").replace(/[^A-Za-z0-9_]/g, "_");
          const extId = doc.ensureExtResource(edit.res_type || "Resource", resPath, `clue_${base}`);
          sec.setRaw(edit.prop, `ExtResource("${extId}")`);
        }
      } else if (edit.kind === "sub_resource") {
        const sid = String(edit.value ?? "").trim();
        if (!sid) sec.deleteKey(edit.prop);
        else sec.setRaw(edit.prop, `SubResource("${sid}")`);
      } else if (edit.kind === "delete_key") {
        sec.deleteKey(edit.prop);
      } else if (edit.kind === "score_dict") {
        sec.setScoreDict(edit.prop, edit.value || {});
      } else if (edit.delete_if_empty && !String(edit.value ?? "")) {
        sec.deleteKey(edit.prop);
      } else {
        sec.setString(edit.prop, String(edit.value ?? ""));
      }
    }

    // Story 234: after links are edited, ids follow the unlock graph.
    for (const rn of payload.renumber_interviews || []) {
      const doc = getDoc(rn.file);
      if (!doc) continue;
      const renames = renumberInterviewIds(doc);
      const courtDoc = rn.court_file ? getDoc(rn.court_file) : null;
      if (courtDoc) renameCourtSecretStatementIds(courtDoc, renames);
    }

    if (payload.photo_regions_update) {
      const doc = getDoc("assets/data/photo/photo_regions.tres");
      if (doc) applyPhotoRegionsUpdate(doc, payload.photo_regions_update.photos || []);
    }

    for (const [rel, doc] of docs.entries()) {
      if (hasFieldLines(rel)) fitLineIds(doc);
    }

    const changed = new Map();
    for (const [rel, doc] of docs.entries()) {
      const newText = doc.serialize();
      if (newFiles.has(rel) || newText !== doc.originalText) {
        changed.set(rel, { oldText: newFiles.has(rel) ? "" : doc.originalText, newText });
      }
    }
    return changed;
  }

  function applyPhotoToClueTres(tresText, resPath) {
    const doc = new TresDocument(tresText);
    const res = doc.getResource();
    const prevRaw = res.getRaw("photo");
    if (prevRaw) {
      const m = RE_EXT_REF.exec(prevRaw.trim());
      if (m) {
        const prevExt = doc.getExtById(m[1]);
        if (prevExt && prevExt.path !== resPath) doc.removeExtResourceById(prevExt.id);
      }
    }
    const extId = doc.ensureExtResource("Texture2D", resPath, "photo_tex");
    res.setRaw("photo", `ExtResource("${extId}")`);
    return doc.serialize();
  }

  function clearPhotoFromClueTres(tresText) {
    const doc = new TresDocument(tresText);
    const res = doc.getResource();
    const prevRaw = res.getRaw("photo");
    if (prevRaw) {
      const m = RE_EXT_REF.exec(prevRaw.trim());
      if (m) doc.removeExtResourceById(m[1]);
      res.deleteKey("photo");
    }
    return doc.serialize();
  }

  // -------------------------------------------------------------------------
  // Line-based Unified Diff
  // -------------------------------------------------------------------------
  function createUnifiedDiff(oldText, newText, fileRel) {
    const a = oldText.split("\n");
    const b = newText.split("\n");
    const out = [`--- a/${fileRel}`, `+++ b/${fileRel}`];
    const maxLen = Math.max(a.length, b.length);
    let i = 0;
    while (i < maxLen) {
      if (a[i] === b[i]) {
        i++;
        continue;
      }
      const start = Math.max(0, i - 2);
      let end = i;
      while (end < maxLen && (a[end] !== b[end] || (end + 1 < maxLen && a[end + 1] !== b[end + 1]))) {
        end++;
      }
      const ctxEnd = Math.min(maxLen, end + 2);
      out.push(`@@ -${start + 1},${ctxEnd - start} +${start + 1},${ctxEnd - start} @@`);
      for (let k = start; k < ctxEnd; k++) {
        if (a[k] === b[k]) {
          if (a[k] !== undefined) out.push(` ${a[k]}`);
        } else {
          if (a[k] !== undefined) out.push(`-${a[k]}`);
          if (b[k] !== undefined) out.push(`+${b[k]}`);
        }
      }
      i = ctxEnd;
    }
    return out.join("\n");
  }

  // -------------------------------------------------------------------------
  // CSV Export & Import
  // -------------------------------------------------------------------------
  function collectCsvRows(data) {
    const rows = [];
    const add = (category, file, section, prop, index, label, text, kind = "string", array_kind = "PackedStringArray") => {
      rows.push({
        key: `${file}|${section}|${prop}|${index}`,
        category,
        file,
        section,
        prop,
        index,
        kind,
        array_kind,
        label,
        text: text ?? "",
      });
    };

    // Story 247: 끊을 자리를 표시할 수 있는 글은 "/"가 든 모습으로 내보내고, 불러올 때 다시 나눠요.
    const addCut = (category, file, section, prop, label, text, mark) => {
      add(category, file, section, prop, "", label, textCuts.view(text, mark.original));
      rows[rows.length - 1].mark = mark;
    };
    // Story 128: 형사 진술. 예전 CSV의 표시는 불러올 때 떼어요 (parseCsvImport).
    const addStatement = (...args) => {
      add(...args);
      rows[rows.length - 1].is_statement = true;
    };
    const rd247 = data.rediscovery || {};

    for (const c of data.clues) {
      const lbl = `${c.id} (${c.kind_label})`;
      add("증거/인물", c.file, "__resource__", "display_name", "", `${lbl} 이름`, c.display_name);
      add("증거/인물", c.file, "__resource__", "description", "", `${lbl} 설명`, c.description);
      if (c.kind === 2) add("증거/인물", c.file, "__resource__", "photo_caption", "", `${lbl} 사진 캡션`, c.photo_caption);
      if (c.kind === 3) add("증거/인물", c.file, "__resource__", "person_note", "", `${lbl} 인물 한줄 메모`, c.person_note);
      if (c.kind === 4) add("증거/인물", c.file, "__resource__", "transcript_line", "", `${lbl} 녹음 내용`, c.transcript_line);
      if (c.kind === 5) {
        addCut("증거/인물", c.file, "__resource__", "memo_text", `${lbl} 메모 내용`, c.memo_text, {
          file: rd247.file, section: "__resource__", prop: `memo_marks:${c.id}`, kind: "dict_entry",
          original: (rd247.memo_marks || {})[c.id] || "",
        });
      }
    }
    for (const step of data.opening.steps) {
      const lbl = `오프닝 #${step.index} (${step.speaker || "타이틀 카드"})`;
      add("오프닝", data.opening.file, step.sub_id, "speaker", "", `${lbl} 화자`, step.speaker);
      add("오프닝", data.opening.file, step.sub_id, "text", "", `${lbl} 대사`, step.text);
      if (step.note) add("오프닝", data.opening.file, step.sub_id, "note", "", `${lbl} 연출 노트`, step.note);
    }
    for (const fl of data.field.floors) {
      for (const p of fl.people) {
        const pl = `${fl.floor_label} ${p.display_name}`;
        add("현장-인물", fl.file, p.sub_id, "display_name", "", `${pl} 이름`, p.display_name);
        p.greeting_lines.forEach((l, i) => add("현장-인물", fl.file, p.sub_id, "greeting_lines", String(i), `${pl} 첫인사[${i + 1}]`, l, "string_array"));
        p.leave_lines.forEach((l, i) => add("현장-인물", fl.file, p.sub_id, "leave_lines", String(i), `${pl} 자리비움[${i + 1}]`, l, "string_array"));
        add("현장-인물", fl.file, p.sub_id, "resume_line", "", `${pl} 다시대화`, p.resume_line);
        p.farewell_lines.forEach((l, i) => add("현장-인물", fl.file, p.sub_id, "farewell_lines", String(i), `${pl} 작별[${i + 1}]`, l, "string_array"));
        add("현장-인물", fl.file, p.sub_id, "repeat_line", "", `${pl} 반복대사`, p.repeat_line);
        for (const q of p.questions) {
          const ql = `${pl} 질문(${q.id})`;
          add("현장-질문", fl.file, q.sub_id, "label", "", `${ql} 선택지`, q.label);
          q.lines.forEach((l, i) => add("현장-질문", fl.file, q.sub_id, "lines", String(i), `${ql} 답변[${i + 1}]`, l, "string_array"));
          q.variant_lines.forEach((l, i) => add("현장-질문", fl.file, q.sub_id, "variant_lines", String(i), `${ql} 변형답변[${i + 1}]`, l, "string_array"));
          q.post_clue_lines.forEach((l, i) => add("현장-질문", fl.file, q.sub_id, "post_clue_lines", String(i), `${ql} 단서후답변[${i + 1}]`, l, "string_array"));
        }
      }
      for (const obj of fl.objects) {
        const ol = `${fl.floor_label} ${obj.display_name}`;
        add("현장-사물", fl.file, obj.sub_id, "display_name", "", `${ol} 이름`, obj.display_name);
        obj.lines.forEach((l, i) => add("현장-사물", fl.file, obj.sub_id, "lines", String(i), `${ol} 조사[${i + 1}]`, l, "string_array"));
        add("현장-사물", fl.file, obj.sub_id, "repeat_line", "", `${ol} 반복`, obj.repeat_line);
        if (obj.has_empty_refill_line) add("현장-사물", fl.file, obj.sub_id, "empty_refill_line", "", `${ol} 필름 재지급`, obj.empty_refill_line);
        for (const [n, st] of obj.phase_states.entries()) {
          if (st.line) add("현장-사물", fl.file, st.sub_id, "line", "", `${ol} 상황 ${n + 1}`, st.line);
          st.result_lines.forEach((l, i) => add("현장-사물", fl.file, st.sub_id, "result_lines", String(i), `${ol} 상황 ${n + 1} 조사 뒤[${i + 1}]`, l, "string_array"));
        }
      }
    }
    const tl = data.field.timeline;
    for (const ph of tl.phases) {
      add("현장-시간대", tl.file, ph.sub_id, "time_label", "", `시간대(${ph.sub_id}) 이름`, ph.time_label);
      add("현장-시간대", tl.file, ph.sub_id, "card_line", "", `시간대(${ph.sub_id}) 문구`, ph.card_line);
    }
    (tl.final_lines || []).forEach((l, i) => add("현장-시간대", tl.file, "__resource__", "final_lines", String(i), `마지막 원고지 뒤 독백[${i + 1}]`, l, "string_array"));
    for (const cs of tl.cutscenes) {
      add("현장-장면", tl.file, cs.sub_id, "speaker", "", `장면(${cs.sub_id}) 화자`, cs.speaker);
      cs.lines.forEach((l, i) => add("현장-장면", tl.file, cs.sub_id, "lines", String(i), `장면(${cs.sub_id}) 대사[${i + 1}]`, l, "string_array"));
      add("현장-장면", tl.file, cs.sub_id, "photo_card_caption", "", `장면(${cs.sub_id}) 사진캡션`, cs.photo_card_caption);
    }
    for (const sess of data.interviews.sessions) {
      const sl = sess.title;
      add("면담", sess.file, "__resource__", "wrong_reaction_line", "", `${sl} 오답반응`, sess.wrong_reaction_line);
      add("면담", sess.file, "__resource__", "already_resolved_line", "", `${sl} 이미해결`, sess.already_resolved_line);
      add("면담", sess.file, "__resource__", "closing_line", "", `${sl} 마무리`, sess.closing_line);
      for (const st of sess.statements) {
        const stl = `${sl} 진술(${st.id})`;
        addStatement("면담", sess.file, st.sub_id, "line", "", `${stl} 대사`, st.line);
        if (st.has_ask_again_line) add("면담", sess.file, st.sub_id, "ask_again_line", "", `${stl} 되묻기`, st.ask_again_line);
        if (st.has_skip_answer) add("면담", sess.file, st.sub_id, "skip_answer", "", `${stl} 넘어가기 답`, st.skip_answer);
        if (st.has_blocks_advance_line) add("면담", sess.file, st.sub_id, "blocks_advance_line", "", `${stl} 진행차단`, st.blocks_advance_line);
        for (const ch of st.challenges) {
          const chl = `${stl} 반박(${ch.clue_id})`;
          add("면담", sess.file, ch.sub_id, "reaction_line", "", `${chl} 형사 반응`, ch.reaction_line);
          add("면담", sess.file, ch.sub_id, "reveal_info", "", `${chl} 확보정보`, ch.reveal_info);
        }
      }
      for (const choice of sess.choices) {
        const cl = `${sl} 질문(${choice.id})`;
        add("면담", sess.file, choice.sub_id, "question", "", `${cl} 기자질문`, choice.question);
        add("면담", sess.file, choice.sub_id, "answer_line", "", `${cl} 형사답변`, choice.answer_line);
      }
    }
    if (data.interviews.attitude_tuning.accusation_line) {
      add("면담", data.interviews.attitude_tuning.file, "__resource__", "accusation_line", "", "강한 경계 추궁", data.interviews.attitude_tuning.accusation_line);
    }
    const court = data.court;
    add("법정", court.file, "__resource__", "transcript_title", "", "속기록 제목", court.transcript_title);
    add("법정", court.file, "__resource__", "transcript_round_format", "", "속기록 회차 줄", court.transcript_round_format);
    for (const [prop, label] of COURT_SCREEN_TEXTS) {
      add("법정", court.screen.file, "__resource__", prop, "", `법정 화면 ${label}`, court.screen.texts[prop] || "");
    }
    for (const card of court.screen.cards) {
      add("법정", court.screen.file, card.sub_id, "card_name", "", `법정 카드(${card.clue_id}) 짧은 이름`, card.card_name);
      if (card.fact_line) add("법정", court.screen.file, card.sub_id, "fact_line", "", `법정 발동(${card.clue_id}) 한 줄`, card.fact_line);
    }
    for (const st of court.stages) {
      const stl = `법정 ${st.round_number}회차 ${st.witness_name}`;
      add("법정", court.file, st.sub_id, "witness_name", "", `${stl} 증인명`, st.witness_name);
      if (st.call_reason_line) add("법정", court.file, st.sub_id, "call_reason_line", "", `${stl} 증언 전 한마디`, st.call_reason_line);
      add("법정", court.file, st.sub_id, "testimony_text", "", `${stl} 증언`, st.testimony_text);
      for (const [prop, label] of [["evidence_lines", "증거 꺼내는 말"], ["optional_evidence_lines", "없어도 되는 증거 꺼내는 말"], ["fallback_evidence_lines", "증거 꺼내는 말(대체)"]]) {
        st[prop].forEach((l, i) => add("법정", court.file, st.sub_id, prop, String(i), `${stl} ${label}[${i + 1}]`, l, "string_array", "Array[String]"));
      }
      if (st.prosecutor_line_broken) add("법정", court.file, st.sub_id, "prosecutor_line_broken", "", `${stl} 검사 마무리 말`, st.prosecutor_line_broken);
      st.missing_lines.forEach((l, i) => add("법정", court.file, st.sub_id, "missing_lines", String(i), `${stl} 검사부족[${i + 1}]`, l, "string_array", "Array[String]"));
      (st.missing_wrong_lines || []).forEach((l, i) => add("법정", court.file, st.sub_id, "missing_wrong_lines", String(i), `${stl} 부족시증인반박[${i + 1}]`, l, "string_array", "Array[String]"));
      if (st.fallback_prosecutor_line_broken) add("법정", court.file, st.sub_id, "fallback_prosecutor_line_broken", "", `${stl} 검사 마무리 말(대체)`, st.fallback_prosecutor_line_broken);
      (st.fallback_missing_lines || []).forEach((l, i) => add("법정", court.file, st.sub_id, "fallback_missing_lines", String(i), `${stl} 검사부족대체[${i + 1}]`, l, "string_array", "Array[String]"));
      if (st.fallback_wrong_line) add("법정", court.file, st.sub_id, "fallback_wrong_line", "", `${stl} 증인반박(대체)`, st.fallback_wrong_line);
      add("법정", court.file, st.sub_id, "prosecutor_line_standing", "", `${stl} 검사실패`, st.prosecutor_line_standing);
      add("법정", court.file, st.sub_id, "correct_line", "", `${stl} 증인 무너짐`, st.correct_line);
      if (st.link_line) add("법정", court.file, st.sub_id, "link_line", "", `${stl} 무너진 뒤 검사의 한마디`, st.link_line);
      add("법정", court.file, st.sub_id, "wrong_line", "", `${stl} 증인버팀`, st.wrong_line);
      for (const ev of st.evolutions || []) {
        const evl = `${stl} 감정서(${ev.clue_id})`;
        add("법정", court.file, ev.sub_id, "display_name", "", `${evl} 이름`, ev.display_name);
        add("법정", court.file, ev.sub_id, "content_line", "", `${evl} 내용`, ev.content_line);
        add("법정", court.file, ev.sub_id, "prosecutor_line", "", `${evl} 검사 대사`, ev.prosecutor_line);
      }
    }
    for (const ed of court.endings) {
      add("엔딩", court.file, ed.sub_id, "title", "", `엔딩(${ed.id}) 제목`, ed.title);
      add("엔딩", court.file, ed.sub_id, "text", "", `엔딩(${ed.id}) 본문`, ed.text);
    }
    if (court.investigation) {
      const inv = court.investigation;
      add("법정", court.file, inv.sub_id, "announce_line_culprit", "", "수사발표(진범)", inv.announce_line_culprit);
      add("법정", court.file, inv.sub_id, "announce_line_wrong", "", "수사발표(잘못 지목)", inv.announce_line_wrong);
      add("법정", court.file, inv.sub_id, "wrong_game_over_message", "", "게임오버 문구", inv.wrong_game_over_message);
    }
    if (data.rediscovery && data.rediscovery.exists) {
      const rd = data.rediscovery;
      add("재발견", rd.file, "__resource__", "title_recording", "", "녹음 밑줄 화면 제목", rd.title_recording);
      add("재발견", rd.file, "__resource__", "title_memo", "", "메모 밑줄 화면 제목", rd.title_memo);
      for (const p of rd.points) add("재발견", rd.file, p.sub_id, "text", "", `대목(${p.point_id}) 문구`, p.text);
      for (const it of rd.items) {
        add("재발견", rd.file, it.sub_id, "display_name", "", `재발견(${it.evidence_id}) 이름`, it.display_name);
        add("재발견", rd.file, it.sub_id, "memo_text", "", `재발견(${it.evidence_id}) 메모`, it.memo_text);
      }
      for (const kw of rd.keywords) {
        add("재발견", rd.file, kw.sub_id, "text", "", `키워드(${kw.id}) 표기`, kw.text);
        if (kw.match_text) add("재발견", rd.file, kw.sub_id, "match_text", "", `키워드(${kw.id}) 매칭`, kw.match_text);
      }
    }
    if (data.manuscript && data.manuscript.exists) {
      const ms = data.manuscript;
      add("원고지", ms.file, "__resource__", "look_around_text", "", "원고지 화면의 현장으로 돌아가는 버튼", ms.look_around_text);
      add("원고지", ms.file, "__resource__", "next_text", "", "원고지 화면의 다음 시간대 버튼", ms.next_text);
      for (const para of ms.paragraphs) {
        add("원고지", ms.file, para.sub_id, "template", "", `원고지(${para.id}) 본문`, para.template);
        para.chips.forEach((ch) => add("원고지", ms.file, ch.sub_id, "text", "", `원고지(${para.id}) 낱말(${ch.id})`, ch.text));
      }
    }
    if (data.front_page && data.front_page.exists) {
      const fp = data.front_page;
      add("신문1면", fp.file, "__resource__", "no_draft_text", "", "초고없음 문구", fp.no_draft_text);
      add("신문1면", fp.file, "__resource__", "blank_text", "", "빈칸 표기", fp.blank_text);
      for (const w of fp.words) add("신문1면", fp.file, w.sub_id, "text", "", `신문단어(${w.id})`, w.text);
      fp.aftermaths.forEach((af, i) => add("신문1면", fp.file, af.sub_id, "text", "", `파장(${af.axis}#${i + 1})`, af.text));
      fp.default_aftermaths.forEach((af) => add("신문1면", fp.file, af.sub_id, "text", "", `기본파장(${af.axis})`, af.text));
    }
    const pr = data.photo_regions;
    for (const [k, lbl] of [
      ["reask_line", "사진 다시묻기"],
      ["original_photo_hint_line", "원본사진 힌트"],
      ["exit_confirm_line", "미확인 종료경고"],
      ["exit_evidence_line", "면담종료 확인"],
      ["loupe_hint_line", "사진 살펴보기 안내"],
      ["loupe_miss_line", "빈 곳 짚음"],
      ["loupe_point_hint_line", "지점 짚기 안내"],
      ["loupe_unset_line", "지점 안 짚음 표시"],
      ["loupe_set_line", "지점 짚음 표시"],
    ]) {
      add("사진메모", pr.file, "__resource__", k, "", lbl, pr.tuning[k] || "");
    }
    for (const ph of pr.photos) {
      for (const reg of ph.regions) {
        add("사진메모", pr.file, reg.sub_id, "crop_name", "", `사진영역(${ph.clue_id}/${reg.region_id}) 확대사진 이름`, reg.crop_name);
        add("사진메모", pr.file, reg.sub_id, "memo_text", "", `사진영역(${ph.clue_id}/${reg.region_id}) 메모문구`, reg.memo_text);
      }
    }
    for (const t of data.acquire_texts || []) {
      add("획득·촬영", t.file, t.section, t.prop, "", `${t.group} · ${t.label}`, t.value);
    }
    const shots = data.photo_shots || { shots: [] };
    for (const sh of shots.shots) {
      const name = `사진(${sh.object_id})`;
      add("획득·촬영", shots.file, sh.sub_id, "success_line", "", `${name} 잘 찍었을 때`, sh.success_line);
      (sh.monologue_lines || []).forEach((line, idx) => {
        add("획득·촬영", shots.file, sh.sub_id, "monologue_lines", String(idx), `${name} 찍은 뒤 혼잣말[${idx + 1}]`, line, "string_array");
      });
      sh.stages.forEach((st, idx) => {
        add("획득·촬영", shots.file, st.sub_id, "label", "", `${name} ${idx + 1}단계 이름`, st.label);
        if (st.pass_line) add("획득·촬영", shots.file, st.sub_id, "pass_line", "", `${name} ${idx + 1}단계 통과`, st.pass_line);
      });
    }
    for (const fileEntry of data.extra_texts || []) {
      const shortFile = fileEntry.file.replace(/^assets\/data\//, "");
      for (const sec of fileEntry.sections || []) {
        for (const f of sec.fields || []) {
          const baseLabel = `기타(${shortFile}/${sec.section}) ${f.prop}`;
          if (f.kind === "string_array") {
            (f.value || []).forEach((line, idx) => {
              add("기타신규", fileEntry.file, sec.section, f.prop, String(idx), `${baseLabel}[${idx + 1}]`, line, "string_array", f.array_kind || "PackedStringArray");
            });
          } else {
            add("기타신규", fileEntry.file, sec.section, f.prop, "", baseLabel, f.value || "");
          }
        }
      }
    }
    return rows;
  }

  function csvEscape(s) {
    const str = String(s ?? "");
    if (/[",\r\n]/.test(str)) return `"${str.replace(/"/g, '""')}"`;
    return str;
  }

  function exportCsv(data) {
    const rows = collectCsvRows(data);
    const lines = ["key,category,label,text"];
    for (const r of rows) {
      lines.push([r.key, r.category, r.label, r.text].map(csvEscape).join(","));
    }
    return "\ufeff" + lines.join("\r\n");
  }

  function parseCsvText(text) {
    const clean = text.replace(/^\ufeff/, "");
    const rows = [];
    let row = [];
    let field = "";
    let inQuotes = false;
    for (let i = 0; i < clean.length; i++) {
      const ch = clean[i];
      if (inQuotes) {
        if (ch === '"') {
          if (clean[i + 1] === '"') {
            field += '"';
            i++;
          } else {
            inQuotes = false;
          }
        } else {
          field += ch;
        }
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === ",") {
        row.push(field);
        field = "";
      } else if (ch === "\r" || ch === "\n") {
        if (ch === "\r" && clean[i + 1] === "\n") i++;
        row.push(field);
        rows.push(row);
        row = [];
        field = "";
      } else {
        field += ch;
      }
    }
    if (field.length > 0 || row.length > 0) {
      row.push(field);
      rows.push(row);
    }
    if (rows.length === 0) return [];
    const headers = rows[0].map((h) => h.trim());
    return rows.slice(1).map((r) => {
      const obj = {};
      headers.forEach((h, idx) => (obj[h] = r[idx] ?? ""));
      return obj;
    });
  }

  function parseCsvImport(data, csvText) {
    const currentRows = collectCsvRows(data);
    const byKey = new Map(currentRows.map((r) => [r.key, r]));
    const arrayGroups = new Map();
    for (const r of currentRows) {
      if (r.kind === "string_array") {
        const gk = `${r.file}|${r.section}|${r.prop}`;
        if (!arrayGroups.has(gk)) {
          arrayGroups.set(gk, { file: r.file, section: r.section, prop: r.prop, items: [], array_kind: r.array_kind, dirty: false });
        }
        const grp = arrayGroups.get(gk);
        const idx = Number(r.index);
        while (grp.items.length <= idx) grp.items.push("");
        grp.items[idx] = r.text;
      }
    }

    const field_edits = [];
    const changes = [];
    let skipped_count = 0;

    const csvRows = parseCsvText(csvText);
    // Story 128: 예전 편집기의 CSV는 진술에 [[구절]]과 끊는 /(글자 /는 //)가 들어 있어요. 글만 남겨요.
    const isStatement = (row) => (byKey.get((row.key || "").trim()) || {}).is_statement;
    const isOldCsv = csvRows.some((row) => isStatement(row) && /\[\[|\]\]/.test(row.text));

    for (const row of csvRows) {
      const key = (row.key || "").trim();
      if (!byKey.has(key)) {
        if (key) skipped_count++;
        continue;
      }
      const cur = byKey.get(key);
      let newText = row.text ?? "";
      if (isOldCsv && isStatement(row)) newText = textCuts.read(newText.replace(/\[\[|\]\]/g, "")).text;
      if (newText === cur.text) continue;
      changes.push({ key, label: cur.label, old: cur.text, new: newText });
      if (cur.mark) {
        const read = textCuts.read(newText);
        field_edits.push({ file: cur.file, section: cur.section, prop: cur.prop, kind: "string", value: read.text });
        const { original, ...where } = cur.mark;
        if (where.file && read.marked !== original) field_edits.push({ ...where, value: read.marked, delete_if_empty: true });
      } else if (cur.kind === "string") {
        field_edits.push({ file: cur.file, section: cur.section, prop: cur.prop, kind: "string", value: newText });
      } else {
        const gk = `${cur.file}|${cur.section}|${cur.prop}`;
        const grp = arrayGroups.get(gk);
        grp.items[Number(cur.index)] = newText;
        grp.dirty = true;
      }
    }

    for (const grp of arrayGroups.values()) {
      if (grp.dirty) {
        field_edits.push({
          file: grp.file,
          section: grp.section,
          prop: grp.prop,
          kind: "string_array",
          array_kind: grp.array_kind,
          value: grp.items,
        });
      }
    }

    return { field_edits, changed_count: changes.length, skipped_count, changes: changes.slice(0, 100) };
  }

  return {
    TresDocument,
    textCuts,
    COURT_SCREEN_TEXTS,
    buildDomainData,
    computeUpdatedFiles,
    applyPhotoToClueTres,
    clearPhotoFromClueTres,
    createUnifiedDiff,
    exportCsv,
    parseCsvImport,
    lineIds,
    withLineIds(text) {
      const doc = new TresDocument(text);
      fitLineIds(doc);
      return doc.serialize();
    },
    interviewIds: {
      interviewResName,
      uniqueSubName,
      nextTopStatementId,
      nextUnlinkedStatementId,
      nextUnownedChoiceId,
      nextChildId,
      nextHiddenStatementId,
      topOfStatementId,
      collectInterviewIds,
      renumberInterviewIds,
    },
  };
})();
