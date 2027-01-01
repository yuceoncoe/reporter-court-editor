(() => {
  "use strict";

  // -------------------------------------------------------------------------
  // State
  // -------------------------------------------------------------------------
  const state = {
    backend: null,
    data: null,
    activeTab: "opening",
    search: "",
    clueFilter: "photo", // photo | person | recording | memo | other
    fieldSubTab: "floor1", // floor1 | floor2 | floor3 | timeline
    fieldKindFilter: "all", // all | people | objects
    objectFilter: "has", // 사물 대사: has | none | all
    objectPlace: "", // 맵 이름, ""은 모든 곳
    objectQuery: "",
    objectShowWalls: false, // 대사 없는 창문·유리벽도 보기
    objectOpen: "", // 펼친 사물의 아이디
    interviewSubTab: 0, // session index or "attitude"
    courtSubTab: "stages", // stages | endings | investigation
    courtRound: 1, // 법정 화면에 보이는 회차
    dialogueViewMode: "node", // "node" | "list"
    selectedOpeningSubId: null,
    selectedInterviewNode: null, // { sessionIdx, type: "common"|"statement"|"choice", subId }
    selectedCourtStageSubId: null,
    nodeCanvasScroll: new Map(), // key -> { left, top }
    pendingEdits: new Map(), // key -> { file, section, prop, kind, array_kind, value, original, delete_if_empty }
    structuralOps: [],
    newClues: [],
    photoRegionsDraft: [],
    photoRegionsOriginalJson: "[]",
    selectedPhotoClueId: null,
    selectedRegionIdx: 0,
    photoBgOpacity: 0.5,
    photoPreviewRenderer: null,
    pendingCsvImport: null,
    uiOpen: new Map(), // fold key -> bool (설정창 섹션 접기/펼치기 상태)
    focusFieldKey: null, // 방금 만든 칸: 다음 그리기 때 그 칸에 커서를 둔다
    flashNodeSub: null, // 방금 만든 노드: 다음 그리기 때 그쪽으로 스크롤하고 강조
  };

  // Dialogue box length thresholds (characters)
  const LIMITS = {
    dialogue: { warn: 75, over: 105 },
    description: { warn: 110, over: 160 },
    short: { warn: 24, over: 36 },
    question: { warn: 30, over: 46 },
    ending: { warn: 180, over: 260 },
    note: { warn: 220, over: 400 },
  };

  // -------------------------------------------------------------------------
  // Helpers
  // -------------------------------------------------------------------------
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  // 글 한 줄 칸(input type=text)은 줄바꿈되는 칸으로 만든다. 긴 글을 옆으로 밀지 않고 아래로 늘어난 칸에서 보게 한다.
  // Enter와 붙여 넣은 줄바꿈은 막아 값은 그대로 한 줄이다.
  function isWrapInput(tag, attrs) {
    return tag === "input" && (attrs.type === undefined || attrs.type === "text");
  }

  function makeWrapInput() {
    const node = document.createElement("textarea");
    node.rows = 1;
    node.classList.add("wrap-input");
    node.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.isComposing) e.preventDefault();
    });
    node.addEventListener("input", () => {
      if (/[\r\n]/.test(node.value)) node.value = node.value.replace(/\s*[\r\n]+\s*/g, " ");
    });
    return node;
  }

  // 여러 줄 칸과 줄바꿈 칸은 안의 글만큼 높이를 맞춘다 (칸 안 스크롤 없음)
  function fitTextarea(t) {
    if (!t || t.tagName !== "TEXTAREA" || !t.isConnected || t.offsetParent === null) return;
    t.style.height = "auto";
    t.style.height = `${t.scrollHeight + (t.offsetHeight - t.clientHeight)}px`;
  }

  function fitTextareas(root = document) {
    root.querySelectorAll("textarea").forEach(fitTextarea);
  }

  // 형사가 되묻는 진술: 내밀 증거가 있고 객관식이 아닌 진술
  function askAgainApplies(st) {
    const challenges = st.challenges || [];
    return challenges.length > 0 && !challenges.some((c) => c.is_quiz || (c.quiz_options || []).length > 0);
  }

  function el(tag, attrs = {}, children = []) {
    const wrap = isWrapInput(tag, attrs);
    const node = wrap ? makeWrapInput() : document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (wrap && k === "type") continue;
      if (wrap && k === "value") node.value = String(v);
      else if (k === "class") node.className = wrap ? `${v} wrap-input` : v;
      else if (k === "text") node.textContent = v;
      else if (k === "html") node.innerHTML = v;
      else if (k.startsWith("on") && typeof v === "function") {
        node.addEventListener(k.slice(2).toLowerCase(), v);
      } else if (k === "dataset") {
        for (const [dk, dv] of Object.entries(v)) node.dataset[dk] = dv;
      } else if (v === true) {
        node.setAttribute(k, "");
      } else {
        node.setAttribute(k, String(v));
      }
    }
    for (const child of Array.isArray(children) ? children : [children]) {
      if (child === null || child === undefined || child === false) continue;
      node.appendChild(typeof child === "string" ? document.createTextNode(child) : child);
    }
    return node;
  }

  // 라벨 끝의 개발용 필드 이름 "(blocks_advance_line)"을 화면에서 빼고 마우스를 올릴 때만 보여줌.
  function splitDevLabel(label) {
    const devNames = [];
    const text = String(label || "")
      .replace(/\s*\(([a-z][a-z0-9_]*)(?:,\s*([^)]*))?\)/g, (m, id, rest) => {
        devNames.push(id);
        return rest ? ` (${rest})` : "";
      })
      .trim();
    return { text, title: devNames.length ? `데이터 필드: ${devNames.join(", ")}` : "" };
  }

  function fieldLabel(label, suffix = "") {
    const { text, title } = splitDevLabel(label);
    return el("span", { class: "field-label", text: `${text}${suffix}`, title: title || null });
  }

  function isUiOpen(key, def = false) {
    return state.uiOpen.has(key) ? state.uiOpen.get(key) : def;
  }

  // 접고 펼 수 있는 설정창 섹션. 펼침 상태는 다시 그려도 유지됨.
  function createFoldSection({ key, num = "", title, summary = "", defaultOpen = false, actions = [], children = [], tone = "", variant = "" }) {
    const open = isUiOpen(key, defaultOpen);
    const cls = ["fold-section", variant ? `fold-${variant}` : "", tone ? `tone-${tone}` : "", open ? "is-open" : ""].filter(Boolean).join(" ");
    const section = el("section", { class: cls, dataset: { foldKey: key } });
    const titleNodes = Array.isArray(title) ? title : [el("span", { class: "fold-title", text: title })];
    const summaryNode =
      summary === "" || summary === null || (Array.isArray(summary) && summary.length === 0)
        ? null
        : el("span", { class: "fold-summary" }, Array.isArray(summary) ? summary : [String(summary)]);
    const head = el("button", { type: "button", class: "fold-head", "aria-expanded": open ? "true" : "false" }, [
      el("span", { class: "fold-chev", text: "▶" }),
      num ? el("span", { class: "fold-num", text: num }) : null,
      ...titleNodes,
      summaryNode,
    ]);
    head.addEventListener("click", () => {
      const now = !section.classList.contains("is-open");
      section.classList.toggle("is-open", now);
      head.setAttribute("aria-expanded", now ? "true" : "false");
      state.uiOpen.set(key, now);
    });
    const acts = (actions || []).filter(Boolean);
    section.appendChild(el("div", { class: "fold-head-row" }, [head, acts.length ? el("div", { class: "fold-actions" }, acts) : null]));
    section.appendChild(el("div", { class: "fold-body" }, children));
    return section;
  }

  function showToast(msg, type = "ok") {
    const container = $("#toast-container");
    // 알림은 하나만 둔다 (여러 개가 쌓이면 휴대폰에서 입력칸을 가림)
    $$(".toast:not(.toast-undo)", container).forEach((old) => old.remove());
    const t = el("div", { class: `toast ${type}`, text: msg });
    container.appendChild(t);
    setTimeout(() => t.remove(), 3400);
  }

  function editKey(file, section, prop) {
    return `${file}|${section}|${prop}`;
  }

  function getFieldValue(file, section, prop, original) {
    const key = editKey(file, section, prop);
    if (state.pendingEdits.has(key)) {
      return state.pendingEdits.get(key).value;
    }
    return original;
  }

  function isFieldDirty(file, section, prop) {
    return state.pendingEdits.has(editKey(file, section, prop));
  }

  function hasSectionDirty(file, sections) {
    const list = Array.isArray(sections) ? sections : [sections];
    const set = new Set(list.filter(Boolean));
    for (const edit of state.pendingEdits.values()) {
      if (edit.file === file && set.has(edit.section)) return true;
    }
    return false;
  }

  function createViewModeSwitcher() {
    const isNode = state.dialogueViewMode !== "list";
    return el("div", { class: "view-mode-switch", role: "group", "aria-label": "보기 모드 전환" }, [
      el("button", {
        type: "button",
        class: `view-mode-btn${isNode ? " active" : ""}`,
        text: "🔀 흐름으로 보기",
        onClick: () => {
          if (state.dialogueViewMode === "node") return;
          state.dialogueViewMode = "node";
          renderWorkspace();
        },
      }),
      el("button", {
        type: "button",
        class: `view-mode-btn${!isNode ? " active" : ""}`,
        text: "📋 모두 펼쳐 보기",
        onClick: () => {
          if (state.dialogueViewMode === "list") return;
          state.dialogueViewMode = "list";
          renderWorkspace();
        },
      }),
    ]);
  }

  function createBottomInspector({ title, badges = [], content = null, onClose = null, onPrev = null, onNext = null, hideCardHeader = false, scrollKey = "", emptyHint = "위에서 카드를 누르면 여기에서 대사와 조건을 고칠 수 있어요." }) {
    if (!content) {
      return el("div", { class: "bottom-inspector is-empty" }, [
        el("div", { class: "bottom-inspector-bar" }, [
          el("div", { class: "bottom-inspector-title" }, [
            el("span", { text: "⚙️ 편집 창" }),
            el("span", { style: "font-weight:400; font-size:12px;", text: `— ${emptyHint}` }),
          ]),
        ]),
      ]);
    }

    return el("div", { class: `bottom-inspector${hideCardHeader ? " hide-card-header" : ""}` }, [
      el("div", { class: "bottom-inspector-bar" }, [
        el("div", { class: "bottom-inspector-title" }, [
          ...badges,
          el("span", { text: title }),
        ]),
        el("div", { class: "bottom-inspector-actions" }, [
          el("button", { type: "button", class: "btn btn-ghost btn-sm", text: "이전", title: "이전 블럭 열기", disabled: !onPrev, onClick: onPrev }),
          el("button", { type: "button", class: "btn btn-ghost btn-sm", text: "다음", title: "다음 블럭 열기", disabled: !onNext, onClick: onNext }),
          onClose
            ? el("button", {
                type: "button",
                class: "btn btn-ghost btn-sm",
                text: "✕ 닫기",
                onClick: onClose,
              })
            : null,
        ]),
      ]),
      el("div", { class: "bottom-inspector-body", dataset: { scrollKey: scrollKey || title || "" } }, [content]),
    ]);
  }

  function createNodeCanvas(scrollKey, children) {
    const canvas = el("div", { class: "node-canvas", dataset: { scrollKey } }, children);
    let isRestoring = true;

    canvas._restoreScroll = () => {
      const saved = state.nodeCanvasScroll.get(scrollKey);
      if (saved) {
        isRestoring = true;
        canvas.scrollLeft = saved.left;
        canvas.scrollTop = saved.top;
        requestAnimationFrame(() => {
          canvas.scrollLeft = saved.left;
          canvas.scrollTop = saved.top;
          isRestoring = false;
        });
      } else {
        isRestoring = false;
      }
    };

    canvas.addEventListener("scroll", () => {
      if (isRestoring) return;
      state.nodeCanvasScroll.set(scrollKey, { left: canvas.scrollLeft, top: canvas.scrollTop });
    });

    // Free 2D click-and-drag panning (preserves short clicks on nodes)
    let suppressNextClick = false;
    canvas.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      isRestoring = false;
      const startX = e.clientX;
      const startY = e.clientY;
      const startLeft = canvas.scrollLeft;
      const startTop = canvas.scrollTop;
      let dragged = false;

      const onMove = (ev) => {
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        if (!dragged && Math.hypot(dx, dy) >= 6) {
          dragged = true;
          canvas.classList.add("is-dragging");
        }
        if (dragged) {
          ev.preventDefault();
          canvas.scrollLeft = startLeft - dx;
          canvas.scrollTop = startTop - dy;
          state.nodeCanvasScroll.set(scrollKey, { left: canvas.scrollLeft, top: canvas.scrollTop });
        }
      };

      const onUp = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        if (dragged) {
          canvas.classList.remove("is-dragging");
          suppressNextClick = true;
          setTimeout(() => {
            suppressNextClick = false;
          }, 80);
        }
      };

      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    });

    canvas.addEventListener(
      "click",
      (e) => {
        if (suppressNextClick) {
          e.preventDefault();
          e.stopPropagation();
          suppressNextClick = false;
        }
      },
      true
    );

    return canvas;
  }

  function normalizeScoreDict(obj) {
    const out = {};
    for (const k of Object.keys(obj || {}).sort()) {
      const key = String(k || "").trim();
      const v = parseInt(obj[k], 10);
      if (key && !Number.isNaN(v) && v !== 0) out[key] = v;
    }
    return out;
  }

  function setFieldValue(file, section, prop, value, original, kind = "string", arrayKind = "PackedStringArray", extra = {}) {
    const key = editKey(file, section, prop);
    const same =
      kind === "score_dict"
        ? JSON.stringify(normalizeScoreDict(value)) === JSON.stringify(normalizeScoreDict(original))
        : kind === "string_array" || kind === "string_name_array" || kind === "int_array"
          ? JSON.stringify(value) === JSON.stringify(original)
          : value === original;
    if (same) {
      state.pendingEdits.delete(key);
    } else {
      state.pendingEdits.set(key, {
        file,
        section,
        prop,
        kind,
        array_kind: arrayKind,
        value: kind === "score_dict" ? normalizeScoreDict(value) : value,
        original,
        ...extra,
      });
    }
    updateDirtyUI();
  }

  function isPhotoRegionsDirty() {
    return JSON.stringify(state.photoRegionsDraft) !== state.photoRegionsOriginalJson;
  }

  function getDirtyCount() {
    return (
      Array.from(state.pendingEdits.values()).filter((e) => !e.auto).length +
      state.structuralOps.filter((op) => !op.part_of_move).length +
      state.newClues.length +
      (isPhotoRegionsDirty() ? 1 : 0)
    );
  }

  function updateDirtyUI() {
    if (!undoArming) dropUndo();
    scheduleSnapshot();
    scheduleRequiredWarnings();
    const count = getDirtyCount();
    $("#dirty-count").textContent = String(count);
    $("#btn-diff").disabled = count === 0;
    $("#btn-save").disabled = count === 0;
  }

  function buildSavePayload() {
    const field_edits = Array.from(state.pendingEdits.values()).map((e) => ({
      file: e.file,
      section: e.section,
      prop: e.prop,
      kind: e.kind,
      array_kind: e.array_kind,
      value: e.value,
      delete_if_empty: e.delete_if_empty,
    }));
    const payload = {
      field_edits,
      structural_ops: state.structuralOps,
      new_clues: state.newClues,
    };
    const ivFiles = new Set(((state.data && state.data.interviews && state.data.interviews.sessions) || []).map((s) => s.file));
    const dirtyIvFiles = new Set();
    for (const e of field_edits) {
      if (ivFiles.has(e.file)) dirtyIvFiles.add(e.file);
    }
    for (const op of state.structuralOps) {
      if (ivFiles.has(op.file)) dirtyIvFiles.add(op.file);
    }
    if (dirtyIvFiles.size > 0) {
      const courtFile = state.data && state.data.court ? state.data.court.file : "";
      payload.renumber_interviews = Array.from(dirtyIvFiles).map((file) => ({ file, court_file: courtFile }));
    }
    if (isPhotoRegionsDirty()) {
      payload.photo_regions_update = { photos: state.photoRegionsDraft };
    }
    return payload;
  }

  // 삭제 직전 상태를 보관했다가 "실행 취소"로 되돌린다. 그 뒤에 다른 것을 고치면 버튼은 사라진다.
  let undoToast = null;
  let undoArming = false;

  function dropUndo() {
    if (undoToast) undoToast.remove();
    undoToast = null;
  }

  function armUndo(message) {
    dropUndo();
    undoArming = true;
    const saved = structuredClone({
      data: state.data,
      pendingEdits: state.pendingEdits,
      structuralOps: state.structuralOps,
      newClues: state.newClues,
      photoRegionsDraft: state.photoRegionsDraft,
      selectedInterviewNode: state.selectedInterviewNode,
    });
    // 지우는 일이 끝난 다음에 버튼을 보여 준다
    setTimeout(() => {
      undoArming = false;
      const toast = el("div", { class: "toast ok toast-undo" }, [
        el("span", { text: message }),
        el("button", {
          type: "button",
          class: "btn btn-ghost btn-sm",
          text: "실행 취소",
          onClick: () => {
            dropUndo();
            Object.assign(state, saved);
            updateDirtyUI();
            renderWorkspace();
            showToast("되돌렸어요.", "ok");
          },
        }),
      ]);
      undoToast = toast;
      $("#toast-container").appendChild(toast);
      setTimeout(() => {
        if (undoToast === toast) dropUndo();
      }, 12000);
    }, 0);
  }

  function pushStructuralOp(op) {
    state.structuralOps.push(op);
    updateDirtyUI();
  }

  function nextUniqueSubId(prefix, existingIds) {
    const used = new Set(existingIds);
    let n = existingIds.length + 1;
    let cand = `${prefix}_${n}`;
    while (used.has(cand)) cand = `${prefix}_${++n}`;
    return cand;
  }

  function getClueKindLabels() {
    return (state.data && state.data.meta && state.data.meta.clue_kind_labels) || {
      0: "물증",
      1: "증언",
      2: "사진",
      3: "인물",
      4: "녹음",
      5: "메모",
    };
  }

  // 사진의 핵심 부분 → 게임에서 확대 증거 id ("crop_" + region_id)
  function getCropEvidenceByPhoto() {
    const map = new Map();
    for (const ph of state.photoRegionsDraft || []) {
      const list = [];
      for (const reg of ph.regions || []) {
        const rid = String(reg.region_id || "").trim();
        if (!rid) continue;
        list.push({ id: `crop_${rid}`, regionId: rid, name: String(reg.crop_name || "").trim() || rid });
      }
      if (list.length) map.set(ph.clue_id, list);
    }
    return map;
  }

  function getAllEvidenceOptions({ includeCrops = false } = {}) {
    const labels = getClueKindLabels();
    const opts = [];
    const crops = includeCrops ? getCropEvidenceByPhoto() : new Map();
    for (const c of state.data.clues) {
      const k = Number(getFieldValue(c.file, "__resource__", "kind", c.kind));
      const name = getFieldValue(c.file, "__resource__", "display_name", c.display_name) || c.id;
      const cropList = crops.get(c.id) || [];
      opts.push({
        id: c.id,
        resPath: `res://${c.file}`,
        label: `[${labels[k] || "물증"}] ${name}${cropList.length ? " — 사진 전체(확대 증거도 통과)" : ""} (${c.id})`,
        clue: c,
      });
      for (const cr of cropList) {
        opts.push({
          id: cr.id,
          resPath: "",
          label: `   ↳ [핵심 부분] ${name} — ${
            (cr.name.startsWith(name) ? cr.name.slice(name.length).replace(/^[\s—\-:·]+/, "") : cr.name) || cr.name
          } (${cr.id})`,
          clue: null,
          cropOf: c.id,
        });
      }
    }
    const knownIds = new Set(opts.map((o) => o.id));
    for (const sess of (state.data.interviews && state.data.interviews.sessions) || []) {
      for (const st of sess.statements || []) {
        for (const ch of st.challenges || []) {
          if (ch.is_quiz && ch.clue_id && !knownIds.has(ch.clue_id)) {
            knownIds.add(ch.clue_id);
            const title = (ch.quiz_prompt || st.line || ch.clue_id).slice(0, 26);
            opts.push({
              id: ch.clue_id,
              resPath: "",
              label: `[객관식] ${title} (${ch.clue_id})`,
              clue: null,
            });
          }
        }
      }
    }
    for (const rid of (state.data.meta && state.data.meta.recorder_evidence_ids) || []) {
      if (!knownIds.has(rid)) {
        opts.push({
          id: rid,
          resPath: "",
          label: `[녹음] ${rid}`,
          clue: null,
        });
      }
    }
    return opts;
  }

  // ---------------------------------------------------------------------------
  // 증거 분류 (사진 · 인물 · 녹음 · 메모) 와 증거 고르기 모달
  // ---------------------------------------------------------------------------
  const EV_CATS = [
    { id: "photo", label: "사진", icon: "📷" },
    { id: "person", label: "인물", icon: "👤" },
    { id: "recording", label: "녹음", icon: "🎙" },
    { id: "memo", label: "메모", icon: "📝" },
    { id: "quiz", label: "객관식", icon: "☑️" },
    { id: "other", label: "기타", icon: "📦" },
  ];
  const evCatById = new Map(EV_CATS.map((c) => [c.id, c]));

  // Clue.Kind: 0 물증 · 1 증언 · 2 사진 · 3 인물 · 4 녹취(카세트) · 5 목격 메모
  function clueCategoryOf(clue) {
    const k = Number(getFieldValue(clue.file, "__resource__", "kind", clue.kind));
    if (k === 2) return "photo";
    if (k === 3) return "person";
    if (k === 4) return "recording";
    if (k === 5) return "memo";
    return "other";
  }

  // 현장 인물 질문 = 녹음기에 남는 대화. 질문마다 면담에서 내밀 때의 id:
  //   evidence_id(증거용 녹음: 핵심 질문이 됨) → record_id(제시용 녹음: 진행 영향 없음) → 없음
  function getFieldRecordings() {
    const out = [];
    for (const fl of (state.data.field && state.data.field.floors) || []) {
      for (const p of fl.people || []) {
        const pName = getFieldValue(fl.file, p.sub_id, "display_name", p.display_name) || p.id;
        for (const q of p.questions || []) {
          const evId = getFieldValue(fl.file, q.sub_id, "evidence_id", q.evidence_id || "");
          const recId = getFieldValue(fl.file, q.sub_id, "record_id", q.record_id || "");
          const lines = getFieldValue(fl.file, q.sub_id, "lines", q.lines || []) || [];
          const firstAnswer = lines.find((t) => !String(t).startsWith("나:")) || lines[0] || "";
          out.push({
            floor: fl,
            person: p,
            personName: pName,
            q,
            label: getFieldValue(fl.file, q.sub_id, "label", q.label) || q.id,
            firstAnswer,
            evId,
            recId,
            presentId: evId || recId || "",
          });
        }
      }
    }
    return out;
  }

  // 면담의 정답으로 고른 녹음 대사의 id. 지운 대사의 id를 새 대사에 다시 쓰지 않게 해요.
  function usedLineIds() {
    const out = [];
    for (const sess of (state.data.interviews && state.data.interviews.sessions) || []) {
      for (const st of sess.statements) {
        for (const ch of st.challenges || []) out.push(...getFieldValue(sess.file, ch.sub_id, "correct_lines", ch.correct_lines || []));
      }
    }
    return out;
  }

  // 녹음 하나에 담기는 대사 전부: 기자의 질문, 답변, 때에 따라 바뀌는 답변
  // [{caption, lines: [{id, text, me}]}]. 녹음이 아니면 빈 목록
  function recordingLineGroups(clueId) {
    const groups = [];
    if (!clueId) return groups;
    for (const rec of getFieldRecordings().filter((r) => r.presentId === clueId)) {
      const { q, person } = rec;
      const file = rec.floor.file;
      const prefixes = TresCore.lineIds.questionPrefixes(person.id, q.id);
      const read = (prop) => {
        const texts = getFieldValue(file, q.sub_id, prop, q[prop] || []) || [];
        const ids = TresCore.lineIds.fit(getFieldValue(file, q.sub_id, `${prop}_ids`, q[`${prop}_ids`] || []), texts.length, prefixes[prop]);
        return texts.map((t, i) => ({ id: ids[i], text: String(t).replace(/^나: /, ""), me: String(t).startsWith("나: "), name: rec.personName })).filter((l) => l.text.trim());
      };
      groups.push({ caption: `${rec.personName} · 녹음되는 질문과 답`, lines: [{ id: TresCore.lineIds.labelId(person.id, q.id), text: rec.label, me: true }, ...read("lines")] });
      if (q.has_variant) groups.push({ caption: "다른 시간대의 답변 (그때 물어봐야 녹음돼요)", lines: read("variant_lines") });
      if (q.has_post_clue) groups.push({ caption: "증거를 얻은 뒤의 답변 (그때 물어봐야 녹음돼요)", lines: read("post_clue_lines") });
    }
    return groups.filter((g) => g.lines.length);
  }

  // 녹음이 정답일 때: 그 대화의 모든 대사에서 정답 대사를 고른다 (여러 개 가능)
  function createRecordingLinePicker(sess, ch, clueId) {
    const groups = recordingLineGroups(clueId);
    const all = groups.flatMap((g) => g.lines);
    const box = el("div", { class: "cut-preview line-pick" });
    box.dataset.fkey = editKey(sess.file, ch.sub_id, "correct_lines");
    const chosenNow = () => getFieldValue(sess.file, ch.sub_id, "correct_lines", ch.correct_lines || []);
    const store = (on) => {
      const next = all.map((l) => l.id).filter((id) => on.has(id));
      setFieldValue(sess.file, ch.sub_id, "correct_lines", next, ch.correct_lines || [], "string_array", "PackedStringArray", { delete_if_empty: true });
      draw();
    };
    const draw = () => {
      const on = new Set(chosenNow());
      const lost = on.size > 0 && !all.some((l) => on.has(l.id));
      box.classList.toggle("field-dirty", isFieldDirty(sess.file, ch.sub_id, "correct_lines"));
      box.replaceChildren(
        el("div", { class: "cut-title", text: "정답 대사 고르기 (correct_lines) — 여러 개 고를 수 있어요" }),
        el("div", {
          class: `cut-caption${lost ? " line-pick-lost" : ""}`,
          text: lost
            ? "⚠ 정답으로 골라 둔 대사가 지워졌어요. 다시 골라 주세요."
            : on.size
            ? "✓ 표시한 대사 중 하나에 밑줄을 그으면 정답이에요."
            : "아직 고르지 않았어요. 이대로면 밑줄 없이 이 녹음만 내도 정답이에요.",
        }),
        ...groups.flatMap((g) => [
          el("div", { class: "cut-caption", text: g.caption }),
          ...g.lines.map((l) =>
            el("button", {
              type: "button",
              class: `line-pick-row${on.has(l.id) ? " on" : ""}${l.me ? " me" : ""}`,
              "aria-pressed": on.has(l.id) ? "true" : "false",
              title: l.id,
              onClick: () => {
                if (on.has(l.id)) on.delete(l.id);
                else on.add(l.id);
                store(on);
              },
            }, [
              el("span", { class: "line-pick-mark", text: on.has(l.id) ? "✓" : "" }),
              el("span", { class: "line-pick-name", text: l.me ? "나" : l.name }),
              el("span", { class: "line-pick-text", text: l.text }),
            ])
          ),
        ])
      );
    };
    draw();
    return box;
  }

  // 아직 id가 없는 질문에 제시용 녹음 id(record_id)를 붙임. 현장 진행에는 영향 없음.
  function assignRecordId(rec) {
    if (rec.presentId) return rec.presentId;
    const taken = new Set(getEvidenceCatalog({ includeCrops: true, includeQuiz: true }).map((it) => it.id));
    const base = `rec_${String(rec.person.id).replace(/^person_/, "")}_${rec.q.id}`.replace(/[^A-Za-z0-9_]/g, "_");
    let id = base;
    for (let i = 2; taken.has(id); i++) id = `${base}_${i}`;
    setFieldValue(rec.floor.file, rec.q.sub_id, "record_id", id, rec.q.record_id || "", "string_name", "PackedStringArray", { delete_if_empty: true });
    return id;
  }

  // 고를 수 있는 모든 증거 목록. includeCrops: 사진 핵심 부분, includeQuiz: 객관식 반박 id
  function getEvidenceCatalog({ includeCrops = false, includeQuiz = false } = {}) {
    const items = [];
    const known = new Set();
    const crops = includeCrops ? getCropEvidenceByPhoto() : new Map();
    for (const c of state.data.clues) {
      const name = getFieldValue(c.file, "__resource__", "display_name", c.display_name) || c.id;
      const cat = clueCategoryOf(c);
      const desc =
        cat === "memo"
          ? getFieldValue(c.file, "__resource__", "memo_text", c.memo_text) || getFieldValue(c.file, "__resource__", "description", c.description)
          : cat === "recording"
          ? getFieldValue(c.file, "__resource__", "transcript_line", c.transcript_line) || getFieldValue(c.file, "__resource__", "description", c.description)
          : getFieldValue(c.file, "__resource__", "description", c.description);
      items.push({ id: c.id, cat, name, desc: desc || "", img: c.photo_url || "" });
      known.add(c.id);
      for (const cr of crops.get(c.id) || []) {
        const short = (cr.name.startsWith(name) ? cr.name.slice(name.length).replace(/^[\s—\-:·]+/, "") : cr.name) || cr.name;
        items.push({ id: cr.id, cat: "photo", name: short, desc: `${name}의 핵심 부분 — 이 부분의 확대 증거로만 통과`, cropOf: c.id, cropOfName: name });
        known.add(cr.id);
      }
    }
    // 녹음: 현장 대화 전부 (증거용 / 제시용 / 아직 id 없음)
    for (const rec of getFieldRecordings()) {
      const kindNote = rec.evId ? "증거용 녹음" : rec.recId ? "제시용 녹음" : "";
      if (rec.presentId) {
        if (known.has(rec.presentId)) continue; // 같은 id를 쓰는 질문이 여럿이면 첫 질문만
        items.push({ id: rec.presentId, cat: "recording", name: `${rec.personName} · ${rec.label}`, desc: rec.firstAnswer, recNote: kindNote, person: rec.personName });
        known.add(rec.presentId);
      } else {
        items.push({
          id: "",
          cat: "recording",
          name: `${rec.personName} · ${rec.label}`,
          desc: rec.firstAnswer,
          recNote: "고르면 제시용 녹음 id가 붙어요",
          person: rec.personName,
          assign: () => assignRecordId(rec),
          key: `assign:${rec.q.sub_id}`,
        });
      }
    }
    for (const rid of (state.data.meta && state.data.meta.recorder_evidence_ids) || []) {
      if (known.has(rid) || rid.startsWith("mc_") || rid.startsWith("crop_")) continue;
      items.push({ id: rid, cat: "recording", name: rid, desc: "현장 질문에서 찾지 못한 녹음 id", recNote: "연결 없음" });
      known.add(rid);
    }
    if (includeQuiz) {
      for (const sess of (state.data.interviews && state.data.interviews.sessions) || []) {
        for (const st of sess.statements || []) {
          for (const ch of st.challenges || []) {
            if (!ch.is_quiz) continue;
            const qid = ch.clue_id || `mc_${st.id}`;
            if (known.has(qid)) continue;
            const prompt = getFieldValue(sess.file, ch.sub_id, "quiz_prompt", ch.quiz_prompt || "") || getFieldValue(sess.file, st.sub_id, "line", st.line) || "";
            items.push({ id: qid, cat: "quiz", name: `${sess.title || "면담"} · 진술 ${st.id}`, desc: prompt });
            known.add(qid);
          }
        }
      }
    }
    return items;
  }

  function describeEvidenceId(id, catalog) {
    if (!id) return null;
    const it = (catalog || getEvidenceCatalog({ includeCrops: true, includeQuiz: true })).find((x) => x.id === id);
    return it || { id, cat: "other", name: id, desc: "목록에 없는 id (직접 지정)", unknown: true };
  }

  // 사진/인물/녹음/메모 탭으로 나눠 보여 주고 하나를 고르는 모달
  function openEvidencePicker({ title = "증거 고르기", current = "", includeCrops = false, includeQuiz = false, onlyCats = null, noAssign = false, allowEmpty = false, emptyLabel = "선택 안 함", onPick }) {
    const catalog = getEvidenceCatalog({ includeCrops, includeQuiz }).filter((it) => (!onlyCats || onlyCats.includes(it.cat)) && !(noAssign && it.assign));
    const cats = EV_CATS.filter((c) => (c.id !== "quiz" || includeQuiz) && (!onlyCats || onlyCats.includes(c.id)))
      .filter((c) => ["photo", "person", "recording", "memo"].includes(c.id) || catalog.some((it) => it.cat === c.id));
    const curItem = catalog.find((it) => it.id === current);
    let activeCat = curItem ? curItem.cat : (cats.find((c) => catalog.some((it) => it.cat === c.id)) || cats[0] || { id: "photo" }).id;
    let query = "";

    const backdrop = el("div", { class: "modal-backdrop ev-picker-backdrop" });
    const close = () => {
      document.removeEventListener("keydown", onKey, true);
      backdrop.remove();
    };
    const pick = (id) => {
      close();
      if (onPick) onPick(id);
    };
    const onKey = (e) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        close();
      }
    };
    document.addEventListener("keydown", onKey, true);
    backdrop.addEventListener("mousedown", (e) => {
      if (e.target === backdrop) close();
    });

    const searchInput = el("input", { type: "search", class: "field-input ev-picker-search", placeholder: "이름·설명 검색" });
    const tabBar = el("div", { class: "ev-picker-tabs" });
    const grid = el("div", { class: "ev-picker-grid" });

    const matches = (it) => {
      if (!query) return true;
      const q = query.toLowerCase();
      return [it.name, it.desc, it.id, it.cropOfName, it.person].some((v) => String(v || "").toLowerCase().includes(q));
    };

    const renderTabs = () => {
      tabBar.innerHTML = "";
      if (cats.length <= 1) return;
      for (const c of cats) {
        const n = catalog.filter((it) => it.cat === c.id && matches(it)).length;
        tabBar.appendChild(
          el("button", {
            type: "button",
            class: `ev-picker-tab${c.id === activeCat ? " active" : ""}${n === 0 ? " empty" : ""}`,
            text: `${c.icon} ${c.label} ${n}`,
            onClick: () => {
              activeCat = c.id;
              renderTabs();
              renderGrid();
            },
          })
        );
      }
    };

    const renderGrid = () => {
      grid.innerHTML = "";
      const list = catalog.filter((it) => it.cat === activeCat && matches(it));
      if (activeCat === "recording" && list.length) {
        grid.appendChild(
          el("div", {
            class: "ev-picker-note",
            text: "현장에서 나눈 대화가 모두 녹음으로 떠요. '증거용 녹음'은 현장 핵심 질문이고, 나머지 대화를 고르면 '제시용 녹음' id가 붙어 면담 정답으로 쓸 수 있어요(현장 진행에는 영향 없음).",
          })
        );
      }
      if (list.length === 0) {
        const cat = evCatById.get(activeCat);
        grid.appendChild(
          el("div", {
            class: "ev-picker-empty",
            text: query
              ? `"${query}"에 맞는 ${cat ? cat.label : ""} 증거가 없어요.`
              : activeCat === "recording"
              ? "현장 인물 질문이 없어요. 현장 탭에서 인물에게 질문을 만들면 그 대화가 여기 녹음으로 나타나요."
              : `${cat ? cat.label : ""} 증거가 없어요.`,
          })
        );
        return;
      }
      const makeCard = (it) => {
        const cat = evCatById.get(it.cat) || evCatById.get("other");
        return el(
          "button",
          {
            type: "button",
            class: `ev-card${it.id && it.id === current ? " selected" : ""}${it.cropOf ? " is-crop" : ""}${it.assign ? " is-unassigned" : ""}`,
            title: it.id || "아직 녹음 id 없음",
            onClick: () => pick(it.assign ? it.assign() : it.id),
          },
          [
            it.img
              ? el("img", { class: "ev-card-thumb", src: it.img, alt: "" })
              : el("span", { class: "ev-card-icon", text: it.cropOf ? "🔍" : cat.icon }),
            el("span", { class: "ev-card-text" }, [
              el("span", {
                class: "ev-card-name",
                text: it.cropOf
                  ? `↳ 핵심 부분 · ${it.name}`
                  : it.person && it.name.startsWith(`${it.person} · `)
                  ? `“${it.name.slice(it.person.length + 3)}”`
                  : it.name,
              }),
              it.desc ? el("span", { class: "ev-card-desc", text: it.cropOf ? "이 부분의 확대 증거로만 통과" : it.desc }) : null,
              it.recNote ? el("span", { class: `ev-card-note${it.assign ? " muted" : ""}`, text: it.recNote }) : null,
            ]),
            it.id && it.id === current ? el("span", { class: "ev-card-check", text: "✓ 선택됨" }) : null,
          ]
        );
      };
      // 사진은 핵심 부분과 한 칸에 묶어서 보여 줌
      const used = new Set();
      let lastPerson = null;
      for (const it of list) {
        const key = it.key || it.id;
        if (used.has(key)) continue;
        used.add(key);
        // 녹음은 인물별로 묶어서 보여 줌
        if (activeCat === "recording" && it.person && it.person !== lastPerson) {
          lastPerson = it.person;
          grid.appendChild(el("div", { class: "ev-picker-subhead", text: `🎙 ${it.person}` }));
        }
        if (it.cropOf) {
          grid.appendChild(el("div", { class: "ev-group" }, [makeCard(it)]));
          continue;
        }
        const crops = list.filter((x) => x.cropOf === it.id);
        crops.forEach((x) => used.add(x.id));
        grid.appendChild(crops.length ? el("div", { class: "ev-group" }, [makeCard(it), ...crops.map(makeCard)]) : makeCard(it));
      }
    };

    searchInput.addEventListener("input", () => {
      query = searchInput.value.trim();
      // 지금 탭에 결과가 없으면 결과가 있는 첫 탭으로 이동
      if (query && !catalog.some((it) => it.cat === activeCat && matches(it))) {
        const firstHit = cats.find((c) => catalog.some((it) => it.cat === c.id && matches(it)));
        if (firstHit) activeCat = firstHit.id;
      }
      renderTabs();
      renderGrid();
    });

    const modal = el("div", { class: "modal modal-wide ev-picker" }, [
      el("div", { class: "modal-header" }, [
        el("h2", { text: title }),
        el("button", { class: "icon-btn", type: "button", text: "✕", onClick: close }),
      ]),
      el("div", { class: "ev-picker-top" }, [searchInput, tabBar]),
      el("div", { class: "modal-body ev-picker-body" }, [grid]),
      el("div", { class: "modal-footer" }, [
        allowEmpty ? el("button", { type: "button", class: "btn btn-danger-ghost", text: emptyLabel, onClick: () => pick("") }) : null,
        el("div", { class: "spacer" }),
        el("button", { type: "button", class: "btn btn-ghost", text: "닫기", onClick: close }),
      ]),
    ]);
    backdrop.appendChild(modal);
    document.body.appendChild(backdrop);
    renderTabs();
    renderGrid();
    const sel = grid.querySelector(".ev-card.selected");
    if (sel) sel.scrollIntoView({ block: "nearest" });
    if (!("ontouchstart" in window)) searchInput.focus();
  }

  // 지금 고른 증거를 보여 주는 버튼. 누르면 모달이 열림.
  function createEvidenceButton({ value, placeholder = "증거 고르기", catalogOpts = {}, onClick }) {
    const it = describeEvidenceId(value, getEvidenceCatalog({ includeCrops: true, includeQuiz: true, ...catalogOpts }));
    const cat = it ? evCatById.get(it.cat) || evCatById.get("other") : null;
    return el(
      "button",
      { type: "button", class: `ev-pick-btn${it ? "" : " is-empty"}${it && it.unknown ? " is-unknown" : ""}`, onClick },
      it
        ? [
            el("span", { class: "ev-pick-icon", text: it.cropOf ? "🔍" : cat.icon }),
            el("span", { class: "ev-pick-text" }, [
              el("span", { class: "ev-pick-name", text: it.cropOf ? `${it.cropOfName} · 핵심 부분: ${it.name}` : it.name }),
              el("span", { class: "ev-pick-sub", text: it.unknown ? `${cat.label} · 목록에 없음` : cat.label, title: it.id }),
            ]),
            el("span", { class: "ev-pick-change", text: "바꾸기" }),
          ]
        : [el("span", { class: "ev-pick-icon", text: "＋" }), el("span", { class: "ev-pick-name", text: placeholder })]
    );
  }

  // createSelectField 대신 쓰는 증거 고르기 칸 (단일 값)
  function createEvidencePickerField({
    file,
    section,
    prop,
    label,
    original,
    kind = "string_name",
    deleteIfEmpty = false,
    includeCrops = false,
    includeQuiz = false,
    onlyCats = null,
    placeholder = "증거 고르기",
    allowEmpty = true,
    emptyLabel = "선택 해제",
    onAfterChange = null,
  }) {
    const row = el("div", { class: "field-row" });
    const render = () => {
      row.innerHTML = "";
      const current = getFieldValue(file, section, prop, original) || "";
      const dirty = isFieldDirty(file, section, prop);
      row.classList.toggle("field-dirty", dirty);
      const apply = (val) => {
        setFieldValue(file, section, prop, val, original, kind, "PackedStringArray", { delete_if_empty: deleteIfEmpty });
        render();
        if (onAfterChange) onAfterChange(val);
      };
      row.appendChild(
        el("div", { class: "field-label-bar" }, [
          fieldLabel(label),
          el("div", { class: "field-meta" }, [
            dirty ? el("button", { class: "revert-btn", type: "button", text: "↺ 되돌리기", onClick: () => apply(original || "") }) : null,
          ]),
        ])
      );
      row.appendChild(
        createEvidenceButton({
          value: current,
          placeholder,
          catalogOpts: { includeCrops, includeQuiz },
          onClick: () =>
            openEvidencePicker({
              title: splitDevLabel(label).text,
              current,
              includeCrops,
              includeQuiz,
              onlyCats,
              allowEmpty,
              emptyLabel,
              onPick: (id) => apply(id),
            }),
        })
      );
    };
    render();
    return row;
  }

  function getSuspectOptions() {
    const out = [];
    for (const c of (state.data && state.data.clues) || []) {
      const k = Number(getFieldValue(c.file, "__resource__", "kind", c.kind));
      if (k === 3 || String(c.id || "").startsWith("person_")) {
        const name = getFieldValue(c.file, "__resource__", "display_name", c.display_name) || c.id;
        out.push({ id: c.id, name, label: name });
      }
    }
    out.sort((a, b) => a.name.localeCompare(b.name, "ko"));
    return out;
  }

  // 0점은 게임에서 점수 없음과 같아 파일에 쓰지 않는다. 그래도 화면의 줄은 ✕를 누를 때까지 남긴다.
  const zeroScoreRows = new Map(); // 칸 열쇠 -> 0점으로 남겨 둔 인물 id 모음

  function createSuspectScoreField({
    file,
    section,
    prop,
    label,
    original = {},
    emptyText = "점수 변동 없음",
    onAfterChange = null,
  }) {
    const suspectOpts = getSuspectOptions();
    const curObj = normalizeScoreDict(getFieldValue(file, section, prop, original || {}));
    const origNorm = normalizeScoreDict(original || {});
    const isDirty = JSON.stringify(curObj) !== JSON.stringify(origNorm);

    const zeroKey = editKey(file, section, prop);
    const zeros = zeroScoreRows.get(zeroKey) || new Set();
    const commit = (nextObj) => {
      zeroScoreRows.set(zeroKey, new Set(Object.keys(nextObj).filter((id) => !nextObj[id])));
      setFieldValue(file, section, prop, nextObj, original || {}, "score_dict");
      if (onAfterChange) onAfterChange(normalizeScoreDict(nextObj));
      else renderWorkspace();
    };

    for (const id of zeros) if (!(id in curObj)) curObj[id] = 0;
    const entries = Object.entries(curObj).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const rowsWrap = el("div", { class: "score-editor-rows" });

    if (entries.length === 0) {
      rowsWrap.appendChild(el("div", { class: "score-empty-note", text: emptyText }));
    } else {
      for (const [personId, delta] of entries) {
        const selOpts = suspectOpts.map((o) => ({ value: o.id, label: o.label }));
        if (!selOpts.some((o) => o.value === personId)) {
          selOpts.unshift({ value: personId, label: `[목록에 없음] ${personId}` });
        }
        const personSel = el(
          "select",
          { class: "field-input" },
          selOpts.map((o) => el("option", { value: o.value, text: o.label, selected: o.value === personId }))
        );
        personSel.addEventListener("change", () => {
          const nextId = personSel.value;
          if (!nextId || nextId === personId) return;
          const next = { ...curObj };
          const prevVal = next[personId] || 0;
          delete next[personId];
          next[nextId] = (next[nextId] || 0) + prevVal;
          commit(next);
        });

        const numInput = el("input", {
          type: "number",
          step: "1",
          class: `field-input score-num-input ${delta > 0 ? "pos" : delta < 0 ? "neg" : ""}`,
          value: String(delta),
        });
        const applyDelta = (val) => {
          const iv = parseInt(val, 10);
          const next = { ...curObj };
          next[personId] = Number.isNaN(iv) ? delta : iv;
          commit(next);
        };
        numInput.addEventListener("change", () => applyDelta(numInput.value));

        const decBtn = el("button", {
          type: "button",
          class: "btn btn-ghost btn-sm",
          text: "-1",
          onClick: () => applyDelta(delta - 1),
        });
        const incBtn = el("button", {
          type: "button",
          class: "btn btn-ghost btn-sm",
          text: "+1",
          onClick: () => applyDelta(delta + 1),
        });
        const delBtn = el("button", {
          type: "button",
          class: "btn btn-danger-ghost btn-sm",
          text: "✕",
          title: "행 삭제",
          onClick: () => {
            const next = { ...curObj };
            delete next[personId];
            commit(next);
          },
        });

        rowsWrap.appendChild(
          el("div", { class: "score-row" }, [
            personSel,
            el("div", { class: "score-stepper" }, [decBtn, numInput, incBtn]),
            delBtn,
          ])
        );
      }
    }

    const plainLabel = splitDevLabel(label);
    // 인물을 고르면 그 인물에게 +1점. 아무나 미리 넣어 두지 않는다.
    const addSel = el("select", { class: "score-add", title: plainLabel.text, "aria-label": `${plainLabel.text} 추가` }, [
      el("option", { value: "", text: entries.length ? "+ 인물 추가" : prop === "initial_suspect_scores" ? "+ 시작 점수" : "+ 의심 점수" }),
      ...suspectOpts.filter((o) => !(o.id in curObj)).map((o) => el("option", { value: o.id, text: o.name })),
    ]);
    addSel.addEventListener("change", () => {
      if (addSel.value) commit({ ...curObj, [addSel.value]: 1 });
    });

    if (entries.length === 0) return el("div", { class: `score-compact${isDirty ? " dirty" : ""}` }, [addSel]);

    return el("div", { class: `score-editor-box${isDirty ? " dirty" : ""}` }, [
      el("div", { class: "score-editor-head" }, [
        fieldLabel(label),
        addSel,
      ]),
      rowsWrap,
    ]);
  }

  function createNumberField({ file, section, prop, label, original, kind = "int", min = undefined, max = undefined, step = undefined, onAfterChange = null }) {
    const cur = getFieldValue(file, section, prop, original);
    const input = el("input", {
      class: "field-input",
      type: "number",
      value: String(cur ?? 0),
      style: "max-width:140px;",
    });
    if (min !== undefined) input.min = String(min);
    if (max !== undefined) input.max = String(max);
    if (step !== undefined) input.step = String(step);
    input.addEventListener("change", () => {
      const val = kind === "float" ? parseFloat(input.value) || 0 : parseInt(input.value, 10) || 0;
      setFieldValue(file, section, prop, val, original, kind);
      if (onAfterChange) onAfterChange(val);
    });
    return el("div", { class: "field-row" }, [
      el("div", { class: "field-label-bar" }, [fieldLabel(label)]),
      input,
    ]);
  }

  function createSelectField({
    file,
    section,
    prop,
    label,
    original,
    options,
    kind = "string_name",
    deleteIfEmpty = false,
    onAfterChange = null,
  }) {
    const current = getFieldValue(file, section, prop, original);
    const dirty = isFieldDirty(file, section, prop);
    const selectEl = el(
      "select",
      { class: "field-input" },
      []
    );
    const groups = new Map();
    for (const opt of options) {
      const node = el("option", { value: String(opt.value), text: opt.label, selected: String(opt.value) === String(current) });
      if (opt.group && !groups.has(opt.group)) {
        groups.set(opt.group, el("optgroup", { label: opt.group }));
        selectEl.appendChild(groups.get(opt.group));
      }
      (opt.group ? groups.get(opt.group) : selectEl).appendChild(node);
    }
    const revertBtn = el("button", {
      class: "revert-btn",
      text: "↺ 되돌리기",
      type: "button",
      style: dirty ? "" : "display:none",
    });

    const row = el("div", { class: `field-row${dirty ? " field-dirty" : ""}` }, [
      el("div", { class: "field-label-bar" }, [
        fieldLabel(label),
        el("div", { class: "field-meta" }, [revertBtn]),
      ]),
      selectEl,
    ]);

    const applyVal = (rawVal) => {
      const val = kind === "int" ? Number(rawVal) : rawVal;
      setFieldValue(file, section, prop, val, original, kind, "PackedStringArray", {
        delete_if_empty: deleteIfEmpty,
      });
      const nowDirty = isFieldDirty(file, section, prop);
      row.classList.toggle("field-dirty", nowDirty);
      revertBtn.style.display = nowDirty ? "" : "none";
      if (onAfterChange) onAfterChange(val);
    };

    selectEl.addEventListener("change", () => applyVal(selectEl.value));
    revertBtn.addEventListener("click", () => {
      selectEl.value = String(original);
      applyVal(original);
    });
    return row;
  }

  function createClueEvidencePicker({ file, section, cluePathOriginal, evidenceIdOriginal, allowRecorder = true }) {
    const wrapper = el("div", { class: "sub-block", style: "background:#f6f1e7;" });

    function render() {
      wrapper.innerHTML = "";
      const curCluePath = getFieldValue(file, section, "clue", cluePathOriginal || "");
      const curEvId = allowRecorder ? getFieldValue(file, section, "evidence_id", evidenceIdOriginal || "") : "";
      const mode = curCluePath ? "clue" : curEvId ? "recorder" : "none";

      const modeSelect = el("select", { class: "field-input" }, [
        el("option", { value: "none", text: "증거를 주지 않는다", selected: mode === "none" }),
        el("option", { value: "clue", text: "소지품에 증거를 넣어 준다", selected: mode === "clue" }),
        allowRecorder
          ? el("option", { value: "recorder", text: "대화를 녹음 증거로 준다", selected: mode === "recorder" })
          : null,
      ]);

      modeSelect.addEventListener("change", () => {
        const nextMode = modeSelect.value;
        if (nextMode === "none") {
          setFieldValue(file, section, "clue", "", cluePathOriginal || "", "ext_resource");
          if (allowRecorder) setFieldValue(file, section, "evidence_id", "", evidenceIdOriginal || "", "string_name", "PackedStringArray", { delete_if_empty: true });
        } else if (nextMode === "clue") {
          const firstClue = state.data.clues[0];
          const targetPath = curCluePath || (firstClue ? `res://${firstClue.file}` : "");
          setFieldValue(file, section, "clue", targetPath, cluePathOriginal || "", "ext_resource");
          if (allowRecorder) setFieldValue(file, section, "evidence_id", "", evidenceIdOriginal || "", "string_name", "PackedStringArray", { delete_if_empty: true });
        } else if (nextMode === "recorder") {
          const recIds = (state.data.meta && state.data.meta.recorder_evidence_ids) || [];
          setFieldValue(file, section, "clue", "", cluePathOriginal || "", "ext_resource");
          setFieldValue(file, section, "evidence_id", curEvId || recIds[0] || "ev_new_recording", evidenceIdOriginal || "", "string_name", "PackedStringArray", { delete_if_empty: true });
        }
        render();
      });

      wrapper.appendChild(
        el("div", { class: "field-row" }, [
          el("span", { class: "field-label", text: "여기서 얻는 증거" }),
          modeSelect,
        ])
      );

      if (mode === "clue") {
        const labels = getClueKindLabels();
        const clueOpts = state.data.clues.map((c) => {
          const k = Number(getFieldValue(c.file, "__resource__", "kind", c.kind));
          const name = getFieldValue(c.file, "__resource__", "display_name", c.display_name) || c.id;
          return { value: `res://${c.file}`, label: `[${labels[k] || "물증"}] ${name} (${c.id})` };
        });
        if (curCluePath && !clueOpts.some((o) => o.value === curCluePath)) {
          clueOpts.unshift({ value: curCluePath, label: curCluePath });
        }
        const clueSel = el(
          "select",
          { class: "field-input" },
          clueOpts.map((o) => el("option", { value: o.value, text: o.label, selected: o.value === curCluePath }))
        );
        clueSel.addEventListener("change", () => {
          setFieldValue(file, section, "clue", clueSel.value, cluePathOriginal || "", "ext_resource");
          render();
        });
        wrapper.appendChild(
          el("div", { class: "field-row" }, [
            el("span", { class: "field-label", text: "얻을 증거 고르기" }),
            clueSel,
          ])
        );

        const matchedClue = state.data.clues.find((c) => `res://${c.file}` === curCluePath);
        if (matchedClue) {
          const kindOpts = Object.entries(labels).map(([k, v]) => ({ value: Number(k), label: `${v} (${k})` }));
          wrapper.appendChild(
            createSelectField({
              file: matchedClue.file,
              section: "__resource__",
              prop: "kind",
              label: `고른 증거의 종류`,
              original: matchedClue.kind,
              options: kindOpts,
              kind: "int",
              onAfterChange: () => render(),
            })
          );
        }
      } else if (mode === "recorder") {
        const recIds = Array.from(
          new Set([...((state.data.meta && state.data.meta.recorder_evidence_ids) || []), ...(curEvId ? [curEvId] : [])])
        );
        const recSel = el("select", { class: "field-input" }, [
          ...recIds.map((id) => el("option", { value: id, text: `[녹음] ${id}`, selected: id === curEvId })),
          el("option", { value: "__custom__", text: "✏️ 새 녹음 증거 id 직접 쓰기…" }),
        ]);
        recSel.addEventListener("change", () => {
          if (recSel.value === "__custom__") {
            const custom = prompt("새 녹음 증거의 id를 써 주세요 (영문·숫자·밑줄, 예: ev14_new_recording):");
            if (custom && custom.trim()) {
              const clean = custom.trim().replace(/[^A-Za-z0-9_]/g, "_");
              if (!state.data.meta.recorder_evidence_ids.includes(clean)) {
                state.data.meta.recorder_evidence_ids.push(clean);
              }
              setFieldValue(file, section, "evidence_id", clean, evidenceIdOriginal || "", "string_name", "PackedStringArray", { delete_if_empty: true });
            }
            render();
            return;
          }
          setFieldValue(file, section, "evidence_id", recSel.value, evidenceIdOriginal || "", "string_name", "PackedStringArray", { delete_if_empty: true });
          render();
        });
        wrapper.appendChild(
          el("div", { class: "field-row" }, [
            fieldLabel("녹음 증거 id (evidence_id)"),
            recSel,
          ])
        );
      }
    }

    render();
    return wrapper;
  }

  // 새 증거는 한 화면에서 종류·이름을 고른다. id는 알아서 채우고, 원하면 바꾼다.
  const NEW_CLUE_KINDS = [
    [2, "📷 사진", "photo"],
    [3, "👤 인물", "person"],
    [4, "🎙 녹음", "cassette"],
    [5, "📝 메모", "memo"],
    [0, "🔎 물증", "evidence"],
    [1, "💬 증언", "testimony"],
  ];

  function nextClueId(prefix) {
    let n = 1;
    while (state.data.clues.some((c) => c.id === `${prefix}_new_${n}`)) n++;
    return `${prefix}_new_${n}`;
  }

  function promptNewClue() {
    const current = NEW_CLUE_KINDS.find(([, , prefix]) => prefix === state.clueFilter) || NEW_CLUE_KINDS[0];
    let kind = current[0];
    let idTouched = false;
    const nameInput = el("input", { type: "text", class: "field-input", placeholder: "예: 상가 영수증" });
    const idInput = el("input", { type: "text", class: "field-input", value: nextClueId(current[2]) });
    idInput.addEventListener("input", () => (idTouched = true));
    const kindBar = el("div", { class: "pill-bar" });
    const drawKinds = () =>
      kindBar.replaceChildren(
        ...NEW_CLUE_KINDS.map(([value, label, prefix]) =>
          el("button", {
            type: "button",
            class: `pill${kind === value ? " active" : ""}`,
            text: label,
            onClick: () => {
              kind = value;
              if (!idTouched) idInput.value = nextClueId(prefix);
              drawKinds();
            },
          })
        )
      );
    drawKinds();
    const close = () => backdrop.remove();
    const create = () => {
      const id = idInput.value.trim().replace(/[^A-Za-z0-9_]/g, "_");
      const name = nameInput.value.trim();
      if (!name) return showToast("게임에 보일 이름을 써 주세요.", "err");
      if (!id) return showToast("id를 써 주세요.", "err");
      if (state.data.clues.some((c) => c.id === id)) return showToast(`이미 있는 id예요: ${id}`, "err");
      close();
      addNewClue(id, name, kind);
    };
    const backdrop = el("div", { class: "modal-backdrop" }, [
      el("div", { class: "modal" }, [
        el("div", { class: "modal-header" }, [el("h2", { text: "새 증거 추가" }), el("button", { type: "button", class: "icon-btn", text: "✕", onClick: close })]),
        el("div", { class: "modal-body new-clue-body" }, [
          el("span", { class: "field-label", text: "종류" }),
          kindBar,
          el("label", {}, [el("span", { class: "field-label", text: "게임에 보이는 이름" }), nameInput]),
          el("details", {}, [el("summary", { text: "id 바꾸기 (영문·숫자·밑줄)" }), idInput]),
        ]),
        el("div", { class: "modal-footer" }, [
          el("div", { class: "spacer" }),
          el("button", { type: "button", class: "btn btn-ghost", text: "취소", onClick: close }),
          el("button", { type: "button", class: "btn btn-primary", text: "만들기", onClick: create }),
        ]),
      ]),
    ]);
    document.body.appendChild(backdrop);
    nameInput.focus();
  }

  function addNewClue(id, name, kind) {
    const labels = getClueKindLabels();
    const file = `assets/data/clues/${id}.tres`;
    const newClue = {
      file,
      filename: `${id}.tres`,
      id,
      kind,
      kind_label: labels[kind] || "물증",
      display_name: name,
      description: "",
      photo_caption: "",
      person_note: "",
      transcript_line: "",
      memo_text: "",
      photo_subject: 0,
      photo_path: "",
      photo_url: "",
    };
    state.newClues.push(newClue);
    state.data.clues.unshift(newClue);
    updateDirtyUI();
    state.activeTab = "clues";
    state.clueFilter = clueCategoryOf(newClue);
    state.uiOpen.set(`card:clue:${id}`, true);
    clearSearch();
    renderWorkspace();
    window.scrollTo(0, 0);
    $("#workspace").scrollTop = 0;
    showToast(`새 증거 "${newClue.display_name}" 추가됨 (저장하기를 눌러 반영하세요)`, "ok");
  }

  function matchesSearch(...texts) {
    const q = state.search.trim().toLowerCase();
    if (!q) return true;
    return texts.some((t) => {
      if (Array.isArray(t)) return t.some((x) => String(x || "").toLowerCase().includes(q));
      return String(t || "").toLowerCase().includes(q);
    });
  }

  function countChars(text) {
    return (text || "").replace(/\n/g, "").length;
  }

  function formatCounter(text, limit) {
    const len = countChars(text);
    const lines = (text || "").split("\n").length;
    const lineNote = lines > 1 ? ` · ${lines}줄` : "";
    let cls = "char-counter";
    let warn = "";
    if (limit) {
      if (len > limit.over) {
        cls += " over";
        warn = " · 길이 초과 주의";
      } else if (len >= limit.warn) {
        cls += " warn";
        warn = " · 다소 김";
      }
    }
    return { cls, text: `${len}자${lineNote}${warn}` };
  }

  // -------------------------------------------------------------------------
  // Reusable Field Components
  // -------------------------------------------------------------------------
  // 대사 한 줄의 [흔들림·진동] 체크 (story 252). 데이터에서는 글 속성 P 옆의 P_shake예요.
  function createShakeCheck(fkey, checked, onChange) {
    const box = el("input", { type: "checkbox", checked });
    box.dataset.fkey = fkey;
    box.addEventListener("change", () => onChange(box.checked));
    return el("label", { class: "checkbox-row shake-check" }, [box, el("span", { text: "흔들림·진동" })]);
  }

  function createTextField({
    file,
    section,
    prop,
    label,
    original,
    multiline = true,
    limit = LIMITS.dialogue,
    placeholder = "",
    mirror = null, // { prop, original }: 같은 글을 함께 써 넣을 다른 칸
    shake, // 저장된 표시(true/false). 주면 [흔들림·진동] 체크가 붙어요
  }) {
    const current = getFieldValue(file, section, prop, original);
    const shakeProp = `${prop}_shake`;
    const isDirty = () => isFieldDirty(file, section, prop) || isFieldDirty(file, section, shakeProp);
    const dirty = isDirty();
    const counterInfo = formatCounter(current, limit);
    const counterEl = el("span", { class: counterInfo.cls, text: counterInfo.text });
    const revertBtn = el("button", {
      class: "revert-btn",
      text: "↺ 되돌리기",
      type: "button",
      style: dirty ? "" : "display:none",
    });

    const inputEl = multiline
      ? el("textarea", {
          class: "field-textarea",
          rows: Math.min(6, Math.max(2, Math.ceil((current || "").length / 42) + ((current || "").split("\n").length - 1))),
          placeholder,
        })
      : el("input", {
          class: "field-input",
          type: "text",
          placeholder,
        });
    inputEl.value = current || "";
    inputEl.dataset.fkey = editKey(file, section, prop);

    const paintDirty = () => {
      const nowDirty = isDirty();
      row.classList.toggle("field-dirty", nowDirty);
      revertBtn.style.display = nowDirty ? "" : "none";
    };
    const setShake = (on) => {
      setFieldValue(file, section, shakeProp, on, shake, "flag");
      paintDirty();
    };
    const shakeCheck =
      shake === undefined
        ? null
        : createShakeCheck(editKey(file, section, shakeProp), getFieldValue(file, section, shakeProp, shake), setShake);

    const row = el("div", { class: `field-row${dirty ? " field-dirty" : ""}` }, [
      el("div", { class: "field-label-bar" }, [
        fieldLabel(label),
        el("div", { class: "field-meta" }, [counterEl, revertBtn]),
      ]),
      inputEl,
      shakeCheck,
    ]);

    const sync = (val) => {
      setFieldValue(file, section, prop, val, original, "string");
      if (mirror) setFieldValue(file, section, mirror.prop, val, mirror.original, "string");
      paintDirty();
      const ci = formatCounter(val, limit);
      counterEl.className = ci.cls;
      counterEl.textContent = ci.text;
    };

    inputEl.addEventListener("input", () => sync(inputEl.value));
    revertBtn.addEventListener("click", () => {
      inputEl.value = original || "";
      sync(original || "");
      if (shakeCheck) {
        shakeCheck.querySelector("input").checked = shake;
        setShake(shake);
      }
    });

    return row;
  }

  // -------------------------------------------------------------------------
  // Story 247: 메모를 "/"로 끊는 글, 나뉜 문구 미리 보기, 정답 문구 고르기
  // -------------------------------------------------------------------------
  const cutPreviews = new Set();

  // 화면에 붙어 있는 미리 보기를 지금 값으로 다시 그려요.
  function refreshCutPreviews() {
    for (const view of [...cutPreviews]) {
      if (!view.node.isConnected) cutPreviews.delete(view);
      else view.draw();
    }
  }
  document.addEventListener("change", refreshCutPreviews);

  function liveCutView(node, draw) {
    cutPreviews.add({ node, draw });
    draw();
    return node;
  }

  function memoMarkEdit(clue) {
    const rd = state.data.rediscovery;
    return {
      file: rd.file,
      section: "__resource__",
      prop: `memo_marks:${clue.id}`,
      kind: "dict_entry",
      original: (rd.memo_marks || {})[clue.id] || "",
    };
  }

  function liveMemo(clue) {
    const get = (prop) => getFieldValue(clue.file, "__resource__", prop, clue[prop] || "");
    const body = get("memo_text") || get("description");
    const mark = memoMarkEdit(clue);
    return { body, phrases: TresCore.textCuts.memoPhrases(body, getFieldValue(mark.file, mark.section, mark.prop, mark.original)) };
  }

  function pieceChips(pieces, onPick = null) {
    return el(
      "div",
      { class: "cut-chips" },
      pieces.map((pc) =>
        onPick
          ? el("button", {
              type: "button",
              class: `cut-chip${pc.on ? " on" : ""}`,
              "aria-pressed": pc.on ? "true" : "false",
              text: pc.on ? `✓ ${pc.text}` : pc.text,
              onClick: () => onPick(pc.text),
            })
          : el("span", { class: "cut-chip", text: pc.text })
      )
    );
  }

  // 게임에서 눌리는 조각 그대로예요. rows(): [{caption, pieces}]
  function createPiecePreview(rows) {
    const box = el("div", { class: "cut-preview" });
    let drawn = "";
    return liveCutView(box, () => {
      const now = rows();
      // 달라진 것이 없으면 그대로 둬요. 글 칸을 벗어날 때(change) 다시 만들면 누르던 것이 사라져요.
      const signature = JSON.stringify(now.map((r) => [r.caption, r.pieces.map((pc) => pc.text)]));
      if (signature === drawn) return;
      drawn = signature;
      box.replaceChildren(
        ...now.map((row) =>
          el("div", {}, [el("div", { class: "cut-caption", text: `${row.caption} · 나뉘는 조각 ${row.pieces.length}개` }), pieceChips(row.pieces)])
        )
      );
    });
  }

  // 정답 문구 고르기. model(chosen): {rows: [{caption, pieces: [{text, on}]}], note}. 줄마다 ✓가 하나는 남아요.
  function createAnswerPicker({ title, file, section, prop, original, model }) {
    const box = el("div", { class: "cut-preview cut-answers" });
    box.dataset.fkey = editKey(file, section, prop);
    let drawn = "";
    const chosenNow = () => getFieldValue(file, section, prop, original);
    const store = (next) => {
      setFieldValue(file, section, prop, next, original, "string_array", "PackedStringArray", { delete_if_empty: true });
      refreshCutPreviews();
    };
    const onTexts = (rows) => new Set(rows.flatMap((r) => r.pieces).filter((pc) => pc.on).map((pc) => pc.text));
    const pick = (text) => {
      const { rows } = model(chosenNow());
      const on = onTexts(rows);
      if (on.has(text)) {
        on.delete(text);
        const emptied = rows.some((r) => r.pieces.some((pc) => pc.text === text) && !r.pieces.some((pc) => on.has(pc.text)));
        if (emptied) {
          showToast("정답은 하나 이상 있어야 해요. 다른 것을 먼저 고른 다음 꺼 주세요.", "err");
          return;
        }
      } else {
        on.add(text);
      }
      const texts = [...new Set(rows.flatMap((r) => r.pieces.map((pc) => pc.text)))];
      // 저장된 고르기가 없었고 기본 정답과 같아지면 아무것도 새로 적지 않아요.
      const byDefault = onTexts(model([]).rows);
      const isDefault = !original.length && texts.every((t) => byDefault.has(t) === on.has(t));
      store(isDefault ? [] : texts.filter((t) => on.has(t)));
    };
    const draw = () => {
      const chosen = chosenNow();
      const { rows, note } = model(chosen);
      const signature = JSON.stringify([note, chosen, isFieldDirty(file, section, prop), rows.map((r) => [r.caption, r.pieces.map((pc) => [pc.text, pc.on])])]);
      if (signature === drawn) return;
      drawn = signature;
      box.classList.toggle("field-dirty", isFieldDirty(file, section, prop));
      box.replaceChildren(
        el("div", { class: "cut-title", text: title }),
        ...rows.map((row) => el("div", {}, [el("div", { class: "cut-caption", text: row.caption }), pieceChips(row.pieces, pick)])),
        el("div", { class: "cut-caption", text: note }),
        ...(chosen.length
          ? [el("button", { type: "button", class: "btn btn-ghost btn-sm cut-reset", text: "직접 고른 것 지우고 기본 정답으로", onClick: () => store([]) })]
          : [])
      );
    };
    return liveCutView(box, draw);
  }

  const LAST_ANSWER_NOTE = " ✓가 하나는 있어야 해서 마지막 ✓는 끌 수 없어요. 바꾸려면 새것을 먼저 켜고 끄세요.";

  // 메모: interview_session.gd _point_matches와 같아요.
  function memoAnswerModel(sess, ch, clue, chosen) {
    const { body, phrases } = liveMemo(clue);
    const rd = state.data.rediscovery;
    const points = (rd.points || [])
      .map((pt) => ({
        id: getFieldValue(rd.file, pt.sub_id, "point_id", pt.point_id || ""),
        evidence: getFieldValue(rd.file, pt.sub_id, "evidence_id", pt.evidence_id || ""),
        text: getFieldValue(rd.file, pt.sub_id, "text", pt.text || ""),
      }))
      .filter((pt) => pt.evidence === clue.id && pt.text);
    const pointOf = (phrase) => {
      const whole = points.find((pt) => phrase.text.includes(pt.text));
      const cut = phrase.span && points.find((pt) => TresCore.textCuts.overlaps(phrase.span, body, pt.text));
      return (whole || cut || {}).id || "other";
    };
    const pointId = getFieldValue(sess.file, ch.sub_id, "point_id", ch.point_id || "");
    const byHand = phrases.some((pc) => chosen.includes(pc.text));
    const pieces = phrases.map((pc) => ({ text: pc.text, on: byHand ? chosen.includes(pc.text) : !pointId || pointOf(pc) === pointId }));
    let note = "✓ 표시한 문구 중 하나에 밑줄을 그으면 정답이에요." + LAST_ANSWER_NOTE;
    if (!byHand && pointId) note += " 지금은 '정답 대목'에 맞춰 표시했어요. 문구를 누르면 직접 고른 것이 앞서요.";
    if (!byHand && !pointId) note += " 지금은 모두 ✓라서 어느 문구든 정답이에요. 정답이 아닌 문구를 눌러 끄세요.";
    if (pieces.length && !pieces.some((pc) => pc.on)) note = "'정답 대목'에 맞는 문구가 없어서 게임에서 맞힐 수 없어요. 문구를 하나 이상 골라야 저장할 수 있어요.";
    return { rows: [{ caption: `메모 문구 ${pieces.length}개`, pieces }], note };
  }

  // 반박의 정답 증거가 메모면 그 증거를, 아니면 null
  function memoClueOf(sess, ch) {
    const id = getFieldValue(sess.file, ch.sub_id, "clue_id", ch.clue_id || "");
    const clue = (state.data.clues || []).find((c) => c.id === id);
    return clue && Number(getFieldValue(clue.file, "__resource__", "kind", clue.kind)) === 5 ? clue : null;
  }

  // "/"로 끊을 자리를 표시하는 글 칸. 게임에 보이는 글(prop)과 표시한 글(mark)을 따로 저장해요.
  // shake: createTextField와 같은 [흔들림·진동] 표시
  function createCutField({ file, section, prop, label, original, mark, limit = LIMITS.dialogue, shake }) {
    const textNow = () => getFieldValue(file, section, prop, original || "");
    const markNow = () => getFieldValue(mark.file, mark.section, mark.prop, mark.original);
    const shakeProp = `${prop}_shake`;
    const isDirty = () =>
      isFieldDirty(file, section, prop) || isFieldDirty(mark.file, mark.section, mark.prop) || isFieldDirty(file, section, shakeProp);
    const setShake = (on) => {
      setFieldValue(file, section, shakeProp, on, shake, "flag");
      paint();
    };
    const shakeCheck =
      shake === undefined
        ? null
        : createShakeCheck(editKey(file, section, shakeProp), getFieldValue(file, section, shakeProp, shake), setShake);
    const shown = () => TresCore.textCuts.view(textNow(), markNow());
    const counter = el("span", {});
    const revertBtn = el("button", { class: "revert-btn", text: "↺ 되돌리기", type: "button" });
    const input = el("textarea", { class: "field-textarea", rows: Math.min(6, Math.max(2, Math.ceil(shown().length / 42) + shown().split("\n").length - 1)) });
    input.value = shown();
    input.dataset.fkey = editKey(file, section, prop);
    const row = el("div", { class: "field-row" }, [
      el("div", { class: "field-label-bar" }, [fieldLabel(label), el("div", { class: "field-meta" }, [counter, revertBtn])]),
      input,
      el("div", { class: "cut-caption", text: "끊을 자리에 /를 넣어요. 게임에는 보이지 않아요. 글자 /를 쓰려면 //로 적어요. /가 없으면 문장 부호로 나뉘어요." }),
      shakeCheck,
    ]);
    const paint = () => {
      const ci = formatCounter(textNow(), limit);
      counter.className = ci.cls;
      counter.textContent = ci.text;
      row.classList.toggle("field-dirty", isDirty());
      revertBtn.style.display = isDirty() ? "" : "none";
    };
    const store = (text, marked) => {
      setFieldValue(file, section, prop, text, original || "", "string");
      setFieldValue(mark.file, mark.section, mark.prop, marked, mark.original, mark.kind, "PackedStringArray", { delete_if_empty: true });
      paint();
      refreshCutPreviews();
    };
    input.addEventListener("input", () => {
      const read = TresCore.textCuts.read(input.value);
      store(read.text, read.marked);
    });
    revertBtn.addEventListener("click", () => {
      store(original || "", mark.original);
      input.value = shown();
      if (shakeCheck) {
        shakeCheck.querySelector("input").checked = shake;
        setShake(shake);
      }
    });
    paint();
    return row;
  }

  function createArrayField({
    file,
    section,
    prop,
    label,
    original,
    arrayKind = "PackedStringArray",
    limit = LIMITS.dialogue,
    fixedLabels = null,
    allowAddRemove = true,
    onAfterChange = null,
    shake, // 저장된 표시(0부터 센 줄 번호 목록). 주면 줄마다 [흔들림·진동] 체크가 붙어요
    ids, // 저장된 대사 id 목록. 주면 줄을 더하고 지울 때 id가 줄을 따라가요
    idPrefix = "",
  }) {
    const idsProp = `${prop}_ids`;
    const idsNow = () => TresCore.lineIds.fit(getFieldValue(file, section, idsProp, ids), getFieldValue(file, section, prop, origArr).length, idPrefix);
    const setIds = (next) => setFieldValue(file, section, idsProp, next, ids, "string_array", "PackedStringArray", { delete_if_empty: true, auto: true });
    const shakeProp = `${prop}_shake`;
    const marksNow = () => getFieldValue(file, section, shakeProp, shake);
    const setMarks = (next) =>
      setFieldValue(file, section, shakeProp, [...next].sort((a, b) => a - b), shake, "int_array");
    const isDirty = () => isFieldDirty(file, section, prop) || isFieldDirty(file, section, shakeProp);
    const origArr = Array.isArray(original) ? original : [];
    const wrapper = el("div", { class: "field-row", dataset: { fkey: editKey(file, section, prop) } });

    function renderList() {
      wrapper.innerHTML = "";
      const currentArr = [...getFieldValue(file, section, prop, origArr)];
      const dirty = isDirty();
      wrapper.className = `field-row${dirty ? " field-dirty" : ""}`;

      const revertBtn = el("button", {
        class: "revert-btn",
        text: "↺ 전체 되돌리기",
        type: "button",
        style: dirty ? "" : "display:none",
        onClick: () => {
          setFieldValue(file, section, prop, [...origArr], origArr, "string_array", arrayKind);
          if (shake) setMarks(shake);
          if (ids) setIds(ids);
          if (onAfterChange) onAfterChange([...origArr]);
          renderList();
        },
      });

      const addBtn = allowAddRemove
        ? el("button", {
            class: "btn btn-ghost btn-sm",
            text: "+ 대사 추가",
            type: "button",
            onClick: () => {
              const next = [...currentArr, ""];
              const lineIdsBefore = ids ? idsNow() : null;
              setFieldValue(file, section, prop, next, origArr, "string_array", arrayKind);
              if (ids) setIds([...lineIdsBefore, TresCore.lineIds.next(idPrefix, [...lineIdsBefore, ...ids, ...usedLineIds()])]);
              if (onAfterChange) onAfterChange(next);
              renderList();
            },
          })
        : null;

      wrapper.appendChild(
        el("div", { class: "field-label-bar" }, [
          fieldLabel(label, fixedLabels ? "" : ` (${currentArr.length}줄)`),
          el("div", { class: "field-meta" }, [revertBtn, addBtn]),
        ])
      );

      const listEl = el("div", { class: "line-list" });
      const shownIds = ids ? idsNow() : [];
      currentArr.forEach((lineText, idx) => {
        const ci = formatCounter(lineText, limit);
        const counterEl = el("span", { class: ci.cls, text: ci.text });
        const ta = el("textarea", {
          class: "field-textarea",
          rows: Math.min(5, Math.max(2, Math.ceil((lineText || "").length / 44))),
        });
        ta.value = lineText || "";
        ta.dataset.fkey = `${editKey(file, section, prop)}|${idx}`;
        ta.addEventListener("input", () => {
          const next = [...getFieldValue(file, section, prop, origArr)];
          next[idx] = ta.value;
          setFieldValue(file, section, prop, next, origArr, "string_array", arrayKind);
          if (onAfterChange) onAfterChange(next);
          const nowDirty = isDirty();
          wrapper.classList.toggle("field-dirty", nowDirty);
          revertBtn.style.display = nowDirty ? "" : "none";
          const c2 = formatCounter(ta.value, limit);
          counterEl.className = c2.cls;
          counterEl.textContent = c2.text;
        });

        const idxLabel = fixedLabels && fixedLabels[idx] ? fixedLabels[idx] : `#${idx + 1}`;
        const delBtn = allowAddRemove
          ? el("button", {
              class: "line-del-btn",
              text: "×",
              type: "button",
              title: "이 줄 삭제",
              onClick: () => {
                const next = [...getFieldValue(file, section, prop, origArr)];
                const lineIdsLeft = ids ? idsNow().filter((_, i) => i !== idx) : null;
                next.splice(idx, 1);
                setFieldValue(file, section, prop, next, origArr, "string_array", arrayKind);
                if (ids) setIds(lineIdsLeft);
                // 지운 줄 뒤의 표시는 한 줄씩 당겨서 원래 줄에 붙어 있게 해요
                if (shake) setMarks(marksNow().filter((i) => i !== idx).map((i) => (i > idx ? i - 1 : i)));
                renderList();
              },
            })
          : null;

        listEl.appendChild(
          el("div", { class: "line-item" }, [
            el("span", {
              class: "line-idx",
              text: idxLabel,
              style: fixedLabels ? "min-width:86px; text-align:left;" : "",
            }),
            el("div", { class: "line-item-body" }, [
              ta,
              el("div", { class: "field-meta", style: "margin-top:3px; justify-content:flex-end;" }, [
                shownIds[idx] ? el("span", { class: "line-id", text: shownIds[idx], title: "이 대사의 id. 글을 고쳐도 바뀌지 않아요." }) : null,
                shake
                  ? createShakeCheck(`${editKey(file, section, shakeProp)}|${idx}`, marksNow().includes(idx), (on) => {
                      const others = marksNow().filter((i) => i !== idx);
                      setMarks(on ? [...others, idx] : others);
                      wrapper.classList.toggle("field-dirty", isDirty());
                      revertBtn.style.display = isDirty() ? "" : "none";
                    })
                  : null,
                counterEl,
              ]),
            ]),
            delBtn,
          ])
        );
      });

      wrapper.appendChild(listEl);
    }

    renderList();
    return wrapper;
  }

  // 노드·흐름 요약의 '형사 반응 비어 있음' 표시
  // design/quick-specs/detective-reaction-single-line-tweak-2026-12-22.md
  function isReactionEmpty(file, ch) {
    return !String(getFieldValue(file, ch.sub_id, "reaction_line", ch.reaction_line) || "").trim();
  }

  // -------------------------------------------------------------------------
  // Photo Upload Helper
  // -------------------------------------------------------------------------
  async function uploadCluePhoto(clue, fileObj) {
    if (!fileObj || !state.backend) return;
    try {
      showToast("사진을 올리는 중…", "ok");
      const json = await state.backend.uploadPhoto(clue.file, fileObj);
      clue.photo_path = json.photo_path;
      clue.photo_url = json.photo_url;
      showToast(`"${clue.display_name}" 사진이 교체됐어요.`, "ok");
      renderWorkspace();
    } catch (err) {
      showToast(err.message, "err");
    }
  }

  async function clearCluePhoto(clue) {
    if (!state.backend) return;
    if (!confirm(`"${clue.display_name}"의 올린 이미지를 해제하고 기본 도형 그림으로 되돌릴까요?`)) return;
    try {
      await state.backend.clearPhoto(clue.file);
      clue.photo_path = "";
      clue.photo_url = "";
      showToast("기본 도형 그림으로 되돌렸어요.", "ok");
      renderWorkspace();
    } catch (err) {
      showToast(err.message, "err");
    }
  }

  function createPhotoUploadBox(clue) {
    const fileInput = el("input", {
      type: "file",
      accept: "image/png,image/jpeg,image/webp",
      hidden: true,
      onChange: (e) => uploadCluePhoto(clue, e.target.files[0]),
    });

    const subjectName = state.data.meta.photo_subject_names[clue.photo_subject] || `#${clue.photo_subject}`;
    let previewContent;
    if (clue.photo_url) {
      previewContent = [el("img", { src: clue.photo_url, alt: clue.display_name })];
    } else {
      const thumbUrl = getProceduralThumbUrl(clue.photo_subject);
      previewContent = thumbUrl
        ? [el("img", { src: thumbUrl, alt: clue.display_name })]
        : [el("span", { text: `기본 도형 그림\n${subjectName}` })];
    }
    const preview = el("div", { class: "photo-preview-frame" }, previewContent);

    const box = el("div", { class: "photo-upload-box" }, [
      preview,
      el("div", { class: "photo-upload-actions" }, [
        el("button", {
          class: "btn btn-ghost btn-sm",
          type: "button",
          text: clue.photo_url ? "이미지 교체" : "이미지 올리기",
          onClick: () => fileInput.click(),
        }),
        clue.photo_url
          ? el("button", {
              class: "btn btn-danger-ghost btn-sm",
              type: "button",
              text: "기본 도형으로",
              onClick: () => clearCluePhoto(clue),
            })
          : null,
        el("button", {
          class: "btn btn-ghost btn-sm",
          type: "button",
          text: "🔍 핵심 부분",
          onClick: () => {
            state.selectedPhotoClueId = clue.id;
            state.selectedRegionIdx = 0;
            switchTab("photo_regions");
          },
        }),
      ]),
      el("div", { style: "font-size:11px; color:var(--ink-muted);", text: "PNG/JPG/WEBP 드래그 앤 드롭" }),
      fileInput,
    ]);

    box.addEventListener("dragover", (e) => {
      e.preventDefault();
      box.classList.add("dragover");
    });
    box.addEventListener("dragleave", () => box.classList.remove("dragover"));
    box.addEventListener("drop", (e) => {
      e.preventDefault();
      box.classList.remove("dragover");
      if (e.dataTransfer.files && e.dataTransfer.files[0]) {
        uploadCluePhoto(clue, e.dataTransfer.files[0]);
      }
    });

    return box;
  }

  // -------------------------------------------------------------------------
  // Tab Renderers
  // -------------------------------------------------------------------------
  // -------------------------------------------------------------------------
  // Story 257: 필수 증거 (시간대 데이터의 required_clues) 와 증거의 쓰임
  // -------------------------------------------------------------------------
  function requiredList(ph) {
    return getFieldValue(state.data.field.timeline.file, ph.sub_id, "required_clues", ph.required_clues) || [];
  }

  // entries(한 증거를 적을 수 있는 이름들) 중 하나가 들어 있는 첫 시간대. 1부터, 없으면 0.
  function requiredPhaseOf(entries) {
    return state.data.field.timeline.phases.findIndex((ph) => requiredList(ph).some((e) => entries.includes(e))) + 1;
  }

  // number 시간대의 필수로 적어요. 0이면 필수에서 빼요. 원래 있던 순서는 그대로 둬요.
  function setRequiredPhase(entries, number) {
    const tl = state.data.field.timeline;
    const entry = entries.find((e) => tl.phases.some((ph) => ph.required_clues.includes(e))) || entries[0];
    tl.phases.forEach((ph, i) => {
      const next = requiredList(ph).filter((e) => !entries.includes(e));
      if (i + 1 === number) next.push(entry);
      const orig = ph.required_clues;
      const ordered = orig.filter((e) => next.includes(e)).concat(next.filter((e) => !orig.includes(e)));
      setFieldValue(tl.file, ph.sub_id, "required_clues", ordered, orig, "string_name_array");
    });
  }

  // 증거 id → {phase: 가장 빠른 시간대, phases: 얻을 수 있는 시간대들, where, needs}. 없으면 얻을 수 없어요.
  // 게임 규칙(field_progress.gd, field_scene.gd의 get_photo_shot_id)을 따라 계산해요.
  function getEvidenceAvailability() {
    const { floors, timeline } = state.data.field;
    const clueIdOf = clueIdsByPath();
    const shotClue = shotClueIds();
    const found = new Map();
    let changed = true;
    let phase = 1;
    const has = (id) => !id || found.has(id);
    const give = (id, where, needs = []) => {
      if (!id) return;
      if (!found.has(id)) {
        found.set(id, { phase, phases: new Set(), where, needs: needs.filter(Boolean) });
        changed = true;
      }
      found.get(id).phases.add(phase);
    };
    const covers = (s) => phase >= s.first_phase && (!s.last_phase || phase <= s.last_phase);

    const visitObject = (fl, o) => {
      const where = `${getFieldValue(fl.file, o.sub_id, "display_name", o.display_name) || o.id} 조사`;
      const ownClue = clueIdOf.get(getFieldValue(fl.file, o.sub_id, "clue", o.clue_path));
      const investigate = (shotId, givesEvidence, needs) => {
        if (givesEvidence) give(ownClue, where, needs);
        if (o.needs_photo && shotId) give(shotClue.get(shotId), where, needs);
      };
      const states = effectiveStates(fl, o);
      const hasEvidenceState = states.some((s) => s.gives_evidence);
      for (const s of states.filter(covers)) {
        if (has(s.required_clue)) {
          const shotId = s.gives_evidence || s.photo_shot_id || !hasEvidenceState ? s.photo_shot_id || o.id : "";
          investigate(shotId, s.gives_evidence, [s.required_clue]);
        }
        // 조건 없는 상태가 있으면 뒤의 상태는 쓰이지 않아요
        if (!s.required_clue) return;
      }
      investigate(o.id, true, []);
    };

    const visitPerson = (fl, p) => {
      if (phase < p.first_phase || !has(p.appear_clue)) return;
      const needs = [p.appear_clue];
      if (p.last_phase && phase > p.last_phase) {
        if (!p.return_clue || !found.has(p.return_clue)) return;
        needs.push(p.return_clue);
      }
      const name = getFieldValue(fl.file, p.sub_id, "display_name", p.display_name) || p.id;
      give(clueIdOf.get(p.intro_clue_path), `${name}와 대화`, needs);
      for (const q of p.questions) {
        const first = getFieldValue(fl.file, q.sub_id, "first_phase", q.first_phase);
        const last = getFieldValue(fl.file, q.sub_id, "last_phase", q.last_phase);
        const open = (!first || phase >= first) && (!last || phase <= last);
        if (!open || !has(q.required_clue)) continue;
        const qNeeds = needs.concat(q.required_clue);
        const where = `${name}에게 질문`;
        give(getFieldValue(fl.file, q.sub_id, "evidence_id", q.evidence_id || ""), where, qNeeds);
        give(`${p.id}/${q.id}`, where, qNeeds);
        give(clueIdOf.get(getFieldValue(fl.file, q.sub_id, "clue", q.clue_path)), where, qNeeds);
      }
    };

    for (; phase <= timeline.phases.length; phase++) {
      changed = true;
      while (changed) {
        changed = false;
        for (const fl of floors) {
          fl.objects.forEach((o) => visitObject(fl, o));
          fl.people.forEach((p) => visitPerson(fl, p));
        }
        for (const cs of timeline.cutscenes) {
          if (getFieldValue(timeline.file, cs.sub_id, "phase", cs.phase) === phase) give(clueIdOf.get(cs.clue_path), `${cs.speaker} 장면`);
        }
      }
    }
    return found;
  }

  // 면담·법정의 정답 증거 → 증거 id별 쓰임. 잘라낸 증거(crop_)는 원본 사진에도 더해요.
  function getEvidenceUsage() {
    const used = new Map();
    const add = (id, where) => {
      if (!id) return;
      if (!used.has(id)) used.set(id, new Set());
      used.get(id).add(where);
    };
    for (const sess of state.data.interviews.sessions) {
      for (const st of sess.statements) {
        for (const ch of st.challenges) {
          // 객관식 반박은 증거를 내지 않아요
          if (!(ch.quiz_options || []).length) add(getFieldValue(sess.file, ch.sub_id, "clue_id", ch.clue_id), "면담");
          const fu = ch.follow_up;
          if (fu) add(getFieldValue(sess.file, fu.sub_id, "present_clue_id", fu.present_clue_id), "면담");
        }
      }
    }
    const court = state.data.court;
    for (const st of court.stages) {
      for (const id of getFieldValue(court.file, st.sub_id, "correct_clue_ids", st.correct_clue_ids) || []) add(id, "법정");
      for (const id of getFieldValue(court.file, st.sub_id, "optional_clue_ids", st.optional_clue_ids || []) || []) add(id, "법정");
      for (const ev of st.evolutions || []) {
        for (const id of getFieldValue(court.file, ev.sub_id, "required_clue_ids", ev.required_clue_ids) || []) add(id, "법정");
      }
    }
    for (const [photoId, crops] of getCropEvidenceByPhoto()) {
      for (const crop of crops) for (const where of used.get(crop.id) || []) add(photoId, where);
    }
    return used;
  }

  function usageTags(used, id) {
    const where = used.get(id);
    if (!where) return [el("span", { class: "tag", text: "안 쓰임" })];
    return [
      where.has("면담") ? el("span", { class: "tag tag-ev", text: "면담" }) : null,
      where.has("법정") ? el("span", { class: "tag tag-photo", text: "법정" }) : null,
    ];
  }

  // 필수인데 고른 시간대까지 얻을 수 없으면 이유를 돌려줘요. 괜찮으면 "".
  function requiredProblem(entries, number, available) {
    if (!number) return "";
    const got = entries.map((e) => available.get(e)).filter(Boolean).sort((a, b) => a.phase - b.phase)[0];
    if (got && got.phase <= number) {
      // 필수 시간대에는 얻을 수 없고 앞에서만 얻으면, 그때 놓친 사람은 다시 얻을 수 없어요
      const phases = new Set(entries.flatMap((e) => [...((available.get(e) || {}).phases || [])]));
      if (phases.has(number)) return "";
      return `⚠ 놓칠 수 있는 증거예요. ${phaseList([...phases])}에만 얻을 수 있는데 필수는 ${phaseLabel(number)}까지예요. 그때 놓치면 게임이 막혀요.`;
    }
    const stuck = "이대로 저장하면 게임이 다음으로 넘어가지 않고 막혀요.";
    if (!got) return `⚠ 어느 시간대에도 얻을 수 없어요. 얻는 곳이 없거나, 먼저 필요한 증거를 얻을 수 없어요. ${stuck}`;
    const needs = got.needs.length ? ` 먼저 ${got.needs.map((id) => `“${evidenceNames([id])}”`).join(", ")} 증거가 있어야 해요.` : "";
    return `⚠ ${phaseLabel(number)}까지는 얻을 수 없어요. 가장 빨라도 ${phaseLabel(got.phase)}부터예요 (${got.where}).${needs} ${stuck}`;
  }

  // 필수 증거 표시(제목 옆)와 체크 칸
  function requiredControls(entries, available, fkey) {
    const number = requiredPhaseOf(entries);
    const problem = requiredProblem(entries, number, available);
    const tag = number ? el("span", { class: "tag tag-warn", text: `${problem ? "⚠ " : ""}필수 · ${phaseLabel(number)}` }) : null;
    const apply = (next) => {
      setRequiredPhase(entries, next);
      renderWorkspace();
    };
    const box = el("input", { type: "checkbox", checked: number > 0 });
    box.dataset.fkey = fkey;
    box.addEventListener("change", () => {
      const got = entries.map((e) => available.get(e)).filter(Boolean).sort((a, b) => a.phase - b.phase)[0];
      apply(box.checked ? (got ? got.phase : state.data.field.timeline.phases.length) : 0);
    });
    const select = number
      ? el(
          "select",
          { class: "field-input required-phase", "aria-label": "어느 시간대까지 필요한지" },
          state.data.field.timeline.phases.map((_, i) => el("option", { value: String(i + 1), text: `${phaseLabel(i + 1)}까지`, selected: i + 1 === number }))
        )
      : null;
    if (select) select.addEventListener("change", () => apply(Number(select.value)));
    const row = el("div", { class: "required-row" }, [
      el("label", { class: "checkbox-row" }, [box, fieldLabel("필수 증거 (required_clues)")]),
      select,
      problem ? el("div", { class: "required-problem", role: "alert", text: problem }) : null,
    ]);
    return { tag, row };
  }

  // -------------------------------------------------------------------------
  // Story 258: 증거를 얻는 때. 게임은 사물의 상태(phase_states)를 앞에서부터 골라 써요
  // (field_progress.gd get_object_state). 상태의 순서를 지켜요.
  // -------------------------------------------------------------------------
  const NO_EVIDENCE_LINE = "이때 조사하면 나오는 대사";

  function clueIdsByPath() {
    return new Map(state.data.clues.map((c) => [`res://${c.file}`, c.id]));
  }

  // 찍는 곳 id → 그 사진의 증거 id
  function shotClueIds() {
    const byPath = clueIdsByPath();
    return new Map(state.data.photo_shots.shots.map((s) => [s.object_id, byPath.get(s.clue_path)]));
  }

  function phaseNumbers(first = 1, last = 0) {
    const count = state.data.field.timeline.phases.length;
    const out = [];
    for (let p = first || 1; p <= (last || count); p++) out.push(p);
    return out;
  }

  function phaseList(numbers) {
    const sorted = [...numbers].sort((a, b) => a - b);
    if (sorted.length > 1 && sorted[sorted.length - 1] - sorted[0] === sorted.length - 1) {
      return `${phaseLabel(sorted[0])}~${phaseLabel(sorted[sorted.length - 1])}`;
    }
    return sorted.map(phaseLabel).join("·");
  }

  const coversPhase = (s, p) => p >= s.first_phase && (!s.last_phase || p <= s.last_phase);

  function timingOp(fl, o) {
    return state.structuralOps.find((op) => op.op === "set_object_states" && op.file === fl.file && op.sub_id === o.sub_id);
  }

  // 저장 전에 바꾼 것까지 반영한 상태 목록
  function effectiveStates(fl, o) {
    const op = timingOp(fl, o);
    return op ? op.states : o.phase_states;
  }

  function ownClueOf(fl, o) {
    return clueIdsByPath().get(getFieldValue(fl.file, o.sub_id, "clue", o.clue_path)) || "";
  }

  // 이 사물에서 찍는 사진들: [{shot, clue}]
  function objectShots(o) {
    const shotClue = shotClueIds();
    const ids = new Set([o.id, ...o.phase_states.map((s) => s.photo_shot_id).filter(Boolean)]);
    return o.needs_photo ? [...ids].filter((id) => shotClue.get(id)).map((id) => ({ shot: id, clue: shotClue.get(id) })) : [];
  }

  // 상태 값(gives, shotId)이 주는 증거 id들 (field_progress.gd investigate_object)
  function cluesGiven(fl, o, gives, shotId, hasEvidenceState) {
    const out = new Set();
    const own = ownClueOf(fl, o);
    if (gives && own) out.add(own);
    if (o.needs_photo && (gives || shotId || !hasEvidenceState)) {
      const clue = shotClueIds().get(shotId || o.id);
      if (clue) out.add(clue);
    }
    return out;
  }

  // 데이터에서 증거 id → 얻는 시간대들. 먼저 있어야 하는 증거는 있다고 쳐요.
  function originalClueTimes(fl, o) {
    const hasEvidenceState = o.phase_states.some((s) => s.gives_evidence);
    const times = new Map();
    for (const p of phaseNumbers()) {
      const s = o.phase_states.find((st) => coversPhase(st, p));
      for (const id of cluesGiven(fl, o, s ? s.gives_evidence : true, s ? s.photo_shot_id : "", hasEvidenceState)) {
        if (!times.has(id)) times.set(id, []);
        times.get(id).push(p);
      }
    }
    return times;
  }

  // 먼저 있어야 하는 증거가 있는 사물은 증거 주는 상태를 통째로 옮겨서, 모든 증거가 같이 움직여요
  function gatedStates(o) {
    return o.phase_states.filter((s) => s.required_clue && s.gives_evidence);
  }

  // 원래 상태 s가 p 시간대에 보여 주는 대사. 저장 전에 적은 글(나뉜 상태에 적은 것도)까지 봐요.
  function writtenLineAt(fl, o, s, p) {
    const now = effectiveStates(fl, o).find((st) => (st.from || st.sub_id) === s.sub_id && coversPhase(st, p)) || s;
    return String(getFieldValue(fl.file, now.sub_id, "line", now.line) || "").trim();
  }

  // want: {증거 id 또는 "*": [처음, 끝]} → 고른 시간대와 새 상태 목록. 달라지는 것이 없으면 states는 null.
  function planObjectStates(fl, o, want) {
    const count = state.data.field.timeline.phases.length;
    const orig = originalClueTimes(fl, o);
    const times = new Map(orig);
    const gated = gatedStates(o);
    for (const id of orig.keys()) {
      const range = want[gated.length ? "*" : id];
      if (range) times.set(id, phaseNumbers(...range));
    }
    const own = ownClueOf(fl, o);
    const shots = objectShots(o);
    const photos = shots.filter((s) => s.clue !== own);
    // 사물 자체의 사진은 증거를 주는 상태에서 늘 함께 찍혀요
    const mainPhoto = photos.find((s) => s.shot === o.id);
    if (!gated.length && mainPhoto && times.has(own)) {
      times.set(mainPhoto.clue, phaseNumbers().filter((p) => times.get(own).includes(p) || (times.get(mainPhoto.clue) || []).includes(p)));
    }
    const has = (id, p) => (times.get(id) || []).includes(p);
    const overlaps = [];
    photos.forEach((a, i) => {
      for (const b of photos.slice(i + 1)) {
        const phases = phaseNumbers().filter((p) => has(a.clue, p) && has(b.clue, p));
        if (phases.length) overlaps.push({ clues: [a.clue, b.clue], phases });
      }
    });
    const changed = [...orig.keys()].some((id) => (times.get(id) || []).join() !== orig.get(id).join());
    if (!changed) return { times, overlaps, states: null };

    const plain = o.phase_states.filter((s) => !s.required_clue);
    const baseAt = (p) => plain.find((s) => coversPhase(s, p));
    // 사물 사진을 찍는 때 중 적어도 한 상태는 증거를 줘야 해요. 없으면 게임이 모든 때에 사진을 찍게 해요
    // (investigate_object의 has_evidence_state). 고르는 순서: 이미 주는 상태, 대사가 없는 상태, 첫 시간대의 상태.
    const mainTimes = mainPhoto ? times.get(mainPhoto.clue) || [] : [];
    const anchorPhase =
      mainTimes.find((p) => !baseAt(p) || baseAt(p).gives_evidence) || mainTimes.find((p) => !writtenLineAt(fl, o, baseAt(p), p)) || mainTimes[0];
    const anchor = baseAt(anchorPhase);

    // 이 시간대에 이 상태가 가져야 할 값
    const valuesAt = (s, p, lineOnly) => {
      if (gated.length) {
        const range = phaseNumbers(...want["*"]);
        return { gives: range.includes(p) && s.gives_evidence, shot: s.photo_shot_id };
      }
      const wanted = [...times.keys()].filter((id) => has(id, p));
      // 대사가 적힌 상태는 대사를 그대로 두고 사진만 찍게 해요 (안내판의 낮처럼)
      if (!lineOnly && !own && has((mainPhoto || {}).clue, p) && !s.gives_evidence) {
        return s !== anchor && writtenLineAt(fl, o, s, p) ? { gives: false, shot: o.id } : { gives: true, shot: "" };
      }
      const now = cluesGiven(fl, o, s.gives_evidence, s.photo_shot_id, true);
      if (now.size === wanted.length && wanted.every((id) => now.has(id))) return { gives: s.gives_evidence, shot: s.photo_shot_id };
      const photo = photos.find((ph) => has(ph.clue, p));
      const shot = photo ? photo.shot : "";
      if (!lineOnly && (has(own, p) || (shot === o.id && !own))) return { gives: true, shot: shot === o.id ? "" : shot };
      return { gives: false, shot };
    };

    const used = new Set(o.phase_states.map((s) => s.sub_id));
    const newId = (base, first) => {
      let id = `${base}_p${first}`;
      while (used.has(id)) id += "_";
      used.add(id);
      return id;
    };
    // 상태 하나를, 값이 같은 시간대끼리 나눠요. 첫 조각은 원래 상태를 그대로 써요.
    const split = (s, phases, lineOnly) => {
      const runs = [];
      for (const p of phases) {
        const value = valuesAt(s, p, lineOnly);
        const run = runs[runs.length - 1];
        if (run && run.gives === value.gives && run.shot === value.shot) run.end = p;
        else runs.push({ ...value, end: p });
      }
      // 어느 시간대에도 쓰이지 않는 상태는 그대로 둬요
      if (!runs.length) return [s];
      // 상태가 없던 시간대는 원래 증거를 줘요. 그대로면 상태를 만들지 않아요.
      if (s.virtual && runs.every((r) => r.gives && !r.shot)) return [];
      return runs.map((run, i) => {
        const first = i === 0 ? s.first_phase : runs[i - 1].end + 1;
        const keep = i === 0 && !s.virtual;
        return {
          ...s,
          virtual: false,
          sub_id: keep ? s.sub_id : newId(s.virtual ? `st_${o.sub_id}` : s.sub_id, first),
          from: keep || s.virtual ? s.from || "" : s.sub_id,
          first_phase: first,
          last_phase: i === runs.length - 1 ? s.last_phase : run.end,
          gives_evidence: run.gives,
          photo_shot_id: run.shot,
        };
      });
    };

    let states = o.phase_states
      .filter((s) => !gated.includes(s))
      .flatMap((s) => split(s, phaseNumbers().filter((p) => (s.required_clue ? coversPhase(s, p) : baseAt(p) === s)), Boolean(s.required_clue)));
    const uncovered = phaseNumbers().filter((p) => !baseAt(p));
    if (uncovered.length) {
      const blank = { virtual: true, sub_id: "", first_phase: 1, last_phase: 0, required_clue: "", gives_evidence: true, photo_shot_id: "", line: "", line_shake: false, result_lines: [], result_lines_shake: [], has_result_lines: false };
      states = states.concat(split(blank, uncovered, false));
    }
    if (gated.length) {
      const [first, last] = want["*"];
      for (const s of gated) {
        const moved = { ...s, first_phase: first, last_phase: last === count && s.last_phase !== count ? 0 : last };
        // 겹치는 조건 없는 상태보다 앞에 있어야 먼저 쓰여요
        const at = states.findIndex((st) => !st.required_clue && phaseNumbers(first, last).some((p) => coversPhase(st, p)));
        states.splice(at < 0 ? states.length : at, 0, moved);
      }
    }
    return { times, overlaps, states };
  }

  function setObjectTiming(fl, o, clueId, first, last, navCat) {
    const previous = timingOp(fl, o);
    const want = { ...(previous ? previous.want : {}) };
    const orig = originalClueTimes(fl, o);
    const gated = gatedStates(o).length > 0;
    const put = (key, id, range) => {
      if (phaseNumbers(...range).join() === (orig.get(id) || []).join()) delete want[key];
      else want[key] = range;
    };
    put(gated ? "*" : clueId, clueId, [first, last]);
    // 사물 자체의 사진을 옮겨 증거 주는 때를 벗어나면, 같이 주는 증거도 같은 때로 옮겨요
    const own = ownClueOf(fl, o);
    if (!gated && own && clueId !== own && shotClueIds().get(o.id) === clueId) {
      const range = phaseNumbers(first, last);
      const ownTimes = want[own] ? phaseNumbers(...want[own]) : orig.get(own) || [];
      if (!ownTimes.every((p) => range.includes(p))) put(own, own, [first, last]);
    }
    const plan = planObjectStates(fl, o, want);
    // 저장 전에 적은 글은, 상태가 다시 나뉘어도 그 시간대를 맡은 상태로 옮겨요
    const isOriginal = (st) => o.phase_states.some((x) => x.sub_id === st.sub_id);
    const originOf = (st) => st.from || (isOriginal(st) ? st.sub_id : "");
    const liveLine = (st) => getFieldValue(fl.file, st.sub_id, "line", st.line) || "";
    const carried = [];
    for (const s of (plan.states || []).filter((st) => !st.gives_evidence && !(isOriginal(st) && liveLine(st).trim()))) {
      const from = phaseNumbers(s.first_phase, s.last_phase)
        .map((p) => effectiveStates(fl, o).find((st) => originOf(st) === originOf(s) && coversPhase(st, p)))
        .find((st) => st && liveLine(st).trim());
      if (from) for (const prop of ["line", "line_shake"]) carried.push([s, prop, getFieldValue(fl.file, from.sub_id, prop, from[prop])]);
    }
    const index = previous ? state.structuralOps.indexOf(previous) : state.structuralOps.length;
    state.structuralOps.splice(index, previous ? 1 : 0);
    if (plan.states) state.structuralOps.splice(index, 0, { op: "set_object_states", file: fl.file, sub_id: o.sub_id, want, states: plan.states, navCat });
    // 없어진 새 상태에 적던 글은 함께 버려요
    const kept = new Set([...(plan.states || []), ...o.phase_states].map((s) => s.sub_id));
    for (const s of previous ? previous.states : []) {
      if (kept.has(s.sub_id)) continue;
      for (const [key, edit] of state.pendingEdits) if (edit.file === fl.file && edit.section === s.sub_id) state.pendingEdits.delete(key);
    }
    for (const [s, prop, value] of carried) setFieldValue(fl.file, s.sub_id, prop, value, s[prop], prop === "line" ? "string" : "flag");
    updateDirtyUI();
    renderWorkspace();
  }

  // 저장을 막는 것: 한 사물에서 같은 때에 두 사진
  function findTimingProblems() {
    const out = [];
    for (const fl of state.data.field.floors) {
      for (const o of fl.objects) {
        const op = timingOp(fl, o);
        if (!op || op.manual) continue;
        for (const ov of planObjectStates(fl, o, op.want).overlaps) {
          out.push({ timing: true, session: `증거 · 인물 · ${o.display_name || o.id}`, text: overlapText(ov.clues, ov.phases) });
        }
      }
    }
    return out;
  }

  function overlapText(clues, phases) {
    return `${clues.map((id) => `“${evidenceNames([id])}”`).join(", ")} 사진의 시간대가 ${phaseList(phases)}에 겹쳐요. 한 때에는 한 장만 찍혀요.`;
  }

  // "[아침]부터 [저녁]까지"
  function rangeSelects(first, last, fkey, onChange) {
    const select = (value, suffix, label, apply) => {
      const node = el(
        "select",
        { class: "field-input required-phase", "aria-label": label },
        phaseNumbers().map((n) => el("option", { value: String(n), text: `${phaseLabel(n)}${suffix}`, selected: n === value }))
      );
      node.dataset.fkey = `${fkey}:${label}`;
      node.addEventListener("change", () => apply(Number(node.value)));
      return node;
    };
    return [
      select(first, "부터", "얻기 시작하는 때", (n) => onChange(n, Math.max(n, last))),
      select(last, "까지", "마지막으로 얻는 때", (n) => onChange(Math.min(first, n), n)),
    ];
  }

  function needsNote(ids) {
    const list = [...new Set(ids.filter(Boolean))];
    if (!list.length) return null;
    return el("div", { class: "timing-note", text: `먼저 있어야 하는 증거: ${list.map((id) => `“${evidenceNames([id])}”`).join(", ")} (여기서는 바꿀 수 없어요)` });
  }

  const timingNote = (text) => el("div", { class: "timing-note", text });
  const timingWarning = (text) => el("div", { class: "required-problem", role: "alert", text });

  function objectTiming(fl, o, clueId, navCat) {
    const op = timingOp(fl, o);
    if (op && op.manual) {
      const now = getEvidenceAvailability().get(clueId);
      return el("div", { class: "timing-block" }, [
        el("div", { class: "required-row" }, [el("span", { class: "field-label", text: "얻는 때" }), el("span", { text: now ? phaseList([...now.phases]) : "얻을 수 없어요" })]),
        timingNote(`${getFieldValue(fl.file, o.sub_id, "display_name", o.display_name) || o.id} 카드에서 상황을 고치는 중이에요. 저장하기 전에는 그 카드에서 때를 바꿔 주세요.`),
      ]);
    }
    const plan = planObjectStates(fl, o, op ? op.want : {});
    const times = plan.times.get(clueId) || [];
    const first = Math.min(...times);
    const last = Math.max(...times);
    const name = getFieldValue(fl.file, o.sub_id, "display_name", o.display_name) || o.id;
    const gated = gatedStates(o);
    const others = [...plan.times.keys()].filter((id) => id !== clueId);
    const states = effectiveStates(fl, o);
    // 빈칸: 증거를 주지 않게 된 시간대에 쓰이는 상태, 그리고 아직 글이 없는 상태
    const lost = (originalClueTimes(fl, o).get(clueId) || []).filter((p) => !times.includes(p));
    const lineOf = (s) => String(getFieldValue(fl.file, s.sub_id, "line", s.line) || "").trim();
    const baseAt = (p) => states.find((s) => !s.required_clue && coversPhase(s, p));
    const boxes = states.filter((s) => !s.gives_evidence && ((!s.required_clue && lost.some((p) => baseAt(p) === s)) || (op && !lineOf(s))));
    // 증거를 주게 된 상태의 원래 대사는 게임에 나오지 않게 돼요
    const silenced = op
      ? phaseNumbers().filter((p) => {
          const now = baseAt(p);
          const was = o.phase_states.find((s) => !s.required_clue && coversPhase(s, p));
          return now && now.gives_evidence && was && !was.gives_evidence && lineOf(was);
        })
      : [];
    return el("div", { class: "timing-block" }, [
      el("div", { class: "required-row" }, [
        el("span", { class: "field-label", text: "얻는 때" }),
        ...rangeSelects(first, last, `timing:${o.sub_id}:${clueId}`, (a, b) => setObjectTiming(fl, o, clueId, a, b, navCat)),
        el("span", { class: "timing-note", text: `${name} 조사` }),
      ]),
      last - first + 1 !== times.length ? timingNote(`지금은 ${phaseList(times)}에만 얻어요.`) : null,
      needsNote(gated.map((s) => s.required_clue)),
      others.length
        ? timingNote(
            gated.length
              ? `${others.map((id) => `“${evidenceNames([id])}”`).join(", ")}도 같은 때로 함께 옮겨져요.`
              : `${others.map((id) => `“${evidenceNames([id])}”`).join(", ")}도 이 사물에서 얻어요. ${ownClueOf(fl, o) ? "증거를 주는 때에는 사물 사진도 함께 찍을 수 있어요." : "한 때에는 사진이 한 장만 찍혀요."}`
          )
        : null,
      silenced.length ? timingNote(`${phaseList(silenced)}에는 이제 “조사했을 때” 대사가 나와요. 그때 나오던 대사는 지우지 않고 파일에 남겨요.`) : null,
      ...plan.overlaps
        .filter((ov) => ov.clues.includes(clueId))
        .map((ov) => timingWarning(`⚠ ${overlapText(ov.clues, ov.phases)} 겹치지 않게 고르기 전에는 저장할 수 없어요.`)),
      ...boxes.map((s) => {
        const phases = phaseNumbers().filter((p) => (s.required_clue ? coversPhase(s, p) : baseAt(p) === s));
        return createTextField({
          file: fl.file,
          section: s.sub_id,
          prop: "line",
          label: `${NO_EVIDENCE_LINE} · ${phaseList(phases)} (line)`,
          original: s.line,
          multiline: true,
          shake: s.line_shake,
        });
      }),
    ]);
  }

  function questionTiming(fl, p, q) {
    const count = state.data.field.timeline.phases.length;
    const get = (prop) => getFieldValue(fl.file, q.sub_id, prop, q[prop]);
    // 인물이 있는 시간대. 돌아오게 하는 증거(return_clue)가 있으면 끝까지로 쳐요.
    const personFirst = p.first_phase || 1;
    const personLast = p.last_phase && !p.return_clue ? p.last_phase : count;
    const clip = (first, last) => {
      const range = [Math.max(first || 1, personFirst), Math.min(last || count, personLast)];
      return range[0] <= range[1] ? range : [first || 1, last || count];
    };
    const original = clip(q.first_phase, q.last_phase);
    const [first, last] = clip(get("first_phase"), get("last_phase"));
    const set = (a, b) => {
      const same = a === original[0] && b === original[1];
      // 처음부터, 끝까지는 속성을 남기지 않아요 (게임의 기본값)
      const values = {
        // 원래 속성이 없었으면, 인물이 있는 때의 끝까지 고른 것은 그대로 속성 없이 둬요
        first_phase: same ? q.first_phase : a === 1 || (!q.first_phase && a === personFirst) ? 0 : a,
        last_phase: same ? q.last_phase : q.last_phase !== count && (b === count || (!q.last_phase && b === personLast)) ? 0 : b,
      };
      for (const [prop, value] of Object.entries(values)) setFieldValue(fl.file, q.sub_id, prop, value, q[prop], value ? "int" : "delete_key");
      renderWorkspace();
    };
    const name = getFieldValue(fl.file, p.sub_id, "display_name", p.display_name) || p.id;
    return el("div", { class: "timing-block" }, [
      el("div", { class: "required-row" }, [
        el("span", { class: "field-label", text: "얻는 때" }),
        ...rangeSelects(first, last, `timing:${q.sub_id}`, set),
        el("span", { class: "timing-note", text: `${name}에게 질문` }),
      ]),
      personFirst > 1 || personLast < count ? timingNote(`${name}: ${phaseList(phaseNumbers(personFirst, personLast))}에만 만날 수 있어요.`) : null,
      needsNote([p.appear_clue, q.required_clue]),
    ]);
  }

  function cutsceneTiming(cs) {
    const tl = state.data.field.timeline;
    const current = getFieldValue(tl.file, cs.sub_id, "phase", cs.phase);
    const select = el(
      "select",
      { class: "field-input required-phase", "aria-label": "장면이 나오는 때" },
      phaseNumbers().map((n) => el("option", { value: String(n), text: phaseLabel(n), selected: n === current }))
    );
    select.dataset.fkey = `timing:${cs.sub_id}`;
    select.addEventListener("change", () => {
      setFieldValue(tl.file, cs.sub_id, "phase", Number(select.value), cs.phase, "int");
      renderWorkspace();
    });
    return el("div", { class: "timing-block" }, [
      el("div", { class: "required-row" }, [el("span", { class: "field-label", text: "얻는 때" }), select, el("span", { class: "timing-note", text: `${cs.speaker} 장면 (한 시간대만)` })]),
    ]);
  }

  // -------------------------------------------------------------------------
  // 사물의 상황: 언제, 어떤 증거가 있을 때 누르면 무엇이 나오나 (phase_states).
  // 게임은 위에서부터 보고 처음 맞는 상황 하나만 써요 (field_progress.gd get_object_state).
  // -------------------------------------------------------------------------
  const SCENE_KEYS = ["sub_id", "first_phase", "last_phase", "required_clue", "gives_evidence", "photo_shot_id"];
  const sceneShape = (states) => JSON.stringify(states.map((s) => SCENE_KEYS.map((k) => s[k])));

  function dropSectionEdits(file, section) {
    for (const [key, edit] of state.pendingEdits) if (edit.file === file && edit.section === section) state.pendingEdits.delete(key);
  }

  // 고친 상황 목록을 저장할 변경으로 적어요. 원래와 같아지면 변경을 없애요.
  function setObjectScenes(fl, o, next) {
    const previous = effectiveStates(fl, o);
    const hasPhoto = o.needs_photo && shotClueIds().get(o.id);
    // 자세히 조사하는 상황이 하나도 없으면 게임은 늘 사진을 찍게 해요. 하나라도 생기면 다른 상황의 사진은 따로 적어야 남아요.
    // 원래부터 하나도 없던 사물만요. 고치다가 잠깐 없어진 사물은 저장된 값을 그대로 써요.
    if (hasPhoto && ![...o.phase_states, ...previous].some((s) => s.gives_evidence) && next.some((s) => s.gives_evidence)) {
      const before = new Set(previous.map((s) => s.sub_id));
      next = next.map((s) => (before.has(s.sub_id) && !s.gives_evidence && !s.photo_shot_id ? { ...s, photo_shot_id: o.id } : s));
    }
    const op = timingOp(fl, o);
    if (op) state.structuralOps.splice(state.structuralOps.indexOf(op), 1);
    const kept = new Set(next.map((s) => s.sub_id));
    if (sceneShape(next) !== sceneShape(o.phase_states)) {
      const removed = o.phase_states.map((s) => s.sub_id).filter((id) => !kept.has(id));
      state.structuralOps.push({ op: "set_object_states", manual: true, file: fl.file, sub_id: o.sub_id, want: {}, states: next, removed });
    }
    for (const s of [...previous, ...o.phase_states]) if (!kept.has(s.sub_id)) dropSectionEdits(fl.file, s.sub_id);
    updateDirtyUI();
    renderWorkspace();
  }

  // 이 사물에서 고를 수 있는 사진: 이 사물의 사진과, 어느 사물에도 이어지지 않은 사진
  function sceneShots(fl, o) {
    if (!o.needs_photo) return [];
    const mine = new Set([o.id, ...o.phase_states, ...effectiveStates(fl, o)].map((s) => (s.sub_id ? s.photo_shot_id : s)).filter(Boolean));
    const taken = new Set();
    for (const f of state.data.field.floors) {
      for (const x of f.objects) if (x !== o) [x.id, ...effectiveStates(f, x).map((s) => s.photo_shot_id)].forEach((id) => taken.add(id));
    }
    return [...shotClueIds()].filter(([id, clue]) => clue && (mine.has(id) || !taken.has(id))).map(([shot, clue]) => ({ shot, clue }));
  }

  // 상황마다, 게임에서 실제로 나오는 시간대. 앞의 상황에 늘 가려지는 시간대는 빼요.
  function sceneLivePhases(states, i) {
    const s = states[i];
    return phaseNumbers().filter(
      (p) => coversPhase(s, p) && !states.slice(0, i).some((b) => coversPhase(b, p) && (!b.required_clue || b.required_clue === s.required_clue))
    );
  }

  function sceneWhen(s) {
    return `${phaseList(phaseNumbers(s.first_phase, s.last_phase))}${s.required_clue ? ` · “${evidenceNames([s.required_clue])}” 있을 때` : ""}`;
  }

  // 이 사물의 상황을 바꿔서 필수 증거를 얻을 수 없게 된 것
  function sceneRequiredProblems(available) {
    return state.data.field.timeline.phases.flatMap((ph, i) =>
      requiredList(ph).map((id) => {
        const crop = getClueOfCrop(id);
        const text = requiredProblem(crop ? [id, crop] : [id], i + 1, available);
        return text ? `“${evidenceNames([id])}” ${text}` : "";
      })
    ).filter(Boolean);
  }

  function getClueOfCrop(id) {
    const base = basePhotoOf(id);
    return base && base !== id ? base : "";
  }

  function renderObjectScenes(fl, o) {
    const states = effectiveStates(fl, o);
    const op = timingOp(fl, o);
    const available = getEvidenceAvailability();
    const shots = sceneShots(fl, o);
    const shotClue = shotClueIds();
    const hasEvidenceScene = states.some((s) => s.gives_evidence);
    // 자세히 조사하는 상황이 없는 사물은 누를 때마다 사진을 찍어요
    const alwaysPhoto = o.needs_photo && !hasEvidenceScene && Boolean(shotClue.get(o.id));
    const count = phaseNumbers().length;
    const rest = phaseNumbers().filter((p) => !states.some((s) => !s.required_clue && coversPhase(s, p)));
    const change = (i, values) => setObjectScenes(fl, o, states.map((s, j) => (j === i ? { ...s, ...values } : s)));
    const investigateLine = String((getFieldValue(fl.file, o.sub_id, "lines", o.lines) || [])[0] || "").trim();
    const got = (ids) => [...ids].map((id) => `“${evidenceNames([id])}”`).join(", ");

    const addScene = () => {
      const used = state.data.field.floors.flatMap((f) => f.objects.flatMap((x) => [...x.phase_states, ...effectiveStates(f, x)].map((s) => s.sub_id)));
      const base = `st_${o.id}_new`;
      let n = 1;
      while (used.includes(`${base}${n}`)) n++;
      // 새 상황은 맨 위에 둬요. 아래에 두면 '아침부터 끝까지' 상황에 가려 안 나올 수 있어요.
      const blank = { sub_id: `${base}${n}`, first_phase: 1, last_phase: 1, required_clue: "", gives_evidence: false, photo_shot_id: "", line: "", line_shake: false, result_lines: [], result_lines_shake: [], result_lines_ids: [], has_result_lines: false };
      setObjectScenes(fl, o, [blank, ...states]);
      showToast("맨 위에 새 상황을 추가했어요. 언제 나올지 고르고 대사를 적어 주세요.", "ok");
    };

    const flow = states.length
      ? el(
          "div",
          { class: "scene-flow" },
          phaseNumbers().map((p) => {
            const names = [];
            for (const [i, s] of states.entries()) {
              if (!sceneLivePhases(states, i).includes(p)) continue;
              names.push(`상황 ${i + 1}${s.required_clue ? `(“${evidenceNames([s.required_clue])}” 있으면)` : ""}`);
            }
            if (rest.includes(p)) names.push("자세히 조사하기");
            return el("div", { class: "scene-flow-row" }, [el("b", { text: phaseLabel(p) }), el("span", { text: names.join(" → 아니면 ") })]);
          })
        )
      : null;

    const sceneBlock = (s, i) => {
      const live = sceneLivePhases(states, i);
      const mode = s.gives_evidence ? "gives" : s.photo_shot_id || alwaysPhoto ? "photo" : "line";
      const modes = [
        alwaysPhoto ? null : ["line", "한마디만 나와요"],
        shots.length ? ["photo", "한마디가 나오고 사진을 찍어요"] : null,
        ["gives", o.needs_photo ? "자세히 조사하고 사진·증거를 얻어요" : "자세히 조사하고 증거를 얻어요"],
      ].filter(Boolean);
      const modeSelect = el(
        "select",
        { class: "field-input", "aria-label": `상황 ${i + 1} 누르면`, dataset: { fkey: `scene:${s.sub_id}:mode` } },
        modes.map(([value, text]) => el("option", { value, text, selected: value === mode }))
      );
      modeSelect.addEventListener("change", () => {
        const v = modeSelect.value;
        const shot = s.photo_shot_id || (shotClue.get(o.id) ? o.id : (shots[0] || {}).shot || "");
        change(i, { gives_evidence: v === "gives", photo_shot_id: v === "line" ? "" : v === "photo" ? shot : s.photo_shot_id === o.id ? "" : s.photo_shot_id });
      });
      const shotNow = s.photo_shot_id || o.id;
      const shotSelect =
        mode !== "line" && shots.length > 1
          ? el(
              "select",
              { class: "field-input", "aria-label": `상황 ${i + 1} 찍는 사진`, dataset: { fkey: `scene:${s.sub_id}:shot` } },
              shots.map((x) => el("option", { value: x.shot, text: evidenceNames([x.clue]), selected: x.shot === shotNow }))
            )
          : null;
      if (shotSelect) shotSelect.addEventListener("change", () => change(i, { photo_shot_id: s.gives_evidence && shotSelect.value === o.id ? "" : shotSelect.value }));

      const gives = cluesGiven(fl, o, s.gives_evidence, s.photo_shot_id, hasEvidenceScene);
      const need = s.required_clue ? available.get(s.required_clue) : null;
      const lineNow = String(getFieldValue(fl.file, s.sub_id, "line", s.line) || "").trim();
      const warnings = [];
      if (!live.length) warnings.push("⚠ 위의 상황이 늘 먼저 나와서 이 상황은 게임에 나오지 않아요. 위로 옮기거나 시간대를 바꿔 주세요.");
      else if (s.required_clue && !need) warnings.push("⚠ 필요한 증거를 게임에서 얻을 수 없어서 이 상황은 나오지 않아요.");
      else if (need && need.phase > Math.max(...live)) warnings.push(`⚠ 필요한 증거는 ${phaseLabel(need.phase)}부터 얻을 수 있어서 이 상황은 나오지 않아요.`);
      const hidden = phaseNumbers(s.first_phase, s.last_phase).filter((p) => !live.includes(p));

      const move = (d) => {
        const next = [...states];
        [next[i], next[i + d]] = [next[i + d], next[i]];
        setObjectScenes(fl, o, next);
      };
      return el("div", { class: "sub-block scene-block" }, [
        el("div", { class: "sub-block-title scene-title" }, [
          el("span", { class: "tag", text: `상황 ${i + 1}`, title: s.sub_id }),
          el("span", { class: "scene-when", text: sceneWhen(s) }),
          el("span", { class: "scene-buttons" }, [
            i > 0 ? el("button", { type: "button", class: "btn btn-ghost btn-sm", text: "↑", "aria-label": `상황 ${i + 1} 위로`, onClick: () => move(-1) }) : null,
            i < states.length - 1 ? el("button", { type: "button", class: "btn btn-ghost btn-sm", text: "↓", "aria-label": `상황 ${i + 1} 아래로`, onClick: () => move(1) }) : null,
            el("button", {
              type: "button",
              class: "btn btn-danger-ghost btn-sm",
              text: "삭제",
              "aria-label": `상황 ${i + 1} 삭제`,
              onClick: () => {
                armUndo(`상황 ${i + 1}을 지웠어요.`);
                setObjectScenes(fl, o, states.filter((x) => x !== s));
              },
            }),
          ]),
        ]),
        ...warnings.map(timingWarning),
        el("div", { class: "scene-grid" }, [
          el("div", {}, [
            el("span", { class: "field-label", text: "언제" }),
            el(
              "div",
              { class: "scene-range" },
              rangeSelects(s.first_phase, s.last_phase || count, `scene:${s.sub_id}`, (a, b) => change(i, { first_phase: a, last_phase: b === count && s.last_phase !== count ? 0 : b }))
            ),
          ]),
          el("div", {}, [
            el("span", { class: "field-label", text: "이 증거가 있을 때만" }),
            createEvidenceButton({
              value: s.required_clue,
              placeholder: "조건 없음 (늘 나와요)",
              onClick: () =>
                openEvidencePicker({
                  title: "이 상황에 필요한 증거",
                  current: s.required_clue,
                  onlyCats: ["photo", "recording", "memo"],
                  noAssign: true, // 현장 진행에 쓰이는 증거만
                  allowEmpty: true,
                  emptyLabel: "조건 없음 (늘 나와요)",
                  onPick: (id) => change(i, { required_clue: id || "" }),
                }),
            }),
          ]),
          el("div", {}, [el("span", { class: "field-label", text: "누르면" }), modeSelect]),
          shotSelect ? el("div", {}, [el("span", { class: "field-label", text: "찍는 사진" }), shotSelect]) : null,
        ]),
        gives.size ? timingNote(`얻는 것: ${got(gives)}`) : null,
        live.length && hidden.length ? timingNote(`${phaseList(hidden)}에는 위의 상황이 먼저 나와요.`) : null,
        s.gives_evidence
          ? timingNote(`대사는 위의 ‘조사했을 때’ 칸에서 고쳐요${investigateLine ? `: “${investigateLine.length > 40 ? `${investigateLine.slice(0, 40)}…` : investigateLine}”` : ""}`)
          : createTextField({
              file: fl.file,
              section: s.sub_id,
              prop: "line",
              label: "이때 나오는 대사 (line)",
              original: s.line,
              multiline: true,
              shake: s.line_shake,
            }),
        s.gives_evidence && lineNow ? timingNote(`전에 적은 한마디는 나오지 않지만 지우지 않고 남겨 둬요: “${lineNow}”`) : null,
        s.gives_evidence
          ? createArrayField({
              file: fl.file,
              section: s.sub_id,
              prop: "result_lines",
              label: "조사가 끝난 뒤 이어지는 대사 (없으면 비워 두세요) (result_lines)",
              original: s.result_lines,
              shake: s.result_lines_shake,
              ids: s.result_lines_ids || [],
              idPrefix: `${s.sub_id}-l`,
            })
          : null,
      ]);
    };

    const doorNote = o.opens_from_phase
      ? timingNote(
          `${phaseLabel(o.opens_from_phase)}부터${o.opens_with_clue ? ` “${evidenceNames([o.opens_with_clue])}” 증거가 있으면` : ""} 문이 열려서, 누르면 바로 지나가요. 상황은 문이 열리기 전에만 나와요.`
        )
      : null;

    return el("div", { class: "scene-list" }, [
      el("div", { class: "scene-head" }, [
        el("div", {}, [
          el("h4", { text: "언제 누르느냐에 따라 달라지는 것" }),
          el("p", { class: "section-desc", text: states.length ? "위에서부터 보고, 처음으로 맞는 상황 하나만 나와요." : "지금은 언제 눌러도 ‘조사했을 때’ 대사가 나와요. 시간대나 증거에 따라 다르게 하려면 상황을 추가하세요." }),
        ]),
        op && op.manual
          ? el("button", {
              type: "button",
              class: "btn btn-ghost btn-sm",
              text: "상황 되돌리기",
              onClick: () => {
                armUndo("상황을 저장된 모습으로 되돌렸어요.");
                for (const s of op.states) if (!o.phase_states.some((x) => x.sub_id === s.sub_id)) dropSectionEdits(fl.file, s.sub_id);
                setObjectScenes(fl, o, o.phase_states);
              },
            })
          : null,
      ]),
      flow,
      doorNote,
      states.length && !hasEvidenceScene && !rest.length ? timingNote("‘자세히 조사’하는 상황이 하나도 없어서, 위의 ‘조사했을 때’와 ‘다시 조사했을 때’ 대사는 게임에 나오지 않아요.") : null,
      alwaysPhoto && states.length ? timingNote("‘자세히 조사’하는 상황이 없으면 이 사물은 누를 때마다 사진도 찍을 수 있어요. 하나라도 만들면 사진을 상황마다 따로 고를 수 있어요.") : null,
      ...(op ? sceneRequiredProblems(available) : []).map(timingWarning),
      ...states.map(sceneBlock),
      states.length && rest.length ? timingNote(`${phaseList(rest)}에 맞는 상황이 없으면 자세히 조사하고 증거를 얻어요 (‘조사했을 때’ 대사).`) : null,
      el("div", {}, [el("button", { type: "button", class: "btn btn-ghost btn-sm", text: "+ 상황 추가", onClick: addScene })]),
    ]);
  }

  // 증거 카드의 "얻는 때": 그 증거를 주는 사물·장면·질문마다 하나씩
  function timingControls(clueId, navCat) {
    const byPath = clueIdsByPath();
    const out = [];
    for (const fl of state.data.field.floors) {
      for (const o of fl.objects) if (originalClueTimes(fl, o).has(clueId)) out.push(objectTiming(fl, o, clueId, navCat));
      for (const p of fl.people) for (const q of p.questions) if (byPath.get(q.clue_path) === clueId) out.push(questionTiming(fl, p, q));
    }
    for (const cs of state.data.field.timeline.cutscenes) if (byPath.get(cs.clue_path) === clueId) out.push(cutsceneTiming(cs));
    return out.length ? out : [el("div", { class: "timing-note", text: "얻는 때: 현장에서 바로 얻는 증거가 아니라서 여기서 고를 수 없어요." })];
  }

  // 필수로 정하지 않은 증거도, 어느 때에도 얻을 수 없게 되면 알려요 (필수면 필수 칸에서 알려요)
  function unobtainableWarning(entries, available) {
    if (requiredPhaseOf(entries) || entries.some((e) => available.has(e))) return null;
    return timingWarning("⚠ 어느 시간대에도 얻을 수 없어요. 얻는 때가 인물이 있는 때와 맞는지, 먼저 필요한 증거를 얻을 수 있는지 확인해 주세요.");
  }

  function renderCluesTab() {
    const frag = document.createDocumentFragment();
    frag.appendChild(
      el("div", { class: "section-header" }, [
        el("div", {}, [
          el("h2", { text: "증거 · 인물" }),
          el("p", {
            class: "section-desc",
            text: "소지품에 나오는 증거와 인물의 이름, 설명, 사진을 고치는 곳이에요. 여기서 만든 증거를 현장·면담·법정에서 골라 써요. 필수 증거를 다 모아야 그 시간대의 [원고지 작성하기]가 켜져요.",
          }),
        ]),
        el("button", { class: "btn btn-primary", text: "+ 새 증거 추가", onClick: promptNewClue }),
      ])
    );

    // 사진 · 인물 · 녹음 · 메모 (+ 쓰는 증거가 있을 때만 기타)
    const allClues = state.data.clues;
    const catCount = (cat) => allClues.filter((c) => clueCategoryOf(c) === cat).length;
    const recordings = getFieldRecordings();
    // 현장 질문에서 찾지 못한 녹음 id
    const orphanRecs = getEvidenceCatalog().filter((it) => it.recNote === "연결 없음" && !allClues.some((c) => c.id === it.id));
    const available = getEvidenceAvailability();
    const used = getEvidenceUsage();
    const tabCats = ["photo", "person", "recording", "memo"].concat(catCount("other") > 0 ? ["other"] : []);
    if (!tabCats.includes(state.clueFilter)) state.clueFilter = "photo";
    frag.appendChild(
      el(
        "div",
        { class: "pill-bar" },
        tabCats.map((cat) => {
          const info = evCatById.get(cat);
          const n = catCount(cat) + (cat === "recording" ? recordings.length + orphanRecs.length : 0);
          return el("button", {
            class: `pill${state.clueFilter === cat ? " active" : ""}`,
            text: `${info.icon} ${info.label} ${n}`,
            title: cat === "other" ? "물증·증언 종류의 증거" : "",
            onClick: () => {
              state.clueFilter = cat;
              renderWorkspace();
            },
          });
        })
      )
    );

    const clues = allClues.filter((c) => {
      if (clueCategoryOf(c) !== state.clueFilter) return false;
      return matchesSearch(c.id, c.display_name, c.description, c.photo_caption, c.person_note, c.filename, c.memo_text, c.transcript_line);
    });

    // 녹음 탭: 현장 인물 질문에서 생기는 녹음(증거 파일이 따로 없는 것)도 질문마다 한 장씩 보여 줌
    const shownRecs = state.clueFilter === "recording" ? recordings.filter((r) => matchesSearch(r.presentId, r.personName, r.label, r.firstAnswer)) : [];
    const shownOrphans = state.clueFilter === "recording" ? orphanRecs.filter((it) => matchesSearch(it.id)) : [];
    if (shownRecs.length) {
      frag.appendChild(
        el("div", {
          class: "fold-hint",
          text: "현장에서 인물에게 질문하면 모든 대화가 녹음기에 남아요. 면담·법정의 증거 고르기 → 🎙 녹음 탭에서 아무 대화나 고르면 제시용 녹음 id가 붙어 정답으로 쓸 수 있어요(현장 진행에는 영향 없음).",
        })
      );
    }
    for (const rec of shownRecs) {
      const key = `${rec.person.id}/${rec.q.id}`;
      const required = requiredControls([rec.evId, key].filter(Boolean), available, `required:${key}`);
      frag.appendChild(
        el("div", { class: "card", dataset: { cardKey: `rec:${key}` } }, [
          el("div", { class: "card-header" }, [
            el("div", { class: "card-title-group" }, [
              el("span", { class: "tag tag-ev", text: "녹음" }),
              el("h3", { class: "card-title", text: `${rec.personName} · ${rec.label}`, title: rec.presentId || key }),
              ...usageTags(used, rec.presentId),
              required.tag,
            ]),
          ]),
          el("div", { class: "card-body" }, [
            required.row,
            questionTiming(rec.floor, rec.person, rec.q),
            unobtainableWarning([rec.evId, key].filter(Boolean), available),
            el("div", { class: "rec-desc", text: rec.firstAnswer }),
            rec.evId || rec.recId
              ? el("div", {}, [el("span", { class: `tag ${rec.evId ? "tag-ev" : "tag-id"}`, text: rec.evId ? "증거용 녹음" : "제시용 녹음", title: rec.presentId })])
              : null,
          ]),
        ])
      );
    }
    if (shownOrphans.length) {
      frag.appendChild(
        el("div", { class: "card" }, [
          el("div", { class: "card-header" }, [el("div", { class: "card-title-group" }, [el("h3", { class: "card-title", text: "현장 질문에서 찾지 못한 녹음" })])]),
          el(
            "div",
            { class: "card-body" },
            shownOrphans.map((it) =>
              el("div", { class: "rec-row" }, [el("span", { class: "rec-name", text: it.name }), el("span", { class: "rec-desc", text: it.desc }), ...usageTags(used, it.id)])
            )
          ),
        ])
      );
    }

    if (clues.length === 0) {
      const info = evCatById.get(state.clueFilter);
      if (!shownRecs.length && !shownOrphans.length) {
        frag.appendChild(el("div", { class: "empty-state", text: `조건에 맞는 ${info ? info.label : ""} 증거가 없어요.` }));
      }
      return frag;
    }

    const kindLabels = getClueKindLabels();
    const kindOptions = Object.entries(kindLabels).map(([k, v]) => ({ value: Number(k), label: v }));

    for (const clue of clues) {
      const curKind = Number(getFieldValue(clue.file, "__resource__", "kind", clue.kind));
      const tagClass = curKind === 2 ? "tag-photo" : curKind === 3 ? "tag-person" : "tag-ev";
      // 인물의 설명과 카드 메모가 같으면 한 칸만 보여 주고 함께 저장한다
      const personAsOne =
        curKind === 3 &&
        getFieldValue(clue.file, "__resource__", "description", clue.description) ===
          getFieldValue(clue.file, "__resource__", "person_note", clue.person_note);
      const fields = el("div", { style: "display:flex; flex-direction:column; gap:10px;" }, [
        createSelectField({
          file: clue.file,
          section: "__resource__",
          prop: "kind",
          label: "증거 종류 (kind)",
          original: clue.kind,
          options: kindOptions,
          kind: "int",
          onAfterChange: () => renderWorkspace(),
        }),
        createTextField({
          file: clue.file,
          section: "__resource__",
          prop: "display_name",
          label: "게임에 보이는 이름 (display_name)",
          original: clue.display_name,
          multiline: false,
          limit: LIMITS.short,
        }),
        createTextField({
          file: clue.file,
          section: "__resource__",
          prop: "description",
          label: personAsOne ? "인물 소개 (카드와 상세 화면에 함께 써요)" : "설명 (description)",
          original: clue.description,
          multiline: true,
          limit: personAsOne ? LIMITS.short : LIMITS.description,
          mirror: personAsOne ? { prop: "person_note", original: clue.person_note } : null,
        }),
      ]);

      if (curKind === 2) {
        fields.appendChild(
          createTextField({
            file: clue.file,
            section: "__resource__",
            prop: "photo_caption",
            label: "사진 아래 손글씨 (photo_caption)",
            original: clue.photo_caption,
            multiline: false,
            limit: LIMITS.short,
          })
        );
      }
      if (curKind === 3 && !personAsOne) {
        fields.appendChild(
          createTextField({
            file: clue.file,
            section: "__resource__",
            prop: "person_note",
            label: "인물 카드 한 줄 메모 (person_note)",
            original: clue.person_note,
            multiline: false,
            limit: LIMITS.short,
          })
        );
      }
      if (curKind === 4) {
        fields.appendChild(
          createTextField({
            file: clue.file,
            section: "__resource__",
            prop: "transcript_line",
            label: "녹음에 담긴 말 (transcript_line)",
            original: clue.transcript_line,
            multiline: true,
            limit: LIMITS.dialogue,
          })
        );
      }
      if (curKind === 5) {
        fields.appendChild(
          createCutField({
            file: clue.file,
            section: "__resource__",
            prop: "memo_text",
            label: "목격 메모 본문 (memo_text)",
            original: clue.memo_text,
            mark: memoMarkEdit(clue),
            limit: LIMITS.description,
          })
        );
        fields.appendChild(createPiecePreview(() => [{ caption: "메모 (정답은 면담 화면의 반박에서 골라요)", pieces: liveMemo(clue).phrases }]));
      }

      const bodyContent =
        curKind === 2
          ? el("div", { class: "clue-grid" }, [createPhotoUploadBox(clue), fields])
          : fields;
      // 필수 증거는 사진과 메모만 (녹음은 위의 현장 대화), 인물 카드는 쓰임도 표시하지 않아요
      const required = curKind === 2 || curKind === 5 ? requiredControls([clue.id], available, `required:${clue.id}`) : null;

      frag.appendChild(
        el("div", { class: "card", dataset: { cardKey: `clue:${clue.id}` } }, [
          el("div", { class: "card-header" }, [
            el("div", { class: "card-title-group" }, [
              el("span", { class: `tag ${tagClass}`, text: kindLabels[curKind] || clue.kind_label }),
              el("h3", { class: "card-title", text: clue.display_name || clue.id, title: clue.id }),
              ...(curKind === 3 ? [] : usageTags(used, clue.id)),
              required && required.tag,
              clue.photo_url ? el("span", { class: "tag tag-person", text: "올린 이미지" }) : null,
            ]),
          ]),
          el("div", { class: "card-body" }, [
            required && required.row,
            ...([2, 4, 5].includes(curKind) ? timingControls(clue.id, state.clueFilter) : []),
            required ? unobtainableWarning([clue.id], available) : null,
            bodyContent,
          ]),
        ])
      );
    }
    return frag;
  }

  function renderOpeningTab() {
    const op = state.data.opening;
    const frag = document.createDocumentFragment();
    frag.appendChild(
      el("div", { class: "section-header" }, [
        el("div", {}, [
          el("h2", { text: "오프닝" }),
          el("p", { class: "section-desc", text: "게임을 시작하면 나오는 제목 카드와 대사예요." }),
        ]),
        el("div", { style: "display:flex; align-items:center; gap:8px; flex-wrap:wrap;" }, [
          createViewModeSwitcher(),
          el("button", {
            class: "btn btn-primary",
            text: "+ 오프닝 대사 추가",
            onClick: () => {
              const subId = nextUniqueSubId("Step", op.steps.map((s) => s.sub_id));
              const last = op.steps[op.steps.length - 1];
              const newStep = {
                sub_id: subId,
                index: op.steps.length + 1,
                kind: 1,
                speaker: op.reporter_speaker || "기자",
                text: "",
                note: "",
                image_path: last ? last.image_path : "",
                image_url: last ? last.image_url : "",
              };
              op.steps.push(newStep);
              pushStructuralOp({
                op: "add_opening_step",
                file: op.file,
                sub_id: subId,
                kind: 1,
                speaker: newStep.speaker,
                text: "",
                image_path: newStep.image_path,
              });
              state.selectedOpeningSubId = subId;
              renderWorkspace();
              showToast("새 오프닝 대사가 맨 아래에 추가됐어요.", "ok");
            },
          }),
        ]),
      ])
    );

    const steps = op.steps.filter((s) => matchesSearch(s.speaker, s.text, s.note, s.sub_id));
    if (steps.length === 0) {
      frag.appendChild(el("div", { class: "empty-state", text: "검색 결과가 없어요." }));
      return frag;
    }

    function renderOpeningStepCard(step) {
      const kindTag = step.kind === 0 ? "제목 카드" : "대사";
      const curSpeaker = getFieldValue(op.file, step.sub_id, "speaker", step.speaker);
      const right = el("div", { style: "display:flex; flex-direction:column; gap:10px;" }, [
        step.kind === 1
          ? createTextField({
              file: op.file,
              section: step.sub_id,
              prop: "speaker",
              label: "말하는 사람 (speaker)",
              original: step.speaker,
              multiline: false,
              limit: LIMITS.short,
            })
          : null,
        createTextField({
          file: op.file,
          section: step.sub_id,
          prop: "text",
          label: step.kind === 0 ? "제목 카드 문구 (text)" : "대사 (text)",
          original: step.text,
          multiline: true,
          limit: LIMITS.dialogue,
          shake: step.kind === 0 ? undefined : step.text_shake,
        }),
        step.note
          ? createTextField({
              file: op.file,
              section: step.sub_id,
              prop: "note",
              label: "연출 메모 (note, 게임에는 안 나옴)",
              original: step.note,
              multiline: true,
              limit: LIMITS.note,
            })
          : null,
      ]);

      const content = step.image_url
        ? el("div", { class: "opening-row" }, [
            el("img", { class: "opening-thumb", src: step.image_url, alt: `Step ${step.index}` }),
            right,
          ])
        : right;

      return el("div", { class: "card" }, [
        el("div", { class: "card-header" }, [
          el("div", { class: "card-title-group" }, [
            el("span", { class: "tag", text: `#${step.index}` }),
            el("span", { class: `tag ${step.kind === 0 ? "tag-warn" : "tag-ev"}`, text: kindTag }),
            el("h3", { class: "card-title", text: curSpeaker || "제목 카드" }),
          ]),
          el("div", { style: "display:flex; align-items:center; gap:6px;" }, [
            el("span", { class: "tag tag-id", text: step.sub_id }),
            el("button", {
              class: "btn btn-danger-ghost btn-sm",
              text: "삭제",
              onClick: () => {
                if (!confirm(`오프닝 #${step.index} (${step.sub_id})를 삭제할까요?`)) return;
                const idx = op.steps.indexOf(step);
                if (idx >= 0) op.steps.splice(idx, 1);
                op.steps.forEach((s, i) => (s.index = i + 1));
                if (state.selectedOpeningSubId === step.sub_id) state.selectedOpeningSubId = null;
                pushStructuralOp({ op: "remove_opening_step", file: op.file, sub_id: step.sub_id });
                renderWorkspace();
              },
            }),
          ]),
        ]),
        el("div", { class: "card-body" }, [content]),
      ]);
    }

    if (state.dialogueViewMode === "list") {
      for (const step of steps) {
        frag.appendChild(renderOpeningStepCard(step));
      }
      return frag;
    }

    // Node-Flow + Bottom Inspector mode
    const selectedStep = steps.find((s) => s.sub_id === state.selectedOpeningSubId) || null;
    const selectedIdx = selectedStep ? steps.indexOf(selectedStep) : -1;

    const flow = el("div", { class: "node-flow" });
    steps.forEach((step, idx) => {
      if (idx > 0) flow.appendChild(el("div", { class: "node-arrow", "aria-hidden": "true" }));
      const isSelected = selectedStep && selectedStep.sub_id === step.sub_id;
      const curSpeaker = getFieldValue(op.file, step.sub_id, "speaker", step.speaker);
      const curText = getFieldValue(op.file, step.sub_id, "text", step.text);
      const dirty = hasSectionDirty(op.file, step.sub_id);

      const inner = el("div", { style: "min-width:0; flex:1;" }, [
        el("div", { class: "node-block-head" }, [
          el("span", { class: "tag", text: `#${step.index}` }),
          el("span", { class: `tag ${step.kind === 0 ? "tag-warn" : "tag-ev"}`, text: step.kind === 0 ? "제목" : (curSpeaker || "대사") }),
          dirty ? el("span", { class: "node-dirty-dot", title: "수정됨" }) : null,
        ]),
        el("div", {
          class: `node-block-preview${curText ? "" : " empty"}`,
          text: curText || "(대사 비어 있음)",
        }),
      ]);

      flow.appendChild(
        el("div", { class: "node-flow-item" }, [
          el(
            "button",
            {
              type: "button",
              class: `node-block${isSelected ? " selected" : ""}`,
              dataset: { nodeSub: step.sub_id },
              onClick: () => {
                state.selectedOpeningSubId = isSelected ? null : step.sub_id;
                renderWorkspace();
              },
            },
            [
              step.image_url
                ? el("div", { class: "node-opening-card" }, [
                    el("img", { class: "node-opening-thumb", src: step.image_url, alt: `Step ${step.index}` }),
                    inner,
                  ])
                : inner,
            ]
          ),
        ])
      );
    });

    const inspector = createBottomInspector({
      title: selectedStep
        ? `#${selectedStep.index} ${selectedStep.kind === 0 ? "제목 카드" : (getFieldValue(op.file, selectedStep.sub_id, "speaker", selectedStep.speaker) || "대사")}`
        : "",
      badges: selectedStep ? [el("span", { class: "tag tag-id", text: selectedStep.sub_id })] : [],
      content: selectedStep ? renderOpeningStepCard(selectedStep) : null,
      onPrev:
        selectedIdx > 0
          ? () => {
              state.selectedOpeningSubId = steps[selectedIdx - 1].sub_id;
              renderWorkspace();
            }
          : null,
      onNext:
        selectedIdx >= 0 && selectedIdx < steps.length - 1
          ? () => {
              state.selectedOpeningSubId = steps[selectedIdx + 1].sub_id;
              renderWorkspace();
            }
          : null,
      onClose: () => {
        state.selectedOpeningSubId = null;
        renderWorkspace();
      },
    });

    frag.appendChild(
      el("div", { class: `node-workspace${inspector.classList.contains("is-empty") ? "" : " has-selection"}` }, [
        createNodeCanvas("opening", [
          el("div", { class: "node-section-label", text: `🎬 오프닝 흐름 (${steps.length}개 카드 — 누르면 아래에서 편집)` }),
          flow,
        ]),
        inspector,
      ])
    );

    return frag;
  }

  function renderFieldTab() {
    const field = state.data.field;
    const frag = document.createDocumentFragment();
    frag.appendChild(
      el("div", { class: "section-header" }, [
        el("div", {}, [
          el("h2", { text: "현장 취재" }),
          el("p", { class: "section-desc", text: "층마다 만나는 인물의 대화, 사물을 조사하거나 사진을 찍을 때 나오는 말, 시간대가 바뀔 때의 문구, 증거를 얻을 때 공통으로 나오는 문구예요." }),
        ]),
      ])
    );

    const subTabs = [
      ...field.floors.map((fl) => [fl.floor_id, fl.floor_label]),
      ["timeline", "시간대 · 장면"],
      ["acquire", "획득 · 촬영 문구"],
    ];
    frag.appendChild(
      el(
        "div",
        { class: "pill-bar" },
        subTabs.map(([id, text]) =>
          el("button", {
            class: `pill${state.fieldSubTab === id ? " active" : ""}`,
            text,
            onClick: () => {
              state.fieldSubTab = id;
              renderWorkspace();
            },
          })
        )
      )
    );

    if (state.fieldSubTab === "acquire") {
      frag.appendChild(renderAcquireTexts());
      return frag;
    }

    if (state.fieldSubTab === "timeline") {
      const tl = field.timeline;
      for (const ph of tl.phases) {
        if (!matchesSearch(ph.time_label, ph.card_line, ph.transition_lines, ph.sub_id)) continue;
        frag.appendChild(
          el("div", { class: "card" }, [
            el("div", { class: "card-header" }, [
              el("div", { class: "card-title-group" }, [
                el("span", { class: "tag tag-warn", text: "시간대" }),
                el("h3", { class: "card-title", text: ph.time_label, title: ph.sub_id }),
              ]),
            ]),
            el("div", { class: "card-body" }, [
              createTextField({
                file: tl.file,
                section: ph.sub_id,
                prop: "time_label",
                label: "시간대 이름 (time_label)",
                original: ph.time_label,
                multiline: false,
                limit: LIMITS.short,
              }),
              createArrayField({
                file: tl.file,
                section: ph.sub_id,
                prop: "transition_lines",
                label: "시간대 전환 전 기자 독백 (transition_lines)",
                original: ph.transition_lines || [],
                shake: ph.transition_lines_shake,
            ids: ph.transition_lines_ids || [],
            idPrefix: `${ph.sub_id}-l`,
              }),
              createTextField({
                file: tl.file,
                section: ph.sub_id,
                prop: "card_line",
                label: "전환 카드 문구 (card_line)",
                original: ph.card_line,
                multiline: true,
                limit: LIMITS.dialogue,
              }),
            ]),
          ])
        );
      }
      if (matchesSearch(tl.final_lines, "마지막 원고지 뒤 독백")) {
        frag.appendChild(
          el("div", { class: "card" }, [
            el("div", { class: "card-header" }, [
              el("div", { class: "card-title-group" }, [
                el("span", { class: "tag tag-warn", text: "시간대" }),
                el("h3", { class: "card-title", text: "마지막 원고지 뒤 (비명 직전)" }),
              ]),
            ]),
            el("div", { class: "card-body" }, [
              createArrayField({
                file: tl.file,
                section: "__resource__",
                prop: "final_lines",
                label: "마지막 원고지를 마친 뒤 기자 독백 (final_lines)",
                original: tl.final_lines || [],
                shake: tl.final_lines_shake,
            ids: tl.final_lines_ids || [],
            idPrefix: "final-l",
              }),
            ]),
          ])
        );
      }
      for (const cs of tl.cutscenes) {
        const sceneShots = shotsForScene(cs);
        if (!matchesSearch(cs.speaker, cs.lines, cs.photo_card_caption, cs.sub_id, ...sceneShots.flatMap((sh) => [sh.success_line, sh.monologue_lines]))) continue;
        frag.appendChild(
          el("div", { class: "card" }, [
            el("div", { class: "card-header" }, [
              el("div", { class: "card-title-group" }, [
                el("span", { class: "tag tag-photo", text: "장면" }),
                el("h3", { class: "card-title", text: `${cs.speaker} (${cs.floor_id}, ${phaseLabel(getFieldValue(state.data.field.timeline.file, cs.sub_id, "phase", cs.phase))})` }),
              ]),
            ]),
            el("div", { class: "card-body" }, [
              (cs.picture_urls || []).length
                ? el("div", { style: "display:flex; gap:8px; flex-wrap:wrap; margin-bottom:8px;" }, cs.picture_urls.map((src, i) => el("img", { class: "opening-thumb", style: "flex:1 1 140px; max-width:280px; height:auto; aspect-ratio:16/9; image-rendering:pixelated;", src, alt: `대사 ${i + 1}의 전체 화면 그림` })))
                : null,
              createTextField({
                file: tl.file,
                section: cs.sub_id,
                prop: "speaker",
                label: "말하는 사람 또는 장소 (speaker)",
                original: cs.speaker,
                multiline: false,
                limit: LIMITS.short,
              }),
              createArrayField({
                file: tl.file,
                section: cs.sub_id,
                prop: "lines",
                label: "장면 대사 (lines)",
                original: cs.lines,
                shake: cs.lines_shake,
            ids: cs.lines_ids || [],
            idPrefix: `${cs.sub_id}-l`,
              }),
              // 장면이 끝나고 직접 찍는 사진이 있으면 카드 글은 그 사진의 것
              sceneShots.length
                ? null
                : createTextField({
                    file: tl.file,
                    section: cs.sub_id,
                    prop: "photo_card_caption",
                    label: "촬영 카드에 적힌 글 (photo_card_caption)",
                    original: cs.photo_card_caption,
                    multiline: false,
                    limit: LIMITS.dialogue,
                  }),
              ...sceneShots.map((sh) => renderPhotoShotBlock(sh, true)),
            ]),
          ])
        );
      }
      return frag;
    }

    const floor = field.floors.find((f) => f.floor_id === state.fieldSubTab) || field.floors[0];
    if (!floor) return frag;

    frag.appendChild(
      el("div", { class: "pill-bar" }, [
        ["all", "전체 보기"],
        ["people", `인물 대사 (${floor.people.length})`],
        ["objects", `사물 (${floor.objects.length})`],
      ].map(([id, text]) =>
        el("button", {
          class: `pill${state.fieldKindFilter === id ? " active" : ""}`,
          text,
          onClick: () => {
            state.fieldKindFilter = id;
            renderWorkspace();
          },
        })
      ))
    );

    if (state.fieldKindFilter !== "objects") {
      for (const p of floor.people) {
        const qTexts = p.questions.flatMap((q) => [q.label, ...q.lines, ...q.variant_lines, ...q.post_clue_lines]);
        if (
          !matchesSearch(
            p.display_name,
            p.id,
            p.greeting_lines,
            p.leave_lines,
            p.resume_line,
            p.farewell_lines,
            p.repeat_line,
            qTexts
          )
        ) {
          continue;
        }
        const body = el("div", { class: "card-body" }, [
          createArrayField({
            file: floor.file,
            section: p.sub_id,
            prop: "greeting_lines",
            label: "첫인사 대사 (greeting_lines)",
            original: p.greeting_lines,
            shake: p.greeting_lines_shake,
            ids: p.greeting_lines_ids || [],
            idPrefix: `${p.id}_greeting-l`,
          }),
          createTextField({
            file: floor.file,
            section: p.sub_id,
            prop: "resume_line",
            label: "다시 말 걸었을 때 (resume_line)",
            original: p.resume_line,
            multiline: true,
            shake: p.resume_line_shake,
          }),
          createArrayField({
            file: floor.file,
            section: p.sub_id,
            prop: "leave_lines",
            label: "잠시 자리 비울 때 (leave_lines)",
            original: p.leave_lines,
            shake: p.leave_lines_shake,
            ids: p.leave_lines_ids || [],
            idPrefix: `${p.id}_leave-l`,
          }),
          createArrayField({
            file: floor.file,
            section: p.sub_id,
            prop: "farewell_lines",
            label: "모든 질문 완료 후 작별 (farewell_lines)",
            original: p.farewell_lines,
            shake: p.farewell_lines_shake,
            ids: p.farewell_lines_ids || [],
            idPrefix: `${p.id}_farewell-l`,
          }),
          createTextField({
            file: floor.file,
            section: p.sub_id,
            prop: "repeat_line",
            label: "대화 완료 후 반복 대사 (repeat_line)",
            original: p.repeat_line,
            multiline: true,
            shake: p.repeat_line_shake,
          }),
        ]);

        for (const q of p.questions) {
          const qBlock = el("div", { class: "sub-block" }, [
            el("div", { class: "sub-block-title", style: "justify-content:space-between;" }, [
              el("div", { style: "display:flex; align-items:center; gap:8px; flex-wrap:wrap;" }, [
                el("span", { class: "tag tag-ev", text: `질문 ${q.id}` }),
                el("span", { text: q.label || "(새 질문)" }),
              ]),
              el("button", {
                class: "btn btn-danger-ghost btn-sm",
                text: "질문 삭제",
                onClick: () => {
                  if (!confirm(`"${p.display_name}"의 질문 ${q.id}를 삭제할까요?`)) return;
                  const idx = p.questions.indexOf(q);
                  if (idx >= 0) p.questions.splice(idx, 1);
                  pushStructuralOp({
                    op: "remove_field_question",
                    file: floor.file,
                    person_sub_id: p.sub_id,
                    sub_id: q.sub_id,
                  });
                  renderWorkspace();
                },
              }),
            ]),
            createTextField({
              file: floor.file,
              section: q.sub_id,
              prop: "label",
              label: "질문 버튼 텍스트 (label)",
              original: q.label,
              multiline: false,
              limit: LIMITS.question,
              shake: q.label_shake,
            }),
            createArrayField({
              file: floor.file,
              section: q.sub_id,
              prop: "lines",
              label: "답변 대사 (lines)",
              original: q.lines,
              shake: q.lines_shake,
            ids: q.lines_ids || [],
            idPrefix: TresCore.lineIds.questionPrefixes(p.id, q.id).lines,
            }),
            createClueEvidencePicker({
              file: floor.file,
              section: q.sub_id,
              cluePathOriginal: q.clue_path || "",
              evidenceIdOriginal: q.evidence_id || "",
              allowRecorder: true,
            }),
            q.has_variant
              ? createArrayField({
                  file: floor.file,
                  section: q.sub_id,
                  prop: "variant_lines",
                  label: "다른 시간대의 답변 (variant_lines)",
                  original: q.variant_lines,
                  shake: q.variant_lines_shake,
            ids: q.variant_lines_ids || [],
            idPrefix: TresCore.lineIds.questionPrefixes(p.id, q.id).variant_lines,
                })
              : null,
            q.has_post_clue
              ? createArrayField({
                  file: floor.file,
                  section: q.sub_id,
                  prop: "post_clue_lines",
                  label: "증거를 얻은 뒤의 답변 (post_clue_lines)",
                  original: q.post_clue_lines,
                  shake: q.post_clue_lines_shake,
            ids: q.post_clue_lines_ids || [],
            idPrefix: TresCore.lineIds.questionPrefixes(p.id, q.id).post_clue_lines,
                })
              : null,
          ]);
          body.appendChild(qBlock);
        }

        body.appendChild(
          el("div", { style: "display:flex; justify-content:flex-end;" }, [
            el("button", {
              class: "btn btn-ghost btn-sm",
              text: `+ "${p.display_name}"에게 새 질문 추가`,
              onClick: () => {
                const subId = nextUniqueSubId(`q_${p.id}`, p.questions.map((x) => x.sub_id));
                const qId = `q${p.questions.length + 1}`;
                const newQ = {
                  sub_id: subId,
                  id: qId,
                  label: "",
                  lines: [""],
                  variant_lines: [],
                  post_clue_lines: [],
                  label_shake: false,
                  lines_shake: [],
                  variant_lines_shake: [],
                  post_clue_lines_shake: [],
                  has_variant: false,
                  has_post_clue: false,
                  evidence_id: "",
                  clue_path: "",
                  first_phase: 0,
                  required_clue: "",
                };
                p.questions.push(newQ);
                pushStructuralOp({
                  op: "add_field_question",
                  file: floor.file,
                  person_sub_id: p.sub_id,
                  sub_id: subId,
                  q_id: qId,
                  label: "",
                  lines: [""],
                });
                renderWorkspace();
                showToast(`"${p.display_name}"에 새 질문(${qId})이 추가됐어요.`, "ok");
              },
            }),
          ])
        );

        frag.appendChild(
          el("div", { class: "card" }, [
            el("div", { class: "card-header" }, [
              el("div", { class: "card-title-group" }, [
                el("span", { class: "tag tag-person", text: "인물" }),
                el("h3", { class: "card-title", text: p.display_name, title: p.id }),
              ]),
              el("span", {
                style: "font-size:11px; color:var(--ink-muted);",
                text: `나오는 때: ${phaseRange(p.first_phase, p.last_phase)}`,
              }),
            ]),
            body,
          ])
        );
      }
    }

    if (state.fieldKindFilter !== "people") {
      for (const obj of floor.objects) {
        const states = effectiveStates(floor, obj);
        const stTexts = states.flatMap((s) => [s.line, ...s.result_lines]);
        const objShots = shotsForObject(obj);
        const shotTexts = objShots.flatMap((sh) => [sh.success_line, ...sh.monologue_lines, ...sh.stages.flatMap((t) => [t.label, t.pass_line])]);
        if (!matchesSearch(obj.display_name, obj.id, obj.lines, obj.repeat_line, stTexts, shotTexts)) continue;
        const body = renderObjectBody(floor, obj);

        frag.appendChild(
          el("div", { class: "card" }, [
            el("div", { class: "card-header" }, [
              el("div", { class: "card-title-group" }, [
                el("span", { class: "tag", text: "사물" }),
                el("h3", { class: "card-title", text: obj.display_name, title: obj.id }),
                el("code", { class: "obj-id-small", text: obj.id }),
              ]),
            ]),
            body,
          ])
        );
      }
    }

    return frag;
  }

  // 사물 하나의 대사를 고치는 칸 전부 (현장 취재의 사물 카드와 사물 대사 화면이 함께 씀)
  function renderObjectBody(floor, obj) {
    const objShots = shotsForObject(obj);
    const body = el("div", { class: "card-body" }, [
      createTextField({
        file: floor.file,
        section: obj.sub_id,
        prop: "display_name",
        label: "사물 이름 (display_name)",
        original: obj.display_name,
        multiline: false,
        limit: LIMITS.short,
      }),
      createArrayField({
        file: floor.file,
        section: obj.sub_id,
        prop: "lines",
        label: "조사했을 때 (lines)",
        original: obj.lines,
        shake: obj.lines_shake,
        ids: obj.lines_ids || [],
        idPrefix: `${obj.id}-l`,
      }),
      createTextField({
        file: floor.file,
        section: obj.sub_id,
        prop: "repeat_line",
        label: "다시 조사했을 때 (repeat_line)",
        original: obj.repeat_line,
        multiline: true,
        shake: obj.repeat_line_shake,
      }),
      obj.has_empty_refill_line
        ? createTextField({
            file: floor.file,
            section: obj.sub_id,
            prop: "empty_refill_line",
            label: "필름이 떨어졌다고 하면 하는 말 (empty_refill_line)",
            original: obj.empty_refill_line,
            multiline: true,
            shake: obj.empty_refill_line_shake,
          })
        : null,
      createClueEvidencePicker({
        file: floor.file,
        section: obj.sub_id,
        cluePathOriginal: obj.clue_path || "",
        evidenceIdOriginal: "",
        allowRecorder: false,
      }),
    ]);

    body.appendChild(renderObjectScenes(floor, obj));

    for (const sh of objShots) body.appendChild(renderPhotoShotBlock(sh, objShots.length > 1));
    return body;
  }

  // -------------------------------------------------------------------------
  // 사물 대사: 맵에 놓인 사물을 아이디로 찾아 대사를 만들고, 고치고, 지우는 화면
  // -------------------------------------------------------------------------
  const objectNav = (o) => ({ tab: "objects", objectOpen: o.id, objectFilter: "has", objectPlace: "", objectQuery: "" });
  // 대사 없는 것 중에 평소에는 감춰 두는 벽 그림
  const isPlainWall = (it) => it.kind === "wall_item" && /창문|창턱|유리/.test(it.name);

  // 아이디마다 한 줄: { id, name, places, kind, stacked, copies, fl, o } (o가 없으면 대사가 없는 사물)
  function objectRows() {
    const { places, items } = state.data.map_items;
    const placeOf = new Map(places.map((p) => [p.map, p]));
    const rows = new Map();
    for (const it of items) {
      const row = rows.get(it.id);
      if (row) {
        row.copies++;
        if (!row.places.some((p) => p.map === it.map)) row.places.push(placeOf.get(it.map));
      } else rows.set(it.id, { id: it.id, name: it.name, kind: it.kind, copies: 1, first_phase: it.first_phase, last_phase: it.last_phase, places: [placeOf.get(it.map)] });
    }
    for (const fl of state.data.field.floors) {
      for (const o of fl.objects) {
        const row = rows.get(o.id) || { id: o.id, kind: "", copies: 0, places: [] };
        rows.set(o.id, Object.assign(row, { fl, o, name: getFieldValue(fl.file, o.sub_id, "display_name", o.display_name) }));
      }
    }
    // 문은 누르면 지나가므로, 이미 대사가 있는 문만 보여요. door_1처럼 방마다 되풀이되는 아이디도 여기서 빠져요.
    return [...rows.values()].filter((r) => r.o || r.kind !== "door");
  }

  // 지우면 게임이 막히는 까닭 (있으면 지울 수 없음)과, 지우면 사라지는 증거
  function objectDeleteEffects(fl, o) {
    const before = getEvidenceAvailability();
    const problemsBefore = new Set(sceneRequiredProblems(before));
    const at = fl.objects.indexOf(o);
    fl.objects.splice(at, 1);
    const after = getEvidenceAvailability();
    const stuck = sceneRequiredProblems(after).filter((t) => !problemsBefore.has(t)).map((t) => (t.match(/^“.+?”/) || [t])[0]);
    const locks = stuck.length ? [`지우면 얻을 수 없어 게임이 막혀요: ${stuck.join(", ")}.`] : [];
    fl.objects.splice(at, 0, o);
    if (o.film_refill) locks.push("여기서 필름을 받아요.");
    if (o.opens_from_phase || o.outline_door) locks.push("다른 곳으로 가는 문이에요.");
    return { locks, lost: [...before.keys()].filter((id) => !after.has(id)) };
  }

  function createObjectDialogue(row) {
    const floors = state.data.field.floors;
    const fl = floors.find((f) => f.floor_id === row.places[0].floor_id) || floors[0];
    const used = floors.flatMap((f) => f.objects.map((x) => x.sub_id));
    const subId = used.includes(`obj_${row.id}`) ? nextUniqueSubId(`obj_${row.id}`, used) : `obj_${row.id}`;
    fl.objects.push({
      sub_id: subId, id: row.id, display_name: row.name, lines: [""], lines_shake: [], lines_ids: [],
      repeat_line: "", repeat_line_shake: false, empty_refill_line: "", empty_refill_line_shake: false, has_empty_refill_line: false,
      clue_path: "", needs_photo: false, film_refill: 0, outline_door: "", opens_from_phase: 0, opens_with_clue: "", phase_states: [],
    });
    pushStructuralOp({ op: "add_field_object", file: fl.file, sub_id: subId, id: row.id, display_name: row.name });
    Object.assign(state, { objectOpen: row.id, objectFilter: state.objectFilter === "none" ? "has" : state.objectFilter });
    renderWorkspace();
    showToast(`${row.id}에 대사 칸을 만들었어요. ‘조사했을 때’를 적어 주세요.`, "ok");
    requestAnimationFrame(() => {
      const target = $(`.obj-row[data-id="${CSS.escape(row.id)}"]`);
      if (target) target.scrollIntoView({ block: "start" });
    });
  }

  function deleteObjectDialogue(fl, o) {
    armUndo(`${o.id}의 대사를 지웠어요.`);
    const sections = new Set([o.sub_id, ...o.phase_states.map((s) => s.sub_id), ...effectiveStates(fl, o).map((s) => s.sub_id)]);
    for (const id of sections) dropSectionEdits(fl.file, id);
    const isNew = state.structuralOps.some((op) => op.op === "add_field_object" && op.file === fl.file && op.sub_id === o.sub_id);
    // 저장된 사물을 지웠다가 새로 만든 경우에는 먼저 적힌 삭제를 그대로 둬요
    state.structuralOps = state.structuralOps.filter(
      (op) => !(op.file === fl.file && op.sub_id === o.sub_id && ["add_field_object", "set_object_states"].includes(op.op))
    );
    if (!isNew) state.structuralOps.push({ op: "remove_field_object", file: fl.file, sub_id: o.sub_id });
    fl.objects.splice(fl.objects.indexOf(o), 1);
    state.objectOpen = "";
    updateDirtyUI();
    renderWorkspace();
  }

  function renderObjectDelete(fl, o) {
    const { locks, lost } = objectDeleteEffects(fl, o);
    return el("div", { class: "obj-delete" }, [
      locks.length ? el("div", { class: "timing-note", text: `이 사물은 지울 수 없어요. ${locks.join(" ")}` }) : null,
      !locks.length && lost.length ? timingWarning(`⚠ 지우면 ${lost.map((id) => `“${evidenceNames([id])}”`).join(", ")} 증거를 얻을 수 없어요.`) : null,
      locks.length
        ? null
        : el("button", {
            type: "button",
            class: "btn btn-danger-ghost btn-sm",
            text: "이 사물의 대사 삭제",
            title: "그림은 맵에 그대로 남고, 눌러도 아무 일도 일어나지 않아요.",
            onClick: () => deleteObjectDialogue(fl, o),
          }),
    ]);
  }

  function renderObjectRow(row) {
    const { fl, o } = row;
    const open = Boolean(o) && state.objectOpen === row.id;
    const states = o ? effectiveStates(fl, o) : [];
    const say = (sub, prop, orig) => getFieldValue(fl.file, sub, prop, orig);
    const spoken = o
      ? [...(say(o.sub_id, "lines", o.lines) || []), say(o.sub_id, "repeat_line", o.repeat_line), ...states.flatMap((s) => [say(s.sub_id, "line", s.line), ...(say(s.sub_id, "result_lines", s.result_lines) || [])])]
          .map((t) => String(t || "").trim()).filter(Boolean)
      : [];
    const gives = o ? [...getEvidenceOfObject(fl, o, states)] : [];
    const where = row.places.map((p) => p.label).join(", ");
    const isNew = Boolean(o) && state.structuralOps.some((op) => op.op === "add_field_object" && op.file === fl.file && op.sub_id === o.sub_id);
    const edited = Boolean(o) && !isNew && (timingOp(fl, o) || [...state.pendingEdits.values()].some((e) => e.file === fl.file && (e.section === o.sub_id || states.some((s) => s.sub_id === e.section))));
    const blocked = o ? "" : !/^[A-Za-z0-9_]+$/.test(row.id) ? "아이디에는 영어, 숫자, _만 쓸 수 있어요." : row.copies > 1 ? "같은 아이디가 맵에 여러 개 있어요. 맵 편집기에서 아이디를 다르게 바꿔 주세요." : "";
    const toggle = () => {
      state.objectOpen = open ? "" : row.id;
      renderWorkspace();
    };
    const head = el(o ? "button" : "div", { class: "obj-head", ...(o ? { type: "button", "aria-expanded": open ? "true" : "false", onClick: toggle } : {}) }, [
      el("span", { class: "obj-arrow", text: o ? (open ? "▾" : "▸") : "" }),
      el("span", { class: "obj-main" }, [
        el("span", { class: "obj-title" }, [
          el("code", { class: "obj-id", text: row.id }),
          el("span", { class: "obj-name", text: row.name || "(이름 없음)" }),
          isNew ? el("span", { class: "tag tag-ev", text: "새로 만듦" }) : edited ? el("span", { class: "tag tag-ev", text: "고침" }) : null,
          states.length ? el("span", { class: "tag", text: `상황 ${states.length}` }) : null,
          row.first_phase > 1 || row.last_phase ? el("span", { class: "tag", text: `맵에 보임 · ${phaseRange(row.first_phase || 1, row.last_phase)}` }) : null,
          gives.length ? el("span", { class: "tag", text: `증거 ${gives.length}`, title: evidenceNames(gives) }) : null,
        ]),
        o ? el("span", { class: "obj-preview", text: spoken[0] || "(대사가 비어 있어요)" }) : null,
        row.places.length || !state.data.map_items.items.length ? null : el("span", { class: "obj-warn", text: "⚠ 맵에 이 아이디가 없어서 게임에 나오지 않아요. 맵 편집기에서 사물의 아이디를 확인해 주세요." }),
        blocked ? el("span", { class: "obj-warn", text: `⚠ ${blocked}` }) : null,
      ]),
    ]);
    return el("div", { class: `obj-row${open ? " is-open" : ""}`, dataset: { id: row.id, text: [row.id, row.name, where, ...spoken].join("\n").toLowerCase() } }, [
      el("div", { class: "obj-line" }, [
        head,
        o || blocked ? null : el("button", { type: "button", class: "btn btn-ghost btn-sm", text: "+ 대사 만들기", "aria-label": `${row.id} 대사 만들기`, onClick: () => createObjectDialogue(row) }),
      ]),
      open ? renderObjectBody(fl, o) : null,
      open ? renderObjectDelete(fl, o) : null,
    ]);
  }

  // 이 사물에서 얻는 증거의 아이디
  function getEvidenceOfObject(fl, o, states) {
    const hasEvidenceScene = states.some((s) => s.gives_evidence);
    const out = new Set();
    const rest = phaseNumbers().some((p) => !states.some((s) => !s.required_clue && coversPhase(s, p)));
    for (const s of states) cluesGiven(fl, o, s.gives_evidence, s.photo_shot_id, hasEvidenceScene).forEach((id) => out.add(id));
    if (rest) cluesGiven(fl, o, true, "", hasEvidenceScene).forEach((id) => out.add(id));
    return out;
  }

  function renderObjectsTab() {
    const frag = document.createDocumentFragment();
    const all = objectRows();
    const places = state.data.map_items.places;
    const inPlace = (r) => !state.objectPlace || r.places.some((p) => p.map === state.objectPlace);
    const has = all.filter((r) => r.o && inPlace(r));
    const none = all.filter((r) => !r.o && inPlace(r) && (state.objectShowWalls || !isPlainWall(r)));
    const shown = state.objectFilter === "has" ? has : state.objectFilter === "none" ? none : [...has, ...none];

    frag.appendChild(
      el("div", { class: "section-header" }, [
        el("div", {}, [
          el("h2", { text: "사물 대사" }),
          el("p", { class: "section-desc", text: "맵에 놓인 사물을 아이디로 찾아 대사를 고쳐요. 아이디는 맵 편집기에서 사물을 눌렀을 때 보이는 것과 같아요. 대사가 없는 사물에 대사를 만들면 게임에서 눌러 조사할 수 있고 이름표도 떠요. 다만 가구 뒤나 창밖처럼 기자가 다가갈 수 없는 자리의 사물은 대사를 넣어도 조사할 수 없어요." }),
        ]),
      ])
    );
    if (!places.length) frag.appendChild(el("div", { class: "timing-note", text: "맵 파일(assets/maps)을 읽지 못했어요. 이미 대사가 있는 사물만 보여요." }));
    const pick = (id, text) =>
      el("button", {
        type: "button",
        class: `pill${state.objectFilter === id ? " active" : ""}`,
        text,
        onClick: () => {
          state.objectFilter = id;
          renderWorkspace();
        },
      });
    frag.appendChild(el("div", { class: "pill-bar" }, [pick("has", `대사 있음 (${has.length})`), pick("none", `대사 없음 (${none.length})`), pick("all", "모두")]));

    const placeSelect = el("select", { class: "field-input", "aria-label": "장소", dataset: { fkey: "objects:place" } }, [
      el("option", { value: "", text: "모든 장소" }),
      ...places.map((p) => el("option", { value: p.map, text: p.label, selected: p.map === state.objectPlace })),
    ]);
    placeSelect.addEventListener("change", () => {
      state.objectPlace = placeSelect.value;
      renderWorkspace();
    });
    const query = el("input", { class: "field-input", type: "search", placeholder: "아이디, 이름, 대사로 찾기", "aria-label": "사물 찾기", value: state.objectQuery, dataset: { fkey: "objects:query" } });
    const walls = el("input", { type: "checkbox", checked: state.objectShowWalls });
    walls.addEventListener("change", () => {
      state.objectShowWalls = walls.checked;
      renderWorkspace();
    });
    frag.appendChild(
      el("div", { class: "obj-tools" }, [query, placeSelect, state.objectFilter === "has" ? null : el("label", { class: "obj-walls" }, [walls, "창문·유리벽도 보기"])])
    );

    const groups = [...places, { map: "", label: places.length ? "맵에 없는 아이디" : "사물" }].map((p) => {
      const rows = shown.filter((r) => (r.places.length ? (state.objectPlace || r.places[0].map) === p.map : p.map === "")).sort((a, b) => Number(!a.o) - Number(!b.o) || a.id.localeCompare(b.id));
      return rows.length ? el("div", { class: "obj-group" }, [el("h3", { class: "obj-place", text: p.label }), ...rows.map(renderObjectRow)]) : null;
    }).filter(Boolean);
    const empty = el("div", { class: "empty-state", text: "찾는 사물이 없어요. ‘모두’를 누르면 대사가 없는 사물도 찾아요." });
    // 한글을 적는 동안 화면을 다시 그리지 않도록, 찾기는 줄을 감추기만 해요
    const applyQuery = () => {
      const q = state.objectQuery.trim().toLowerCase();
      let found = 0;
      for (const g of groups) {
        let any = false;
        for (const r of $$(".obj-row", g)) {
          const match = !q || r.dataset.text.includes(q);
          r.hidden = !match;
          any = any || match;
          if (match) found++;
        }
        g.hidden = !any;
      }
      empty.hidden = found > 0;
    };
    query.addEventListener("input", () => {
      state.objectQuery = query.value;
      applyQuery();
    });
    applyQuery();
    frag.appendChild(el("div", { class: "obj-list" }, [...groups, empty]));
    return frag;
  }

  // 이 사물에서 찍는 사진: 사물 id가 같은 것, 그리고 시간대 상태가 따로 가리키는 것
  function shotsForObject(obj) {
    const shots = (state.data.photo_shots || { shots: [] }).shots;
    const ids = new Set(obj.phase_states.map((s) => s.photo_shot_id).filter(Boolean));
    return shots.filter((sh) => sh.object_id === obj.id || ids.has(sh.object_id));
  }

  // 장면이 끝나면 바로 찍는 사진
  function shotsForScene(cs) {
    return cs.photo_shot_id ? (state.data.photo_shots || { shots: [] }).shots.filter((sh) => sh.object_id === cs.photo_shot_id) : [];
  }

  function renderPhotoShotBlock(sh, showWhich) {
    const file = state.data.photo_shots.file;
    const clue = state.data.clues.find((c) => sh.clue_path && `res://${c.file}` === sh.clue_path || c.file === sh.clue_path);
    const title = clue ? clue.display_name : sh.object_id;
    const lastIdx = sh.stages.length - 1;
    return el("div", { class: "sub-block" }, [
      el("div", { class: "sub-block-title" }, [
        el("span", { class: "tag tag-photo", text: "📷 사진 찍기" }),
        showWhich || clue ? el("span", { style: "font-size:11px; color:var(--ink-muted);", text: title }) : null,
      ]),
      ...sh.stages.flatMap((st, idx) => [
        createTextField({
          file,
          section: st.sub_id,
          prop: "label",
          label: sh.stages.length > 1 ? `${idx + 1}단계 이름` : "찍을 때 화면에 뜨는 이름",
          original: st.label,
          multiline: false,
          limit: LIMITS.short,
        }),
        idx < lastIdx
          ? createTextField({
              file,
              section: st.sub_id,
              prop: "pass_line",
              label: `${idx + 1}단계를 넘겼을 때`,
              original: st.pass_line,
              multiline: false,
            })
          : null,
      ]),
      createTextField({
        file,
        section: sh.sub_id,
        prop: "success_line",
        label: "잘 찍었을 때 (비우면 '획득 · 촬영 문구'의 공통 문구)",
        original: sh.success_line,
        multiline: true,
      }),
      createArrayField({
        file,
        section: sh.sub_id,
        prop: "monologue_lines",
        label: "찍고 나서 기자 혼잣말 (비우면 없음)",
        original: sh.monologue_lines,
        shake: sh.monologue_lines_shake,
            ids: sh.monologue_lines_ids || [],
            idPrefix: `${sh.sub_id}-l`,
      }),
    ]);
  }

  function renderAcquireTexts() {
    const frag = document.createDocumentFragment();
    frag.appendChild(
      el("p", {
        class: "section-desc",
        text: "증거를 얻을 때마다 공통으로 나오는 문구와 소지품 화면의 문구예요. 증거 이름과 설명은 '증거·인물'에서, 사물마다 다른 대사와 사진 혼잣말은 각 층의 사물 카드에서 고쳐요.",
      })
    );
    const groups = new Map();
    for (const t of state.data.acquire_texts || []) {
      if (!matchesSearch(t.value, t.label, t.prop)) continue;
      if (!groups.has(t.group)) groups.set(t.group, []);
      groups.get(t.group).push(t);
    }
    if (groups.size === 0) {
      frag.appendChild(el("div", { class: "empty-state", text: "고칠 문구가 없어요." }));
    }
    for (const [group, items] of groups) {
      frag.appendChild(
        el("div", { class: "card" }, [
          el("div", { class: "card-header" }, [el("h3", { class: "card-title", text: group })]),
          el(
            "div",
            { class: "card-body" },
            items.map((t) =>
              createTextField({
                file: t.file,
                section: t.section,
                prop: t.prop,
                label: `${t.label} (${t.prop})`,
                original: t.value,
                shake: t.shake,
                multiline: t.multiline,
                limit: t.multiline ? LIMITS.dialogue : LIMITS.short,
              })
            )
          ),
        ])
      );
    }
    return frag;
  }

  // 증거마다 짚을 수 있는 대목: 다시 볼 기록의 대목 + 사진 핵심 부분
  function evidencePoints() {
    const out = [];
    const seen = new Set();
    const put = (id, evidence, text) => {
      if (!id || seen.has(id)) return;
      seen.add(id);
      out.push({ id, evidence, text: text || id });
    };
    const rd = state.data.rediscovery;
    for (const pt of (rd && rd.points) || []) {
      put(
        getFieldValue(rd.file, pt.sub_id, "point_id", pt.point_id || ""),
        getFieldValue(rd.file, pt.sub_id, "evidence_id", pt.evidence_id || ""),
        getFieldValue(rd.file, pt.sub_id, "text", pt.text || "")
      );
    }
    for (const ph of state.photoRegionsDraft || []) {
      const clue = state.data.clues.find((c) => c.id === ph.clue_id);
      const photoName = clue ? clue.display_name : "";
      for (const reg of ph.regions || []) {
        const id = reg.region_id && reg.region_id.includes("__") ? reg.region_id : `${ph.clue_id}__${reg.region_id}`;
        const name = String(reg.crop_name || reg.memo_text || "");
        put(id, ph.clue_id, (photoName && name.startsWith(photoName) ? name.slice(photoName.length).replace(/^[\s—\-:·]+/, "") : name) || name);
      }
    }
    return out;
  }

  // 확대 증거면 원본 사진의 id, 아니면 그대로
  function basePhotoOf(clueId) {
    if (!clueId) return "";
    for (const [photo, crops] of getCropEvidenceByPhoto()) if (crops.some((cr) => cr.id === clueId)) return photo;
    return clueId;
  }

  // 태도 조건: 게임은 진술의 값과 공통 기준 중 큰 쪽부터 말하지 않는다
  function withholdText(level) {
    const att = state.data.interviews.attitude_tuning;
    const lv = Math.max(level, att.withhold_level || 0);
    const style = (att.levels || [])[lv - 1];
    const name = style ? style.level_name : `${lv}단계`;
    return `태도가 '${name}'${lv < (att.levels || []).length ? "부터는" : "이면"} 말 안 함`;
  }

  function withholdOptions(current) {
    const att = state.data.interviews.attitude_tuning;
    const opts = [{ value: 0, label: "태도와 상관없이 말함" }];
    for (let lv = att.withhold_level || 1; lv <= (att.levels || []).length; lv++) opts.push({ value: lv, label: withholdText(lv) });
    if (!opts.some((o) => o.value === current)) opts.push({ value: current, label: withholdText(current) });
    return opts;
  }

  function renderInterviewsTab() {
    const iv = state.data.interviews;
    const frag = document.createDocumentFragment();
    frag.appendChild(
      el("div", { class: "section-header" }, [
        el("div", {}, [
          el("h2", { text: interviewTitle(state.interviewSubTab) }),
          el("p", { class: "section-desc", text: "형사의 진술, 증거를 내밀었을 때의 반응, 기자의 질문을 고치는 곳이에요. 카드는 왼쪽에서 오른쪽으로 진행돼요." }),
        ]),
        state.interviewSubTab !== "attitude" ? createViewModeSwitcher() : null,
      ])
    );

    // 면담 회차는 왼쪽 메뉴에서 고른다. 여기에는 형사 면담에 딸린 화면만 둔다.
    const mainIdx = 0;
    const isMain = state.interviewSubTab === "attitude" || state.interviewSubTab === mainIdx;
    const pills = isMain
      ? [
          [mainIdx, "면담 대사"],
          ["attitude", "강한 경계 추궁"],
        ]
      : [];
    if (pills.length) frag.appendChild(
      el(
        "div",
        { class: "pill-bar" },
        pills.map(([id, text]) =>
          el("button", {
            class: `pill${state.interviewSubTab === id ? " active" : ""}`,
            text,
            onClick: () => {
              state.interviewSubTab = id;
              renderWorkspace();
            },
          })
        )
      )
    );

    if (state.interviewSubTab === "attitude") {
      const att = iv.attitude_tuning;
      frag.appendChild(
        el("div", { class: "card" }, [
          el("div", { class: "card-header" }, [
            el("h3", { class: "card-title", text: "형사가 강하게 경계할 때(5단계) 추궁하는 말" }),
          ]),
          el("div", { class: "card-body" }, [
            createTextField({
              file: att.file,
              section: "__resource__",
              prop: "accusation_line",
              label: "추궁하는 말 (accusation_line)",
              original: att.accusation_line,
              shake: att.accusation_line_shake,
              multiline: true,
            }),
          ]),
        ])
      );
      return frag;
    }

    const sess = iv.sessions[state.interviewSubTab] || iv.sessions[0];
    if (!sess) return frag;

    const allEvOpts = getAllEvidenceOptions({ includeCrops: true });

    function renderSuspectScoreSummary() {
      const suspectMap = new Map(getSuspectOptions().map((o) => [o.id, o.name]));
      const totals = new Map();
      const ensure = (pid) => {
        if (!totals.has(pid)) totals.set(pid, { id: pid, init: 0, plus: 0, minus: 0 });
        return totals.get(pid);
      };
      const initScores = normalizeScoreDict(
        getFieldValue(sess.file, "__resource__", "initial_suspect_scores", sess.initial_suspect_scores || {})
      );
      for (const [pid, val] of Object.entries(initScores)) {
        ensure(pid).init += val;
      }
      const addScores = (subId, orig) => {
        const sc = normalizeScoreDict(getFieldValue(sess.file, subId, "suspect_scores", orig || {}));
        for (const [pid, val] of Object.entries(sc)) {
          const row = ensure(pid);
          if (val > 0) row.plus += val;
          else row.minus += val;
        }
      };
      for (const st of sess.statements || []) {
        for (const c of st.challenges || []) {
          addScores(c.sub_id, c.suspect_scores);
          // 선택지 보기 / 꼬리 질문 보기별 점수
          for (const q of c.quiz_options || []) addScores(q.sub_id, q.suspect_scores);
          if (c.follow_up) addScores(c.follow_up.sub_id, c.follow_up.suspect_scores);
          for (const w of (c.follow_up && c.follow_up.witnesses) || []) addScores(w.sub_id, w.suspect_scores);
        }
      }
      for (const ch of sess.choices || []) {
        const sc = normalizeScoreDict(getFieldValue(sess.file, ch.sub_id, "suspect_scores", ch.suspect_scores || {}));
        for (const [pid, val] of Object.entries(sc)) {
          const row = ensure(pid);
          if (val > 0) row.plus += val;
          else row.minus += val;
        }
      }

      const rows = Array.from(totals.values())
        .map((r) => ({ ...r, net: r.init + r.plus + r.minus, name: suspectMap.get(r.id) || r.id }))
        .sort((a, b) => b.net - a.net || b.plus - a.plus || a.name.localeCompare(b.name, "ko"));

      let leaderId = "";
      let statusBadgeText = "점수 없음 (내민 증거 개수로 판정)";
      let statusTagClass = "tag";
      if (rows.length > 0) {
        const top = rows[0];
        const tied = rows.filter((r) => r.net === top.net).length > 1;
        if (top.net <= 0) {
          statusBadgeText = "모두 0점 이하 → 범인을 못 정함";
          statusTagClass = "tag tag-warn";
        } else if (tied) {
          statusBadgeText = `최고점 동점(${top.net}점) → 범인을 못 정함`;
          statusTagClass = "tag tag-warn";
        } else {
          leaderId = top.id;
          statusBadgeText = `모두 맞히면 1위: ${top.name} (+${top.net}점)`;
          statusTagClass = "tag tag-person";
        }
      }

      return el("div", { class: "score-summary-card" }, [
        el("div", { class: "score-summary-header" }, [
          el("span", { class: "score-summary-title", text: "📊 용의자별 의심 점수 (모두 맞혔을 때의 합계)" }),
          el("span", { class: statusTagClass, text: statusBadgeText }),
        ]),
        rows.length === 0
          ? el("div", { class: "score-empty-note", text: "아직 의심 점수가 없어요. 진술의 반박이나 기자 질문에 점수를 넣으면 점수로 범인을 지목해요." })
          : el(
              "div",
              { class: "score-summary-chips" },
              rows.map((r) => {
                const parts = [];
                if (r.init !== 0) parts.push(`초기 ${r.init > 0 ? `+${r.init}` : r.init}`);
                if (r.plus > 0) parts.push(`+${r.plus}`);
                if (r.minus < 0) parts.push(`${r.minus}`);
                const netStr = r.net > 0 ? `+${r.net}` : String(r.net);
                return el("div", { class: `score-chip${r.id === leaderId ? " is-leader" : ""}` }, [
                  el("span", { text: r.name }),
                  el("span", { class: `score-chip-net ${r.net > 0 ? "pos" : r.net < 0 ? "neg" : ""}`, text: `${netStr}점` }),
                  parts.length > 0 ? el("span", { class: "score-chip-detail", text: `(${parts.join(" / ")})` }) : null,
                ]);
              })
            ),
      ]);
    }

    frag.appendChild(renderSuspectScoreSummary());

    frag.appendChild(
      el("div", { style: "display:flex; flex-wrap:wrap; align-items:center; gap:8px; margin-bottom:14px;" }, [
        el("button", {
          class: "btn btn-primary btn-sm",
          text: "+ 형사 진술 추가",
          onClick: () => {
            const stId = nextVisibleStatementId();
            const subId = uniqueSubId("Statement", stId, sess.statements.map((x) => x.sub_id));
            const newSt = {
              sub_id: subId,
              id: stId,
              line: "",
              is_hidden: false,
              ask_again_line: "",
              has_ask_again_line: false,
              skip_answer: "",
              has_skip_answer: false,
              blocks_advance_line: "",
              has_blocks_advance_line: false,
              challenges: [],
            };
            sess.statements.push(newSt);
            pushStructuralOp({
              op: "add_interview_statement",
              file: sess.file,
              sub_id: subId,
              st_id: stId,
              line: "",
              is_hidden: false,
            });
            openNewStatement(newSt);
            showToast(`새 진술 ${stId}를 흐름의 오른쪽 끝에 넣었어요.`, "ok");
          },
        }),
        el("button", {
          class: "btn btn-ghost btn-sm",
          text: "+ 기자 질문 추가",
          onClick: () => {
            const chId = nextChoiceId("");
            const subId = uniqueSubId("Choice", chId, sess.choices.map((x) => x.sub_id));
            const newChoice = {
              sub_id: subId,
              id: chId,
              question: "",
              answer_line: "",
              available_after_statement_id: "",
              reveal_statement_id: "",
              suspect_scores: {},
            };
            sess.choices.push(newChoice);
            pushStructuralOp({
              op: "add_interview_choice",
              file: sess.file,
              sub_id: subId,
              ch_id: chId,
              question: "",
              answer_line: "",
            });
            state.selectedInterviewNode = { sessionIdx: state.interviewSubTab, type: "choice", subId };
            state.flashNodeSub = subId;
            openNewRow([], subId, "question");
            showToast("새 기자 질문을 만들었어요. '이 질문이 붙을 진술'을 골라 주세요.", "ok");
          },
        }),
      ])
    );

    const commonMatches = matchesSearch(sess.wrong_reaction_line, sess.already_resolved_line, sess.closing_line, "공통", "마무리");
    // 형사의 태도마다 다른 말. 태도별 글이 비어 있으면 게임은 이 면담의 말을 쓴다.
    function renderAttitudeLines(levelProp, sessionProp, title) {
      const att = iv.attitude_tuning;
      const own = [];
      const rows = [];
      for (const lv of att.levels || []) {
        if (!lv[levelProp] && !getFieldValue(att.file, lv.sub_id, levelProp, lv[levelProp])) {
          own.push(lv.level_name);
          rows.push(null);
          continue;
        }
        rows.push(
          createTextField({ file: att.file, section: lv.sub_id, prop: levelProp, label: lv.level_name, original: lv[levelProp], shake: lv[`${levelProp}_shake`] })
        );
      }
      const sessionField = createTextField({
        file: sess.file,
        section: "__resource__",
        prop: sessionProp,
        label: own.length ? `${own.join(" · ")} — 이 면담에서만 쓰는 말` : "태도별 말이 없을 때 — 이 면담에서만 쓰는 말",
        original: sess[sessionProp],
        shake: sess[`${sessionProp}_shake`],
      });
      const at = rows.indexOf(null);
      if (at >= 0) rows[at] = sessionField;
      else rows.push(sessionField);
      return createFoldSection({
        key: `iv:${sess.file}:common:${levelProp}`,
        title,
        summary: "형사의 태도마다 다른 말",
        children: [
          el("div", { class: "fold-hint", text: own.length ? `'${own.join(" · ")}' 말고는 모든 면담이 함께 써요. 여기서 고치면 다른 면담도 바뀌어요.` : "모든 면담이 함께 써요. 여기서 고치면 다른 면담도 바뀌어요." }),
          ...rows.filter(Boolean),
        ],
      });
    }

    function renderCommonLinesCard() {
      return el("div", { class: "card" }, [
        el("div", { class: "card-header" }, [
          el("h3", { class: "card-title", text: `${sess.title} — 공통 대사 · 시작 점수` }),
        ]),
        el("div", { class: "card-body" }, [
          createTextField({
            file: sess.file,
            section: "__resource__",
            prop: "wrong_point_line",
            label: "증거는 맞고 대목이 틀렸을 때 (wrong_point_line)",
            original: sess.wrong_point_line || "",
            shake: sess.wrong_point_line_shake,
          }),
          createTextField({
            file: sess.file,
            section: "__resource__",
            prop: "closing_line",
            label: "면담을 끝낼 때 (closing_line)",
            original: sess.closing_line,
            shake: sess.closing_line_shake,
          }),
          createSuspectScoreField({
            file: sess.file,
            section: "__resource__",
            prop: "initial_suspect_scores",
            label: "시작할 때의 의심 점수 (initial_suspect_scores, 비우면 모두 0점)",
            original: sess.initial_suspect_scores || {},
            emptyText: "시작 점수 없음 (모두 0점)",
          }),
          createNumberField({
            file: sess.file,
            section: "__resource__",
            prop: "near_miss_allowance",
            label: "증거는 맞고 대목이 틀렸을 때 봐주는 횟수 (near_miss_allowance)",
            original: sess.near_miss_allowance || 0,
            min: 0,
            max: 10,
          }),
          renderAttitudeLines("wrong_line", "wrong_reaction_line", "틀린 증거를 냈을 때"),
          renderAttitudeLines("repeat_line", "already_resolved_line", "이미 낸 증거를 또 냈을 때"),
        ]),
      ]);
    }

    const afterStmtOptions = [
      { value: "", label: "(진술에 안 붙은 질문)" },
      ...sess.statements.map((s) => ({ value: s.id, label: `진술 ${s.id} — ${(s.line || "").slice(0, 26)}` })),
    ];

    const stmtById = new Map(sess.statements.map((s) => [s.id, s]));

    // Group reporter choices under their parent statement (available_after_statement_id)
    const choicesByStmtId = new Map();
    const unattachedChoices = [];
    for (const ch of sess.choices || []) {
      const afterId = getFieldValue(sess.file, ch.sub_id, "available_after_statement_id", ch.available_after_statement_id || "");
      if (afterId && stmtById.has(afterId)) {
        if (!choicesByStmtId.has(afterId)) choicesByStmtId.set(afterId, []);
        choicesByStmtId.get(afterId).push(ch);
      } else {
        unattachedChoices.push(ch);
      }
    }

    // 반박은 진술을 둘까지 열어요: 함께 열리는 진술(also_reveal_statement_id)과 reveal_statement_id. 기자 질문은 하나예요.
    // 플레이어가 답하는 순서대로 돌려줘요.
    const REVEAL_PROPS = ["also_reveal_statement_id", "reveal_statement_id"];
    const revealIds = (src) => REVEAL_PROPS.map((prop) => getFieldValue(sess.file, src.sub_id, prop, src[prop] || "")).filter(Boolean);

    // Find which hidden statements are already linked as children of a challenge or attached choice
    const linkedHiddenIds = new Set();
    for (const s of sess.statements) {
      for (const src of [...s.challenges, ...(choicesByStmtId.get(s.id) || [])]) {
        for (const revId of revealIds(src)) {
          if (!stmtById.has(revId)) continue;
          const target = stmtById.get(revId);
          const targetHidden = Boolean(getFieldValue(sess.file, target.sub_id, "is_hidden", target.is_hidden));
          if (targetHidden) linkedHiddenIds.add(revId);
        }
      }
    }

    function statementOrDescendantMatches(st, seen = new Set()) {
      if (!st || seen.has(st.id)) return false;
      seen.add(st.id);
      const chTexts = st.challenges.flatMap((c) => {
        const base = [c.clue_id, c.reaction_line, c.reveal_info];
        if (c.follow_up) {
          const fu = c.follow_up;
          base.push(fu.prompt_line, fu.witness_option_text, fu.present_option_text, fu.witness_prompt, fu.same_clue_line);
          for (const w of fu.witnesses || []) {
            base.push(w.id, w.text, w.detective_line, ...(w.reporter_lines || []));
          }
        }
        return base;
      });
      const attachedChoices = choicesByStmtId.get(st.id) || [];
      const choiceTexts = attachedChoices.flatMap((c) => [c.id, c.question, c.answer_line]);
      if (matchesSearch(st.id, st.line, st.ask_again_line, st.skip_answer, st.blocks_advance_line, chTexts, choiceTexts)) return true;
      for (const src of [...st.challenges, ...attachedChoices]) {
        for (const revId of revealIds(src)) {
          if (stmtById.has(revId) && statementOrDescendantMatches(stmtById.get(revId), seen)) return true;
        }
      }
      return false;
    }

    // 구조 id 규칙 (게임 데이터와 같음)
    //   진술 s01, s02… · 숨김 진술은 해금한 진술 뒤에 a, b, c (s08 → s08a → s08b)
    //   해금 연결 없는 숨김 진술 x01 · 객관식 보기 s05_q1 · 꼬리 질문 보기 s02_fu_w1
    //   기자 질문 s01_c1 · 객관식 증거 mc_s05 · 묶음 id Statement_s05, Challenge_s05, FollowUp_s05
    function pad2(n) {
      return String(n).padStart(2, "0");
    }
    function nextVisibleStatementId() {
      const used = new Set(sess.statements.map((x) => x.id));
      let n =
        Math.max(
          0,
          ...sess.statements.map((x) => {
            const m = /^s(\d+)$/.exec(x.id);
            return m ? Number(m[1]) : 0;
          })
        ) + 1;
      while (used.has(`s${pad2(n)}`)) n++;
      return `s${pad2(n)}`;
    }
    function nextHiddenStatementId(parentId) {
      const used = new Set(sess.statements.map((x) => x.id));
      if (!parentId) {
        let n = 1;
        while (used.has(`x${pad2(n)}`)) n++;
        return `x${pad2(n)}`;
      }
      const m = /^([a-z]\d+)([a-z]*)$/.exec(parentId);
      const prefix = m ? m[1] + m[2].slice(0, -1) : `${parentId}_`;
      let code = m && m[2] ? m[2].charCodeAt(m[2].length - 1) + 1 : 97;
      while (code <= 122 && used.has(prefix + String.fromCharCode(code))) code++;
      if (code <= 122) return prefix + String.fromCharCode(code);
      let n = 2;
      while (used.has(`${parentId}_${n}`)) n++;
      return `${parentId}_${n}`;
    }
    function uniqueSubId(prefix, id, existingIds) {
      const used = new Set(existingIds);
      let cand = `${prefix}_${id}`;
      for (let n = 2; used.has(cand); n++) cand = `${prefix}_${id}_${n}`;
      return cand;
    }
    function nextOptionId(stId, kind, list) {
      const used = new Set((list || []).map((o) => o.id));
      let n = 1;
      while (used.has(`${stId}_${kind}${n}`)) n++;
      return `${stId}_${kind}${n}`;
    }
    function nextChoiceId(afterStmtId) {
      const base = afterStmtId || "x";
      const used = new Set(sess.choices.map((c) => c.id));
      let n = 1;
      while (used.has(`${base}_c${n}`)) n++;
      return `${base}_c${n}`;
    }

    function insertStatementAfter(afterSt, isHidden = false, parentId = null) {
      const stId = isHidden ? nextHiddenStatementId(parentId) : nextVisibleStatementId();
      const subId = uniqueSubId("Statement", stId, sess.statements.map((x) => x.sub_id));
      const newSt = {
        sub_id: subId,
        id: stId,
        line: "",
        is_hidden: isHidden,
        ask_again_line: "",
        has_ask_again_line: false,
        skip_answer: "",
        has_skip_answer: false,
        blocks_advance_line: "",
        has_blocks_advance_line: false,
        challenges: [],
      };
      if (afterSt) {
        const idx = sess.statements.indexOf(afterSt);
        if (idx >= 0) sess.statements.splice(idx + 1, 0, newSt);
        else sess.statements.push(newSt);
      } else {
        sess.statements.push(newSt);
      }
      pushStructuralOp({
        op: "add_interview_statement",
        file: sess.file,
        sub_id: subId,
        st_id: stId,
        line: "",
        is_hidden: isHidden,
        insert_after_sub_id: afterSt ? afterSt.sub_id : null,
      });
      return newSt;
    }

    // 이 진술과 그 아래 매달린 숨김 진술들
    function statementGroup(st, out = []) {
      if (!st || out.includes(st)) return out;
      out.push(st);
      const sources = [
        ...(st.challenges || []),
        ...sess.choices.filter((c) => getFieldValue(sess.file, c.sub_id, "available_after_statement_id", c.available_after_statement_id || "") === st.id),
      ];
      for (const src of sources) {
        for (const revId of revealIds(src)) {
          const child = sess.statements.find((x) => x.id === revId);
          if (child && getFieldValue(sess.file, child.sub_id, "is_hidden", child.is_hidden)) statementGroup(child, out);
        }
      }
      return out;
    }

    // 파일에서 st 바로 뒤에 붙어 있는 딸린 진술까지 (떨어져 있는 숨김 진술은 제자리에 둔다)
    function statementRun(st) {
      const group = statementGroup(st);
      const run = [st];
      for (let i = sess.statements.indexOf(st) + 1; group.includes(sess.statements[i]); i++) run.push(sess.statements[i]);
      return run;
    }

    function topNeighbor(st, dir) {
      const top = sess.statements.filter((x) => !linkedHiddenIds.has(x.id));
      return top[top.indexOf(st) + dir] || null;
    }

    // 흐름에 보이는 한 칸을 옮긴다. 저장 형식은 한 줄씩 옮기는 기록이라 필요한 만큼 나눠 적는다.
    function moveStatement(st, dir) {
      const neighbor = topNeighbor(st, dir);
      if (!neighbor) return;
      const moving = statementRun(st);
      const neighborRun = statementRun(neighbor);
      const wanted = sess.statements.filter((x) => !moving.includes(x));
      const at = dir > 0 ? wanted.indexOf(neighborRun[neighborRun.length - 1]) + 1 : wanted.indexOf(neighbor);
      wanted.splice(at, 0, ...moving);
      const list = sess.statements;
      let first = true;
      wanted.forEach((want, i) => {
        for (let j = list.indexOf(want); j > i; j--) {
          list.splice(j - 1, 2, list[j], list[j - 1]);
          pushStructuralOp({ op: "move_interview_statement", file: sess.file, sub_id: want.sub_id, direction: -1, part_of_move: !first });
          first = false;
        }
      });
      state.flashNodeSub = st.sub_id;
      renderWorkspace();
    }

    function addStatementAfter(st) {
      const created = insertStatementAfter(statementRun(st).pop(), false);
      openNewStatement(created);
      showToast(`${st.id} 바로 다음에 새 진술 ${created.id}를 넣었어요.`, "ok");
    }

    function openNewStatement(created) {
      state.selectedInterviewNode = { sessionIdx: state.interviewSubTab, type: "statement", subId: created.sub_id };
      state.flashNodeSub = created.sub_id;
      state.focusFieldKey = editKey(sess.file, created.sub_id, "line");
      renderWorkspace();
    }

    // 새로 만든 칸은 펼치고 커서를 둔다
    function openNewRow(foldKeys, subId, prop) {
      for (const key of foldKeys) state.uiOpen.set(key, true);
      state.focusFieldKey = editKey(sess.file, subId, prop);
      renderWorkspace();
    }

    const renderedIds = new Set();

    function clearUnlockLinksTo(targetStmtId, exceptSection = null, exceptProp = "reveal_statement_id") {
      if (!targetStmtId) return;
      for (const s of sess.statements) {
        for (const c of s.challenges || []) {
          for (const prop of REVEAL_PROPS) {
            if (c.sub_id === exceptSection && prop === exceptProp) continue;
            const cur = getFieldValue(sess.file, c.sub_id, prop, c[prop] || "");
            if (cur === targetStmtId) {
              setFieldValue(sess.file, c.sub_id, prop, "", c[prop] || "", "string_name", "PackedStringArray", { delete_if_empty: prop === "also_reveal_statement_id" });
            }
          }
        }
      }
      for (const c of sess.choices || []) {
        if (c.sub_id === exceptSection) continue;
        const cur = getFieldValue(sess.file, c.sub_id, "reveal_statement_id", c.reveal_statement_id || "");
        if (cur === targetStmtId) {
          setFieldValue(sess.file, c.sub_id, "reveal_statement_id", "", c.reveal_statement_id || "", "string_name");
        }
      }
    }

    function findUnlockSourceKey(targetStmtId) {
      if (!targetStmtId) return "";
      for (const s of sess.statements) {
        for (const c of s.challenges || []) {
          if (getFieldValue(sess.file, c.sub_id, "reveal_statement_id", c.reveal_statement_id || "") === targetStmtId) return `ch:${c.sub_id}`;
          if (getFieldValue(sess.file, c.sub_id, "also_reveal_statement_id", c.also_reveal_statement_id || "") === targetStmtId) return `also:${c.sub_id}`;
        }
      }
      for (const c of sess.choices || []) {
        const cur = getFieldValue(sess.file, c.sub_id, "reveal_statement_id", c.reveal_statement_id || "");
        if (cur === targetStmtId) return `choice:${c.sub_id}`;
      }
      return "";
    }

    function collectDescendantIds(rootSt, out = new Set()) {
      if (!rootSt || out.has(rootSt.id)) return out;
      out.add(rootSt.id);
      for (const c of rootSt.challenges || []) {
        for (const revId of revealIds(c)) {
          if (stmtById.has(revId)) collectDescendantIds(stmtById.get(revId), out);
        }
      }
      return out;
    }

    function linkUnlockSource(sourceKey, targetStmt) {
      if (!targetStmt) return;
      clearUnlockLinksTo(targetStmt.id);
      if (!sourceKey) return;
      if (sourceKey.startsWith("ch:") || sourceKey.startsWith("also:")) {
        const chSubId = sourceKey.slice(sourceKey.indexOf(":") + 1);
        const prop = sourceKey.startsWith("also:") ? "also_reveal_statement_id" : "reveal_statement_id";
        for (const s of sess.statements) {
          const found = (s.challenges || []).find((c) => c.sub_id === chSubId);
          if (found) {
            setFieldValue(sess.file, found.sub_id, prop, targetStmt.id, found[prop] || "", "string_name");
            break;
          }
        }
      } else if (sourceKey.startsWith("choice:")) {
        const cSubId = sourceKey.slice(7);
        const found = (sess.choices || []).find((c) => c.sub_id === cSubId);
        if (found) {
          setFieldValue(sess.file, found.sub_id, "reveal_statement_id", targetStmt.id, found.reveal_statement_id || "", "string_name");
        }
      }
      const isCurrentlyHidden = Boolean(getFieldValue(sess.file, targetStmt.sub_id, "is_hidden", targetStmt.is_hidden));
      if (!isCurrentlyHidden) {
        setFieldValue(sess.file, targetStmt.sub_id, "is_hidden", true, targetStmt.is_hidden, "bool");
      }
    }

    const suspectNames = new Map(getSuspectOptions().map((o) => [o.id, o.name]));
    const scoreText = (obj) =>
      Object.entries(normalizeScoreDict(obj || {}))
        .map(([pid, v]) => `${suspectNames.get(pid) || pid} ${v > 0 ? `+${v}` : v}`)
        .join(", ");
    const shortText = (t, n = 28) => {
      const v = String(t || "").replace(/\s+/g, " ").trim();
      return v.length > n ? `${v.slice(0, n)}…` : v;
    };

    // 해금 대상 목록: 고르면 무슨 일이 생기는지 이름에 적어 둠
    function describeUnlockSource(key) {
      if (!key) return "";
      if (key.startsWith("ch:") || key.startsWith("also:")) {
        const sub = key.slice(key.indexOf(":") + 1);
        const owner = sess.statements.find((x) => (x.challenges || []).some((c) => c.sub_id === sub));
        return owner ? `진술 ${owner.id} 반박` : "다른 반박";
      }
      const c = (sess.choices || []).find((x) => x.sub_id === key.slice(7));
      return c ? `기자 질문 ${c.id}` : "다른 질문";
    }
    function revealOptionsFor(sourceSubId, ownerStatementId) {
      const ownKeys = [`ch:${sourceSubId}`, `also:${sourceSubId}`, `choice:${sourceSubId}`];
      const hiddenOpts = [];
      const visibleOpts = [];
      for (const s of sess.statements) {
        if (s.id === ownerStatementId) continue;
        const line = shortText(getFieldValue(sess.file, s.sub_id, "line", s.line) || "(대사 비어 있음)", 22);
        const hidden = Boolean(getFieldValue(sess.file, s.sub_id, "is_hidden", s.is_hidden));
        if (hidden) {
          const src = findUnlockSourceKey(s.id);
          const note = ownKeys.includes(src) || !src ? "" : ` (지금은 ${describeUnlockSource(src)}에서 열림)`;
          hiddenOpts.push({ value: s.id, label: `${s.id} — ${line}${note}`, group: "숨김 진술" });
        } else {
          visibleOpts.push({ value: s.id, label: `${s.id} — ${line}`, group: "보이는 진술 (고르면 숨김으로 바뀌어요)" });
        }
      }
      return [{ value: "", label: "여는 진술 없음" }, ...hiddenOpts, ...visibleOpts];
    }

    // 숨김 진술을 새로 만들어 반박/질문에 연결하고, 설정창과 노드 화면을 그쪽으로 옮김
    function createLinkedHiddenStatement(afterSt, sourceSubId, sourceOriginal, label) {
      const child = insertStatementAfter(afterSt, true, afterSt.id);
      setFieldValue(sess.file, sourceSubId, "reveal_statement_id", child.id, sourceOriginal || "", "string_name");
      openNewStatement(child);
      showToast(`숨김 진술 ${child.id}를 만들었어요. ${label}에 성공하면 나타나며, 흐름 화면에서 ${afterSt.id} 아래에 매달려 있어요.`, "ok");
    }

    function renderStatementCard(st, depth = 0, parentInfo = null, opts = {}) {
      const includeNestedChildren = opts.includeNestedChildren !== false;
      if (!st || (includeNestedChildren && renderedIds.has(st.id))) return null;
      if (includeNestedChildren) renderedIds.add(st.id);

      const curHidden = Boolean(getFieldValue(sess.file, st.sub_id, "is_hidden", st.is_hidden));
      const hiddenCheckbox = el("input", { type: "checkbox", checked: curHidden });
      hiddenCheckbox.addEventListener("change", () => {
        setFieldValue(sess.file, st.sub_id, "is_hidden", hiddenCheckbox.checked, st.is_hidden, "bool");
        if (!hiddenCheckbox.checked) {
          clearUnlockLinksTo(st.id);
        }
        renderWorkspace();
      });

      const curBlocksAdvance = Boolean(
        getFieldValue(sess.file, st.sub_id, "blocks_advance_until_resolved", Boolean(st.blocks_advance_until_resolved))
      );
      const blocksCheckbox = el("input", { type: "checkbox", checked: curBlocksAdvance });
      blocksCheckbox.addEventListener("change", () => {
        setFieldValue(
          sess.file,
          st.sub_id,
          "blocks_advance_until_resolved",
          blocksCheckbox.checked,
          Boolean(st.blocks_advance_until_resolved),
          "bool"
        );
        renderWorkspace();
      });

      let unlockSourceRow = null;
      if (curHidden) {
        const curSrcKey = findUnlockSourceKey(st.id);
        const blockedIds = collectDescendantIds(st);
        const srcCatalog = getEvidenceCatalog({ includeCrops: true });
        const srcOpts = [{ value: "", label: "(여는 조건 없음 — 아직 연결 안 됨)" }];
        for (const s of sess.statements) {
          if (blockedIds.has(s.id)) continue;
          for (const c of s.challenges || []) {
            const cClue = getFieldValue(sess.file, c.sub_id, "clue_id", c.clue_id || "");
            const cIsQuiz = Boolean(c.is_quiz || (c.quiz_options && c.quiz_options.length > 0));
            const cEv = cIsQuiz ? null : describeEvidenceId(cClue, srcCatalog);
            const how = cIsQuiz ? "객관식" : cEv ? cEv.name : "증거 안 정함";
            srcOpts.push({ value: `ch:${c.sub_id}`, label: `${s.id} 반박 성공 (${how})` });
            srcOpts.push({ value: `also:${c.sub_id}`, label: `${s.id} 반박 성공 — 함께 열림 (${how})` });
          }
        }
        for (const c of sess.choices || []) {
          const qText = shortText(getFieldValue(sess.file, c.sub_id, "question", c.question) || "비어 있음", 24);
          srcOpts.push({ value: `choice:${c.sub_id}`, label: `기자 질문: ${qText}` });
        }
        const srcSel = el(
          "select",
          { class: "field-input" },
          srcOpts.map((o) => el("option", { value: o.value, text: o.label, selected: o.value === curSrcKey }))
        );
        srcSel.addEventListener("change", () => {
          linkUnlockSource(srcSel.value, st);
          renderWorkspace();
        });
        unlockSourceRow = el("div", { class: "field-row", style: "background:#fdf6e9; padding:8px 10px; border-radius:8px; border:1px solid #ead8b8;" }, [
          el("div", { class: "field-label-bar" }, [
            el("span", { class: "field-label", text: "🔑 이 숨김 진술이 열리는 조건 (여는 쪽 카드도 함께 바뀜)" }),
          ]),
          srcSel,
        ]);
      }

      const invData = state.data.court && state.data.court.investigation;
      let secretCheckboxWrap = null;
      if (invData) {
        const origSecrets = Array.isArray(invData.secret_statement_ids) ? invData.secret_statement_ids : [];
        const curSecrets = getFieldValue(state.data.court.file, invData.sub_id, "secret_statement_ids", origSecrets);
        const isSecret = curSecrets.includes(st.id);
        const secCb = el("input", { type: "checkbox", checked: isSecret });
        secCb.addEventListener("change", () => {
          const latest = [...getFieldValue(state.data.court.file, invData.sub_id, "secret_statement_ids", origSecrets)];
          const next = secCb.checked
            ? (latest.includes(st.id) ? latest : [...latest, st.id])
            : latest.filter((x) => x !== st.id);
          setFieldValue(state.data.court.file, invData.sub_id, "secret_statement_ids", next, origSecrets, "string_name_array");
          renderWorkspace();
        });
        secretCheckboxWrap = el("label", { class: "checkbox-row", style: "font-size:12px; color:var(--ink-soft);" }, [
          secCb,
          el("span", { text: "⭐ 비밀 진술 (secret_statement_ids)" }),
        ]);
      }

      const allOptionSubIds = () =>
        sess.statements.flatMap((s) =>
          (s.challenges || []).flatMap((c) => [
            ...((c.quiz_options || []).map((q) => q.sub_id)),
            ...((c.follow_up && c.follow_up.witnesses ? c.follow_up.witnesses : []).map((w) => w.sub_id)),
          ])
        );
      const allFollowUpSubIds = () =>
        sess.statements.flatMap((s) => (s.challenges || []).filter((c) => c.follow_up).map((c) => c.follow_up.sub_id));

      const ch = st.challenges && st.challenges.length > 0 ? st.challenges[0] : null;
      const isQuiz = Boolean(ch && (ch.is_quiz || (ch.quiz_options && ch.quiz_options.length > 0)));
      const resolveMode = !ch ? "none" : isQuiz ? "quiz" : "evidence";

      const resolveSel = el("select", { class: "field-input", style: "max-width:260px;" }, [
        el("option", { value: "none", text: "없음 (듣기만 하는 진술)", selected: resolveMode === "none" }),
        el("option", { value: "evidence", text: "🗂 증거 제시", selected: resolveMode === "evidence" }),
        el("option", { value: "quiz", text: "📝 객관식으로 답하기", selected: resolveMode === "quiz" }),
      ]);
      resolveSel.addEventListener("change", () => {
        const nextMode = resolveSel.value;
        if (nextMode === resolveMode) return;
        if (nextMode === "none") {
          if (ch && !confirm("반박 방법을 '없음'으로 바꾸면 이 진술의 반박과 꼬리 질문이 지워져요. 계속할까요?")) {
            resolveSel.value = resolveMode;
            return;
          }
          armUndo("반박을 지웠어요.");
          for (const rem of [...(st.challenges || [])]) {
            pushStructuralOp({
              op: "remove_interview_challenge",
              file: sess.file,
              statement_sub_id: st.sub_id,
              sub_id: rem.sub_id,
            });
          }
          st.challenges = [];
          renderWorkspace();
          return;
        }
        if (!ch) {
          const allChIds = sess.statements.flatMap((s) => s.challenges.map((c) => c.sub_id));
          const subId = uniqueSubId("Challenge", st.id, allChIds);
          if (nextMode === "evidence") {
            const evId = ""; // 직접 고르기 전에는 저장을 막는다
            const newCh = {
              sub_id: subId,
              clue_id: evId,
              reaction_line: "",
              reveal_statement_id: "",
              reveal_info: "",
              suspect_scores: {},
              follow_up: null,
              quiz_prompt: "",
              quiz_options: [],
              is_quiz: false,
            };
            st.challenges = [newCh];
            pushStructuralOp({
              op: "add_interview_challenge",
              file: sess.file,
              statement_sub_id: st.sub_id,
              sub_id: subId,
              clue_id: evId,
              reaction_line: "",
              reveal_info: "",
            });
          } else {
            const usedMc = sess.statements.flatMap((s) => s.challenges.map((c) => c.clue_id));
            const mcId = usedMc.includes(`mc_${st.id}`) ? uniqueSubId("mc", st.id, usedMc) : `mc_${st.id}`;
            const usedOpts = allOptionSubIds();
            const opt1Sub = uniqueSubId("QuizOpt", `${st.id}_q1`, usedOpts);
            usedOpts.push(opt1Sub);
            const opt2Sub = uniqueSubId("QuizOpt", `${st.id}_q2`, usedOpts);
            const starterOpts = [
              { sub_id: opt1Sub, id: `${st.id}_q1`, text: "정답 선택지", is_correct: true, detective_line: "", reporter_lines: [] },
              { sub_id: opt2Sub, id: `${st.id}_q2`, text: "오답 선택지", is_correct: false, detective_line: "", reporter_lines: [] },
            ];
            const newCh = {
              sub_id: subId,
              clue_id: mcId,
              reaction_line: "",
              reveal_statement_id: "",
              reveal_info: "",
              suspect_scores: {},
              follow_up: null,
              quiz_prompt: "",
              quiz_options: starterOpts,
              is_quiz: true,
            };
            st.challenges = [newCh];
            pushStructuralOp({
              op: "add_interview_challenge",
              file: sess.file,
              statement_sub_id: st.sub_id,
              sub_id: subId,
              clue_id: mcId,
              reaction_line: "",
              reveal_info: "",
              is_quiz: true,
              quiz_prompt: "",
              quiz_options: starterOpts,
            });
          }
          renderWorkspace();
          return;
        }
        // Switching between evidence <-> quiz on existing challenge
        const curClueId = getFieldValue(sess.file, ch.sub_id, "clue_id", ch.clue_id || "");
        if (nextMode === "quiz") {
          const mcId = curClueId && curClueId.startsWith("mc_") ? curClueId : `mc_${st.id}`;
          if (mcId !== curClueId) {
            setFieldValue(sess.file, ch.sub_id, "clue_id", mcId, ch.clue_id || "", "string_name");
            ch.clue_id = mcId;
          }
          ch.is_quiz = true;
          if (!ch.quiz_options || ch.quiz_options.length === 0) {
            ch.quiz_options = [];
            const used = allOptionSubIds();
            const sub1 = uniqueSubId("QuizOpt", `${st.id}_q1`, used);
            used.push(sub1);
            const sub2 = uniqueSubId("QuizOpt", `${st.id}_q2`, used);
            for (const opt of [
              { sub_id: sub1, id: `${st.id}_q1`, text: "정답 선택지", is_correct: true, detective_line: "", reporter_lines: [] },
              { sub_id: sub2, id: `${st.id}_q2`, text: "오답 선택지", is_correct: false, detective_line: "", reporter_lines: [] },
            ]) {
              ch.quiz_options.push(opt);
              pushStructuralOp({
                op: "add_quiz_option",
                file: sess.file,
                challenge_sub_id: ch.sub_id,
                sub_id: opt.sub_id,
                q_id: opt.id,
                text: opt.text,
                is_correct: opt.is_correct,
                detective_line: "",
              });
            }
          }
        } else {
          if (!confirm("객관식 보기를 모두 지우고 '증거 제시'로 바꿀까요?")) {
            resolveSel.value = "quiz";
            return;
          }
          armUndo("객관식 보기를 지웠어요.");
          for (const opt of [...(ch.quiz_options || [])]) {
            pushStructuralOp({
              op: "remove_quiz_option",
              file: sess.file,
              challenge_sub_id: ch.sub_id,
              sub_id: opt.sub_id,
            });
          }
          ch.quiz_options = [];
          ch.is_quiz = false;
          setFieldValue(sess.file, ch.sub_id, "clue_id", "", ch.clue_id || "", "string_name");
        }
        renderWorkspace();
      });

      // 설정창 본문(게임 진행 순서): ① 진술 → ② 반박 → ③ 꼬리 질문 → ④ 반박 성공 시 → ⑤ 기자 질문 → ⑥ 등장 · 진행 조건
      // 반박이 없으면 ③④가 없어서 뒤 번호가 당겨진다
      const fk = (name) => `iv:${sess.file}:${st.sub_id}:${name}`;
      const curLine = getFieldValue(sess.file, st.sub_id, "line", st.line) || "";
      const curSecret = secretCheckboxWrap ? Boolean(secretCheckboxWrap.querySelector("input").checked) : false;
      const curClueId = ch ? getFieldValue(sess.file, ch.sub_id, "clue_id", ch.clue_id || "") : "";
      const curRevId = ch ? getFieldValue(sess.file, ch.sub_id, "reveal_statement_id", ch.reveal_statement_id || "") : "";
      const attachedChoices = choicesByStmtId.get(st.id) || [];
      const sections = [];

      const plainCheck = (input, text, hint = "") =>
        el("label", { class: "check-line" }, [
          input,
          el("span", {}, [el("span", { class: "check-line-text", text }), hint ? el("span", { class: "check-line-hint", text: hint }) : null]),
        ]);

      // 보기 하나(객관식 선택지 / 꼬리 질문 보기)를 한 줄 요약 + 펼쳐서 편집으로 그림
      // isQuiz: 객관식 보기는 고르면 기자의 말로 뜨니 버튼 문구에도 [흔들림·진동] 체크가 있어요
      function renderAnswerOption(opt, { onDelete, kindLabel, isQuiz: quizAnswer = false, hasDefaultWrongLine = true }) {
        const curCorrect = Boolean(getFieldValue(sess.file, opt.sub_id, "is_correct", opt.is_correct));
        const curText = getFieldValue(sess.file, opt.sub_id, "text", opt.text) || opt.id;
        const curRep = (getFieldValue(sess.file, opt.sub_id, "reporter_lines", opt.reporter_lines || []) || []).filter((t) => String(t || "").trim());
        const curDet = getFieldValue(sess.file, opt.sub_id, "detective_line", opt.detective_line || "");
        const sc = scoreText(getFieldValue(sess.file, opt.sub_id, "suspect_scores", opt.suspect_scores || {}));
        const curSuccess = getFieldValue(sess.file, opt.sub_id, "success_line", opt.success_line || "");
        const preview = curCorrect && curSuccess
          ? `형사: “${shortText(curSuccess, 26)}”`
          : curCorrect
          ? curRep.length
            ? `기자: “${shortText(curRep[0], 26)}”${curRep.length > 1 ? ` 외 ${curRep.length - 1}줄` : ""}`
            : "기자 대사 없음"
          : curDet
          ? `형사: “${shortText(curDet, 26)}”`
          : hasDefaultWrongLine
          ? "기본 오답 대사"
          : "받아치는 대사 비어 있음";
        const corrCb = el("input", { type: "checkbox", checked: curCorrect });
        corrCb.addEventListener("change", () => {
          setFieldValue(sess.file, opt.sub_id, "is_correct", corrCb.checked, opt.is_correct, "bool");
          renderWorkspace();
        });
        return createFoldSection({
          key: `opt:${sess.file}:${opt.sub_id}`,
          variant: "row",
          tone: curCorrect ? "ok" : "bad",
          title: [
            el("span", { class: `opt-mark ${curCorrect ? "ok" : "bad"}`, text: curCorrect ? "✓ 정답" : "✗ 오답" }),
            el("span", { class: "fold-title", text: curText }),
          ],
          summary: [preview, sc ? el("span", { class: "fold-score", text: `🎯 ${sc}` }) : null].filter(Boolean),
          children: [
            plainCheck(corrCb, "정답 보기", "정답을 고르면 반박이 통과돼요."),
            createTextField({
              file: sess.file,
              section: opt.sub_id,
              prop: "text",
              label: `${kindLabel} 버튼 문구 (text)`,
              original: opt.text,
              shake: quizAnswer ? Boolean(opt.text_shake) : undefined,
              multiline: false,
              limit: LIMITS.question,
            }),
            curCorrect
              ? createArrayField({
                  file: sess.file,
                  section: opt.sub_id,
                  prop: "reporter_lines",
                  label: "고른 뒤 기자가 덧붙이는 대사 (reporter_lines)",
                  original: opt.reporter_lines || [],
                  shake: opt.reporter_lines_shake || [],
                })
              : null,
            curCorrect
              ? createTextField({
                  file: sess.file,
                  section: opt.sub_id,
                  prop: "success_line",
                  label: "고르면 형사 답변 (success_line, 비워두면 ④ 반박 성공 시 형사 반응)",
                  original: opt.success_line || "",
                  shake: Boolean(opt.success_line_shake),
                  placeholder: "예: 매점 아주머니라… 확인해 보겠소.",
                })
              : createTextField({
                  file: sess.file,
                  section: opt.sub_id,
                  prop: "detective_line",
                  label: hasDefaultWrongLine
                    ? "고르면 형사가 받아치는 대사 (detective_line, 비워두면 기본 오답 대사)"
                    : "고르면 형사가 받아치는 대사 (detective_line)",
                  original: opt.detective_line,
                  shake: Boolean(opt.detective_line_shake),
                }),
            createSuspectScoreField({
              file: sess.file,
              section: opt.sub_id,
              prop: "suspect_scores",
              label: "이 보기를 고르면 의심 점수 (처음 한 번만)",
              original: opt.suspect_scores || {},
            }),
            el("div", { class: "fold-foot" }, [
              el("button", { type: "button", class: "btn btn-danger-ghost btn-sm", text: "이 보기 삭제", onClick: onDelete }),
            ]),
          ],
        });
      }

      // ① 형사 진술
      sections.push(
        createFoldSection({
          key: fk("line"),
          num: "1",
          title: "형사 진술",
          summary: curLine ? `“${shortText(curLine, 48)}”` : "(대사 비어 있음)",
          defaultOpen: true,
          children: [
            createTextField({
              file: sess.file,
              section: st.sub_id,
              prop: "line",
              label: "형사가 하는 말 (line)",
              original: st.line,
              shake: Boolean(st.line_shake),
            }),
            // 증거를 내야 하는 진술(객관식 제외)에만. 이미 적힌 대사는 언제나 보여 줌
            st.has_ask_again_line || askAgainApplies(st)
              ? createTextField({
                  file: sess.file,
                  section: st.sub_id,
                  prop: "ask_again_line",
                  label: "형사가 되묻는 말 (ask_again_line)",
                  original: st.ask_again_line || "",
                  shake: Boolean(st.ask_again_line_shake),
                  placeholder: "예: 그래서 그 시간에 어디 있었소? (비우면 되묻지 않아요)",
                })
              : null,
            st.has_ask_again_line || askAgainApplies(st)
              ? el("div", { class: "fold-hint", text: "기자 질문의 답이 끝났거나 틀린 증거를 냈을 때, 대화 맨 아래에 다시 나와요." })
              : null,
            // 모든 진술에. 적으면 화면을 눌러 넘기는 대신 이 답이 나옴. 객관식이면 보기의 마지막에 나옴
            createTextField({
              file: sess.file,
              section: st.sub_id,
              prop: "skip_answer",
              label: "기자의 넘어가기 답 (skip_answer)",
              original: st.skip_answer || "",
              shake: Boolean(st.skip_answer_shake),
              placeholder: "예: 잘 모르겠습니다. (비우면 화면을 눌러 넘겨요)",
            }),
            el("div", {
              class: "fold-hint",
              text: (st.challenges || []).some((c) => c.is_quiz || (c.quiz_options || []).length > 0)
                ? "객관식에서는 마지막 보기로 나와요. 맞히거나 이 답을 골라야 넘어가고, 틀리면 보기가 다시 나와요. 비우면 맞힐 때까지 못 넘어가요."
                : "적으면 화면을 눌러서는 못 넘어가고 이 답을 골라야 넘어가요. '반박하기 전에는 못 넘어감' 진술은 골라도 형사가 막는 말을 하고 안 넘어가요.",
            }),
          ],
        })
      );

      // ⑥ 등장 · 진행 조건 (맨 끝에 붙임)
      const condParts = [];
      if (curHidden) condParts.push(findUnlockSourceKey(st.id) ? "숨김 (여는 조건 있음)" : "숨김 (여는 조건 없음)");
      if (curBlocksAdvance) condParts.push("반박해야 넘어감");
      if (curSecret) condParts.push("비밀 진술");
      const curWithheld = Number(getFieldValue(sess.file, st.sub_id, "withheld_at_attitude", st.withheld_at_attitude || 0));
      if (curWithheld > 0) condParts.push(withholdText(curWithheld));
      const condSection = (
        createFoldSection({
          key: fk("cond"),
          num: ch ? "6" : "4",
          title: "등장 · 진행 조건",
          summary: condParts.length ? condParts.join(" · ") : "조건 없음 — 순서대로 등장, 자유롭게 넘어감",
          tone: curHidden && !findUnlockSourceKey(st.id) ? "warn" : "",
          children: [
            plainCheck(hiddenCheckbox, "숨김 진술", "처음엔 안 보이고, 다른 반박이나 기자 질문으로 열릴 때 나타나요."),
            unlockSourceRow,
            plainCheck(blocksCheckbox, "반박하기 전에는 다음 진술로 못 넘어감", "이 진술을 반박해야 면담이 계속돼요."),
            curBlocksAdvance || st.has_blocks_advance_line
              ? createTextField({
                  file: sess.file,
                  section: st.sub_id,
                  prop: "blocks_advance_line",
                  label: "넘어가려 할 때 형사가 막는 말 (blocks_advance_line)",
                  original: st.blocks_advance_line || "",
                  shake: Boolean(st.blocks_advance_line_shake),
                  placeholder: "예: 이 부분은 확인하고 넘어가야 할 것 같소.",
                })
              : null,
            secretCheckboxWrap
              ? (() => {
                  const cb = secretCheckboxWrap.querySelector("input");
                  return plainCheck(cb, "⭐ 비밀 진술", "수사 발표 화면의 비밀 진술 목록에 함께 들어가요.");
                })()
              : null,
            createSelectField({
              file: sess.file,
              section: st.sub_id,
              prop: "withheld_at_attitude",
              label: "형사의 태도에 따라 (withheld_at_attitude)",
              original: st.withheld_at_attitude || 0,
              kind: "int",
              options: withholdOptions(curWithheld),
              onAfterChange: () => renderWorkspace(),
            }),
          ],
        })
      );

      // ③ 반박 방법
      const evOpts = allEvOpts.filter((o) => !o.id.startsWith("mc_")).map((o) => ({ value: o.id, label: o.label }));
      if (curClueId && !curClueId.startsWith("mc_") && !evOpts.some((o) => o.value === curClueId)) {
        evOpts.unshift({ value: curClueId, label: `[목록에 없음] ${curClueId}` });
      }
      evOpts.unshift({ value: "", label: "(정답 증거 선택)" });
      const evName = (id) => {
        const o = allEvOpts.find((x) => x.id === id);
        return o
          ? o.label
              .replace(/\s*\([^)]*\)\s*$/, "")
              .replace(" — 사진 전체(확대 증거도 통과)", "")
              .replace(/^\s*↳\s*/, "")
          : id;
      };
      const correctNames = (list) =>
        list
          .filter((o) => Boolean(getFieldValue(sess.file, o.sub_id, "is_correct", o.is_correct)))
          .map((o) => getFieldValue(sess.file, o.sub_id, "text", o.text) || o.id);

      let resolveSummary = "반박 없음 (듣기만 하는 진술)";
      if (ch && !isQuiz) resolveSummary = curClueId ? `증거 제시 — ${shortText(evName(curClueId), 30)}` : "증거 제시 — 정답 증거 안 고름";
      if (ch && isQuiz) {
        const names = correctNames(ch.quiz_options || []);
        resolveSummary = `객관식 ${(ch.quiz_options || []).length}개 — 정답: ${names.length ? names.join(", ") : "없음"}`;
      }

      const resolveChildren = [
        el("div", { class: "field-row" }, [
          el("div", { class: "field-label-bar" }, [el("span", { class: "field-label", text: "플레이어가 이 진술을 반박하는 방법" })]),
          resolveSel,
        ]),
      ];
      const resolveActions = [];
      if (ch && !isQuiz) {
        const cropOpt = allEvOpts.find((o) => o.id === curClueId && o.cropOf);
        const photoHasCrops = allEvOpts.some((o) => o.cropOf && o.cropOf === curClueId);
        const evidenceField = createEvidencePickerField({
          file: sess.file,
          section: ch.sub_id,
          prop: "clue_id",
          label: "정답 증거 (clue_id)",
          original: ch.clue_id || "",
          includeCrops: true,
          placeholder: "정답 증거 고르기 (꼭 골라야 해요)",
          onAfterChange: () => {
            // 다른 증거로 바꾸면 이전 증거의 대목은 비운다
            const next = getFieldValue(sess.file, ch.sub_id, "clue_id", ch.clue_id || "");
            const point = getFieldValue(sess.file, ch.sub_id, "point_id", ch.point_id || "");
            const owner = point ? evidencePoints().find((x) => x.id === point) : null;
            if (owner && owner.evidence !== basePhotoOf(next)) {
              setFieldValue(sess.file, ch.sub_id, "point_id", "", ch.point_id || "", "string_name", "PackedStringArray", { delete_if_empty: true });
              showToast("증거가 바뀌어서 정답 대목을 비웠어요.", "ok");
            }
            const lines = getFieldValue(sess.file, ch.sub_id, "correct_lines", ch.correct_lines || []);
            const known = new Set(recordingLineGroups(next).flatMap((g) => g.lines.map((l) => l.id)));
            if (lines.length && !lines.some((id) => known.has(id))) {
              setFieldValue(sess.file, ch.sub_id, "correct_lines", [], ch.correct_lines || [], "string_array", "PackedStringArray", { delete_if_empty: true });
              showToast("증거가 바뀌어서 정답 대사를 비웠어요.", "ok");
            }
            renderWorkspace();
          },
        });
        evidenceField.dataset.fkey = editKey(sess.file, ch.sub_id, "clue_id");
        resolveChildren.push(evidenceField);
        if (cropOpt || photoHasCrops) {
          resolveChildren.push(
            el("div", {
              class: "fold-hint",
              text: cropOpt ? "이 부분을 확대한 증거를 내야 통과해요. 사진 전체로는 통과하지 않아요." : "사진 전체나 그 사진의 확대 증거, 어느 쪽을 내도 통과해요.",
            })
          );
        }

        // 증거의 대목 짚기 (Story 233)
        const curPointId = getFieldValue(sess.file, ch.sub_id, "point_id", ch.point_id || "");
        const base = basePhotoOf(curClueId);
        const points = evidencePoints();
        const mine = points.filter((x) => x.evidence === base);
        const pointOpts = [{ value: "", label: "안 정함 (증거만 내면 돼요)" }, ...mine.map((x) => ({ value: x.id, label: shortText(x.text, 30) }))];
        if (curPointId && !mine.some((x) => x.id === curPointId)) {
          const other = points.find((x) => x.id === curPointId);
          pointOpts.push({ value: curPointId, label: `⚠ 다른 증거의 대목: ${shortText(other ? other.text : curPointId, 22)}` });
        }
        // 녹음은 대화의 모든 대사에서 정답 대사를 고른다
        const isRecording = recordingLineGroups(curClueId).length > 0;
        if (isRecording) resolveChildren.push(createRecordingLinePicker(sess, ch, curClueId));
        if (mine.length || curPointId) {
          resolveChildren.push(
            createSelectField({
              file: sess.file,
              section: ch.sub_id,
              prop: "point_id",
              label: "증거에서 짚어야 하는 대목 (point_id)",
              original: ch.point_id || "",
              options: pointOpts,
              kind: "string_name",
              onAfterChange: () => renderWorkspace(),
            })
          );
        } else if (curClueId && !isRecording) {
          resolveChildren.push(el("div", { class: "fold-hint", text: "이 증거에는 짚을 대목이 없어서 증거만 내면 돼요. 대목은 '사진 핵심 부분'이나 '다시 볼 기록'에서 만들어요." }));
        }
        // 메모 문구 고르기 (Story 247)
        const memoClue = memoClueOf(sess, ch);
        if (memoClue) {
          resolveChildren.push(
            createAnswerPicker({
              title: "정답 메모 문구 고르기 (correct_phrases) — 여러 개 고를 수 있어요",
              file: sess.file,
              section: ch.sub_id,
              prop: "correct_phrases",
              original: ch.correct_phrases || [],
              model: (chosen) => memoAnswerModel(sess, ch, memoClue, chosen),
            })
          );
        }
      } else if (ch && isQuiz) {
        resolveChildren.push(
          createTextField({
            file: sess.file,
            section: ch.sub_id,
            prop: "quiz_prompt",
            label: "객관식 질문 (quiz_prompt, 비우면 형사 진술 그대로)",
            original: ch.quiz_prompt || "",
            shake: Boolean(ch.quiz_prompt_shake),
            multiline: false,
            placeholder: "예: 이 상황에서 기자로서 어떻게 반박할까?",
          }),
          el("div", { class: "fold-hint", text: `보기 ${(ch.quiz_options || []).length}개 · 진술이 나오면 보기가 바로 떠요.` })
        );
        for (const opt of ch.quiz_options || []) {
          resolveChildren.push(
            renderAnswerOption(opt, {
              kindLabel: "보기",
              isQuiz: true,
              onDelete: () => {
                if (!confirm(`보기 "${opt.text}"를 삭제할까요?`)) return; armUndo("보기를 지웠어요.");
                const idx = ch.quiz_options.indexOf(opt);
                if (idx >= 0) ch.quiz_options.splice(idx, 1);
                pushStructuralOp({ op: "remove_quiz_option", file: sess.file, challenge_sub_id: ch.sub_id, sub_id: opt.sub_id });
                renderWorkspace();
              },
            })
          );
        }
        resolveActions.push(
          el("button", {
            type: "button",
            class: "btn btn-ghost btn-sm",
            text: "+ 보기 추가",
            onClick: () => {
                  const qId = nextOptionId(st.id, "q", ch.quiz_options);
                  const subId = uniqueSubId("QuizOpt", qId, allOptionSubIds());
                  const newOpt = {
                    sub_id: subId,
                    id: qId,
                    text: "새 선택지",
                    is_correct: false,
                    detective_line: "",
                    reporter_lines: [],
                    suspect_scores: {},
                  };
                  if (!ch.quiz_options) ch.quiz_options = [];
                  ch.quiz_options.push(newOpt);
                  pushStructuralOp({
                    op: "add_quiz_option",
                    file: sess.file,
                    challenge_sub_id: ch.sub_id,
                    sub_id: subId,
                    q_id: qId,
                    text: newOpt.text,
                    is_correct: false,
                    detective_line: "",
                  });
                  openNewRow([fk("resolve"), `opt:${sess.file}:${subId}`], subId, "text");
                  showToast("새 보기를 추가했어요.", "ok");
},
          })
        );
      }
      sections.push(
        createFoldSection({
          key: fk("resolve"),
          num: "2",
          title: "반박 방법",
          summary: resolveSummary,
          tone: ch && !isQuiz && !curClueId ? "warn" : "",
          actions: resolveActions,
          children: resolveChildren,
        })
      );

      let followUpSection = null; // 꼬리 질문은 반박 바로 다음
      if (ch) {
        // ③ 꼬리 질문
        if (!ch.follow_up) {
          followUpSection = (
            createFoldSection({
              key: fk("followup"),
              num: "3",
              title: "꼬리 질문",
              summary: "없음 — 반박하면 바로 성공 처리",
              tone: "muted",
              actions: [
                el("button", {
                  type: "button",
                  class: "btn btn-ghost btn-sm",
                  text: "+ 꼬리 질문 추가",
                  onClick: () => {
                  const fuSubId = uniqueSubId("FollowUp", st.id, allFollowUpSubIds());
                  const usedOpts = allOptionSubIds();
                  const w1Sub = uniqueSubId("Witness", `${st.id}_fu_w1`, usedOpts);
                  usedOpts.push(w1Sub);
                  const w2Sub = uniqueSubId("Witness", `${st.id}_fu_w2`, usedOpts);
                  const starterWitnesses = [
                    { sub_id: w1Sub, id: `${st.id}_fu_w1`, text: "정답 선택지", is_correct: true, detective_line: "", reporter_lines: [] },
                    { sub_id: w2Sub, id: `${st.id}_fu_w2`, text: "오답 선택지", is_correct: false, detective_line: "", reporter_lines: [] },
                  ];
                  ch.follow_up = {
                    sub_id: fuSubId,
                    prompt_line: "",
                    witness_option_text: "",
                    present_option_text: "",
                    witness_prompt: "",
                    same_clue_line: "",
                    present_clue_id: "",
                    present_reporter_lines: [],
                    present_success_line: "",
                    witnesses: starterWitnesses,
                  };
                  pushStructuralOp({
                    op: "add_interview_followup",
                    file: sess.file,
                    challenge_sub_id: ch.sub_id,
                    sub_id: fuSubId,
                    prompt_line: "",
                    witness_option_text: "",
                    present_option_text: "",
                    witness_prompt: "",
                    same_clue_line: "",
                    witnesses: starterWitnesses,
                  });
                  renderWorkspace();
                  showToast("꼬리 질문이 추가됐어요.", "ok");
},
                }),
              ],
              children: [
                el("div", {
                  class: "fold-hint",
                  text: "꼬리 질문을 넣으면, 정답을 내도 형사가 한 번 더 캐물어요. 목격자 이름을 고르거나 증거를 하나 더 내야 반박이 성공해요.",
                }),
              ],
            })
          );
        } else {
          const fu = ch.follow_up;
          const curPresentText = String(getFieldValue(sess.file, fu.sub_id, "present_option_text", fu.present_option_text || "")).trim();
          const curWitOptText = String(getFieldValue(sess.file, fu.sub_id, "witness_option_text", fu.witness_option_text || "")).trim();
          const hasWitList = (fu.witnesses || []).length > 0;
          const fuMode = curPresentText ? (hasWitList && curWitOptText ? "both" : "evidence") : "quiz";

          const fuModeSel = el("select", { class: "field-input", style: "max-width:260px;" }, [
            el("option", { value: "quiz", text: "📝 객관식", selected: fuMode === "quiz" }),
            el("option", { value: "evidence", text: "🗂 추가 증거 제시", selected: fuMode === "evidence" }),
            el("option", { value: "both", text: "🔀 객관식 + 추가 증거 둘 다", selected: fuMode === "both" }),
          ]);
          fuModeSel.addEventListener("change", () => {
            const nextMode = fuModeSel.value;
            if (nextMode === fuMode) return;
            if (nextMode === "quiz") {
              setFieldValue(sess.file, fu.sub_id, "present_option_text", "", fu.present_option_text || "", "string");
              setFieldValue(sess.file, fu.sub_id, "witness_option_text", "", fu.witness_option_text || "", "string");
              if (!fu.witnesses || fu.witnesses.length === 0) {
                fu.witnesses = [];
                const used = allOptionSubIds();
                const s1 = uniqueSubId("Witness", `${st.id}_fu_w1`, used);
                used.push(s1);
                const s2 = uniqueSubId("Witness", `${st.id}_fu_w2`, used);
                for (const w of [
                  { sub_id: s1, id: `${st.id}_fu_w1`, text: "정답 선택지", is_correct: true, detective_line: "", reporter_lines: [] },
                  { sub_id: s2, id: `${st.id}_fu_w2`, text: "오답 선택지", is_correct: false, detective_line: "", reporter_lines: [] },
                ]) {
                  fu.witnesses.push(w);
                  pushStructuralOp({
                    op: "add_witness_option",
                    file: sess.file,
                    followup_sub_id: fu.sub_id,
                    sub_id: w.sub_id,
                    w_id: w.id,
                    text: w.text,
                    is_correct: w.is_correct,
                    detective_line: "",
                  });
                }
              }
            } else if (nextMode === "evidence") {
              if (!curPresentText) {
                setFieldValue(sess.file, fu.sub_id, "present_option_text", "이 증거를 제시하겠습니다", fu.present_option_text || "", "string");
              }
              setFieldValue(sess.file, fu.sub_id, "witness_option_text", "", fu.witness_option_text || "", "string");
            } else if (nextMode === "both") {
              if (!curPresentText) {
                setFieldValue(sess.file, fu.sub_id, "present_option_text", "이 증거를 제시하겠습니다", fu.present_option_text || "", "string");
              }
              if (!curWitOptText) {
                setFieldValue(sess.file, fu.sub_id, "witness_option_text", "이 분이 저를 보셨습니다", fu.witness_option_text || "", "string");
              }
              if (!fu.witnesses || fu.witnesses.length === 0) {
                fu.witnesses = [];
                const used = allOptionSubIds();
                const s1 = uniqueSubId("Witness", `${st.id}_fu_w1`, used);
                used.push(s1);
                const s2 = uniqueSubId("Witness", `${st.id}_fu_w2`, used);
                for (const w of [
                  { sub_id: s1, id: `${st.id}_fu_w1`, text: "정답 선택지", is_correct: true, detective_line: "", reporter_lines: [] },
                  { sub_id: s2, id: `${st.id}_fu_w2`, text: "오답 선택지", is_correct: false, detective_line: "", reporter_lines: [] },
                ]) {
                  fu.witnesses.push(w);
                  pushStructuralOp({
                    op: "add_witness_option",
                    file: sess.file,
                    followup_sub_id: fu.sub_id,
                    sub_id: w.sub_id,
                    w_id: w.id,
                    text: w.text,
                    is_correct: w.is_correct,
                    detective_line: "",
                  });
                }
              }
            }
            renderWorkspace();
          });



          const fuModeName = { quiz: "객관식으로 답하기", evidence: "증거 하나 더 내기", both: "객관식 또는 증거 더 내기" }[fuMode];
          const fuNames = correctNames(fu.witnesses || []);
          const fuSummaryParts = [fuModeName];
          if (fuMode !== "evidence") fuSummaryParts.push(`보기 ${(fu.witnesses || []).length}개 · 정답: ${fuNames.length ? fuNames.join(", ") : "없음"}`);
          if (fuMode !== "quiz") {
            const pc = getFieldValue(sess.file, fu.sub_id, "present_clue_id", fu.present_clue_id || "");
            fuSummaryParts.push(pc ? `필요한 증거: ${shortText(evName(pc), 22)}` : "필요한 증거: 아무거나");
          }
          const fuScore = scoreText(getFieldValue(sess.file, fu.sub_id, "suspect_scores", fu.suspect_scores || {}));
          const fuOptScored = (fu.witnesses || []).filter((w) => scoreText(getFieldValue(sess.file, w.sub_id, "suspect_scores", w.suspect_scores || {}))).length;
          if (fuScore) fuSummaryParts.push(`🎯 통과 시 ${fuScore}`);
          if (fuOptScored) fuSummaryParts.push(`🎯 보기 ${fuOptScored}개에 점수`);

          const fuChildren = [
            el("div", { class: "field-row" }, [
              el("div", { class: "field-label-bar" }, [el("span", { class: "field-label", text: "기자가 답하는 방식" })]),
              fuModeSel,
            ]),
            createTextField({
              file: sess.file,
              section: fu.sub_id,
              prop: "prompt_line",
              label: "형사가 캐묻는 말 (prompt_line)",
              original: fu.prompt_line,
              shake: Boolean(fu.prompt_line_shake),
            }),
            createSuspectScoreField({
              file: sess.file,
              section: fu.sub_id,
              prop: "suspect_scores",
              label: "꼬리 질문을 통과하면 의심 점수 (suspect_scores, 정답 보기·추가 증거 어느 쪽이든 한 번)",
              original: fu.suspect_scores || {},
            }),
            fuMode !== "evidence"
              ? el("div", { class: "fold-hint", text: "보기마다 따로 점수를 주려면 아래 보기를 펼쳐서 넣으세요. 오답 보기도 처음 고를 때 한 번 적용돼요." })
              : null,
            fuMode === "both"
              ? createTextField({
                  file: sess.file,
                  section: fu.sub_id,
                  prop: "witness_option_text",
                  label: "객관식으로 답하기 버튼 문구 (witness_option_text)",
                  original: fu.witness_option_text,
                  multiline: false,
                  limit: LIMITS.question,
                })
              : null,
            fuMode === "evidence" || fuMode === "both"
              ? createTextField({
                  file: sess.file,
                  section: fu.sub_id,
                  prop: "present_option_text",
                  label: "증거를 낼 때 기자의 첫마디 (present_option_text)",
                  original: fu.present_option_text,
                  multiline: false,
                  limit: LIMITS.question,
                })
              : null,
            fuMode === "evidence" || fuMode === "both"
              ? (() => {
                  return createEvidencePickerField({
                    file: sess.file,
                    section: fu.sub_id,
                    prop: "present_clue_id",
                    label: "더 내야 하는 정답 증거 (present_clue_id)",
                    original: fu.present_clue_id || "",
                    includeCrops: true,
                    placeholder: "지정 안 함 — 이 진술의 다른 유효 증거 허용",
                    emptyLabel: "지정 안 함으로 되돌리기",
                    onAfterChange: () => renderWorkspace(),
                  });
                })()
              : null,
            fuMode === "evidence" || fuMode === "both"
              ? createArrayField({
                  file: sess.file,
                  section: fu.sub_id,
                  prop: "present_reporter_lines",
                  label: "증거를 더 낸 뒤 기자 대사 (present_reporter_lines)",
                  original: fu.present_reporter_lines || [],
                  shake: fu.present_reporter_lines_shake || [],
                })
              : null,
            fuMode === "evidence" || fuMode === "both"
              ? createTextField({
                  file: sess.file,
                  section: fu.sub_id,
                  prop: "present_success_line",
                  label: "증거를 더 낸 뒤 형사 반응 (present_success_line, 비워두면 ④의 반응 사용)",
                  original: fu.present_success_line || "",
                  shake: Boolean(fu.present_success_line_shake),
                  placeholder: "예: 그 증거까지 있다면 확실하군.",
                })
              : null,
            fuMode === "evidence" || fuMode === "both"
              ? createTextField({
                  file: sess.file,
                  section: fu.sub_id,
                  prop: "same_clue_line",
                  label: "같은 증거를 또 내면 형사 반응 (same_clue_line)",
                  original: fu.same_clue_line,
                  shake: Boolean(fu.same_clue_line_shake),
                  multiline: false,
                })
              : null,
          ];
          if (fuMode !== "evidence") {
            fuChildren.push(
              createTextField({
                file: sess.file,
                section: fu.sub_id,
                prop: "witness_prompt",
                label: "보기 위에 뜨는 형사의 말 (witness_prompt, 비우면 안 나와요)",
                original: fu.witness_prompt || "",
                shake: Boolean(fu.witness_prompt_shake),
              })
            );
            fuChildren.push(el("div", { class: "fold-subhead", text: `보기 ${(fu.witnesses || []).length}개 — 눌러서 편집` }));
            for (const w of fu.witnesses || []) {
              fuChildren.push(
                renderAnswerOption(w, {
                  kindLabel: "보기",
                  hasDefaultWrongLine: false,
                  onDelete: () => {
                    if (!confirm(`꼬리 질문 보기 "${w.text}"를 삭제할까요?`)) return; armUndo("보기를 지웠어요.");
                    const idx = fu.witnesses.indexOf(w);
                    if (idx >= 0) fu.witnesses.splice(idx, 1);
                    pushStructuralOp({ op: "remove_witness_option", file: sess.file, followup_sub_id: fu.sub_id, sub_id: w.sub_id });
                    renderWorkspace();
                  },
                })
              );
            }
          }
          followUpSection = (
            createFoldSection({
              key: fk("followup"),
              num: "3",
              title: "꼬리 질문",
              summary: fuSummaryParts.join(" · "),
              actions: [
                fuMode !== "evidence"
                  ? el("button", { type: "button", class: "btn btn-ghost btn-sm", text: "+ 보기 추가", onClick: () => {
                        const wId = nextOptionId(st.id, "fu_w", fu.witnesses);
                        const subId = uniqueSubId("Witness", wId, allOptionSubIds());
                        const newW = {
                          sub_id: subId,
                          id: wId,
                          text: "새 선택지",
                          is_correct: false,
                          detective_line: "",
                          reporter_lines: [],
                        };
                        fu.witnesses.push(newW);
                        pushStructuralOp({
                          op: "add_witness_option",
                          file: sess.file,
                          followup_sub_id: fu.sub_id,
                          sub_id: subId,
                          w_id: wId,
                          text: newW.text,
                          is_correct: false,
                          detective_line: "",
                        });
                        openNewRow([fk("followup"), `opt:${sess.file}:${subId}`], subId, "text");
                        showToast("새 꼬리 질문 보기가 추가됐어요.", "ok");
} })
                  : null,
                el("button", {
                  type: "button",
                  class: "btn btn-danger-ghost btn-sm",
                  text: "삭제",
                  title: "꼬리 질문 삭제",
                  onClick: () => {
                    if (!confirm("이 진술의 꼬리 질문을 삭제할까요?")) return; armUndo("꼬리 질문을 지웠어요.");
                    pushStructuralOp({ op: "remove_interview_followup", file: sess.file, challenge_sub_id: ch.sub_id, sub_id: fu.sub_id });
                    ch.follow_up = null;
                    renderWorkspace();
                  },
                }),
              ],
              children: fuChildren,
            })
          );
        }

        if (followUpSection) sections.push(followUpSection);

        // ④ 반박 성공 시
        const chScore = scoreText(getFieldValue(sess.file, ch.sub_id, "suspect_scores", ch.suspect_scores || {}));
        const openedIds = revealIds(ch);
        const resultParts = [openedIds.length ? `열림: ${openedIds.join(", ")}` : "여는 진술 없음", chScore ? `🎯 ${chScore}` : "점수 변동 없음"];
        const reactionEmpty = isReactionEmpty(sess.file, ch);
        if (reactionEmpty) resultParts.unshift("⚠ 형사 반응 비어 있음");
        sections.push(
          createFoldSection({
            key: fk("result"),
            num: "4",
            title: "반박 성공 시",
            summary: resultParts.join(" · "),
            tone: reactionEmpty ? "warn" : "",
            children: [
              createTextField({
                file: sess.file,
                section: ch.sub_id,
                prop: "reaction_line",
                label: "형사 반응 (reaction_line)",
                original: ch.reaction_line,
                shake: Boolean(ch.reaction_line_shake),
              }),
              el("div", {
                class: "fold-hint",
                text: "성공하면 숨어 있던 진술을 둘까지 열 수 있어요. 열린 진술은 흐름 화면에서 이 진술 아래에 매달려요.",
              }),
              createSelectField({
                file: sess.file,
                section: ch.sub_id,
                prop: "reveal_statement_id",
                label: "반박에 성공하면 나타나는 숨김 진술 (reveal_statement_id)",
                original: ch.reveal_statement_id || "",
                options: revealOptionsFor(ch.sub_id, st.id),
                kind: "string_name",
                onAfterChange: (val) => {
                  if (val) {
                    clearUnlockLinksTo(val, ch.sub_id);
                    const target = stmtById.get(val);
                    if (target && !Boolean(getFieldValue(sess.file, target.sub_id, "is_hidden", target.is_hidden))) {
                      setFieldValue(sess.file, target.sub_id, "is_hidden", true, target.is_hidden, "bool");
                    }
                  }
                  renderWorkspace();
                },
              }),
              createSelectField({
                file: sess.file,
                section: ch.sub_id,
                prop: "also_reveal_statement_id",
                label: "함께 나타나는 숨김 진술 (also_reveal_statement_id) — 위 진술 다음에 보이고 먼저 답해요. 그다음 위 진술을 다시 물어요",
                original: ch.also_reveal_statement_id || "",
                options: revealOptionsFor(ch.sub_id, st.id),
                kind: "string_name",
                deleteIfEmpty: true,
                onAfterChange: (val) => {
                  if (val) {
                    clearUnlockLinksTo(val, ch.sub_id, "also_reveal_statement_id");
                    const target = stmtById.get(val);
                    if (target && !Boolean(getFieldValue(sess.file, target.sub_id, "is_hidden", target.is_hidden))) {
                      setFieldValue(sess.file, target.sub_id, "is_hidden", true, target.is_hidden, "bool");
                    }
                  }
                  renderWorkspace();
                },
              }),
              ...(getFieldValue(sess.file, ch.sub_id, "also_reveal_statement_id", ch.also_reveal_statement_id || "")
                ? revealIds(ch)
                    .filter((id) => id !== curRevId && stmtById.has(id))
                    .map((id) =>
                      el("button", {
                        type: "button",
                        class: "btn btn-ghost btn-sm",
                        text: `→ 함께 나타나는 진술 ${id} 편집하러 가기`,
                        onClick: () => {
                          const t = stmtById.get(id);
                          state.selectedInterviewNode = { sessionIdx: state.interviewSubTab, type: "statement", subId: t.sub_id };
                          state.flashNodeSub = t.sub_id;
                          renderWorkspace();
                        },
                      })
                    )
                : []),
              el("div", { class: "fold-foot" }, [
                curRevId && stmtById.has(curRevId)
                  ? el("button", {
                      type: "button",
                      class: "btn btn-ghost btn-sm",
                      text: `→ 숨김 진술 ${curRevId} 편집하러 가기`,
                      onClick: () => {
                        const t = stmtById.get(curRevId);
                        state.selectedInterviewNode = { sessionIdx: state.interviewSubTab, type: "statement", subId: t.sub_id };
                        state.flashNodeSub = t.sub_id;
                        renderWorkspace();
                      },
                    })
                  : el("button", {
                      type: "button",
                      class: "btn btn-ghost btn-sm",
                      text: "+ 숨김 진술 새로 만들기",
                      onClick: () => createLinkedHiddenStatement(st, ch.sub_id, ch.reveal_statement_id, `진술 ${st.id} 반박`),
                    }),
              ]),
              createSuspectScoreField({
                file: sess.file,
                section: ch.sub_id,
                prop: "suspect_scores",
                label: "반박 성공 시 의심 점수 (suspect_scores)",
                original: ch.suspect_scores || {},
              }),
            ],
          })
        );
      }

      // ⑤ 기자 질문
      const choiceRows = [];
      if (attachedChoices.length === 0) {
        choiceRows.push(el("div", { class: "fold-hint", text: "이 진술에서 기자가 던질 수 있는 질문이 없어요." }));
      }
      for (const cc of attachedChoices) {
        const q = getFieldValue(sess.file, cc.sub_id, "question", cc.question) || "";
        const a = getFieldValue(sess.file, cc.sub_id, "answer_line", cc.answer_line) || "";
        const rv = getFieldValue(sess.file, cc.sub_id, "reveal_statement_id", cc.reveal_statement_id || "");
        const sc = scoreText(getFieldValue(sess.file, cc.sub_id, "suspect_scores", cc.suspect_scores || {}));
        const summaryBits = [a ? `형사: “${shortText(a, 24)}”` : "답변 비어 있음"];
        if (rv) summaryBits.push(el("span", { class: "fold-score", text: `↳ ${rv} 열림` }));
        if (sc) summaryBits.push(el("span", { class: "fold-score", text: `🎯 ${sc}` }));
        const row = createFoldSection({
          key: `choice:${sess.file}:${cc.sub_id}`,
          variant: "row",
          title: [el("span", { class: "opt-mark", text: "💬" }), el("span", { class: "fold-title", text: q || "(질문 비어 있음)" })],
          summary: summaryBits,
          children: [
            createTextField({
              file: sess.file,
              section: cc.sub_id,
              prop: "question",
              label: "기자 질문 버튼 (question)",
              original: cc.question,
              shake: Boolean(cc.question_shake),
              multiline: false,
              limit: LIMITS.question,
            }),
            createTextField({
              file: sess.file,
              section: cc.sub_id,
              prop: "answer_line",
              label: "형사 답변 (answer_line)",
              original: cc.answer_line,
              shake: Boolean(cc.answer_line_shake),
            }),
            createSelectField({
              file: sess.file,
              section: cc.sub_id,
              prop: "reveal_statement_id",
              label: "질문하면 나타나는 숨김 진술 (reveal_statement_id)",
              original: cc.reveal_statement_id || "",
              options: revealOptionsFor(cc.sub_id, st.id),
              kind: "string_name",
              onAfterChange: (val) => {
                if (val) {
                  clearUnlockLinksTo(val, cc.sub_id);
                  const target = stmtById.get(val);
                  if (target && !Boolean(getFieldValue(sess.file, target.sub_id, "is_hidden", target.is_hidden))) {
                    setFieldValue(sess.file, target.sub_id, "is_hidden", true, target.is_hidden, "bool");
                  }
                }
                renderWorkspace();
              },
            }),
            !rv
              ? el("div", { class: "fold-foot" }, [
                  el("button", {
                    type: "button",
                    class: "btn btn-ghost btn-sm",
                    text: "+ 숨김 진술 새로 만들기",
                    onClick: () => createLinkedHiddenStatement(st, cc.sub_id, cc.reveal_statement_id, `기자 질문 ${cc.id}`),
                  }),
                ])
              : null,
            createSuspectScoreField({
              file: sess.file,
              section: cc.sub_id,
              prop: "suspect_scores",
              label: "질문하면 의심 점수 (suspect_scores)",
              original: cc.suspect_scores || {},
            }),
            createSelectField({
              file: sess.file,
              section: cc.sub_id,
              prop: "available_after_statement_id",
              label: "이 질문이 붙은 진술 (available_after_statement_id, 바꾸면 다른 진술로 이동)",
              original: cc.available_after_statement_id || "",
              options: afterStmtOptions,
              kind: "string_name",
              onAfterChange: () => renderWorkspace(),
            }),
            el("div", { class: "fold-foot" }, [
              el("button", {
                type: "button",
                class: "btn btn-danger-ghost btn-sm",
                text: "이 질문 삭제",
                onClick: () => {
                  if (!confirm(`질문 ${cc.id}를 삭제할까요?`)) return; armUndo("기자 질문을 지웠어요.");
                  const idx = sess.choices.indexOf(cc);
                  if (idx >= 0) sess.choices.splice(idx, 1);
                  pushStructuralOp({ op: "remove_interview_choice", file: sess.file, sub_id: cc.sub_id });
                  renderWorkspace();
                },
              }),
            ]),
          ],
        });
        choiceRows.push(row);
        if (includeNestedChildren) {
          const cRevId = rv;
          const cChild = cRevId && stmtById.has(cRevId) && !renderedIds.has(cRevId) ? stmtById.get(cRevId) : null;
          const cChildHidden = cChild ? Boolean(getFieldValue(sess.file, cChild.sub_id, "is_hidden", cChild.is_hidden)) : false;
          if (cChild && cChildHidden) {
            const nestedCard = renderStatementCard(cChild, depth + 1, { parentId: st.id, clueId: cc.id });
            if (nestedCard) choiceRows.push(nestedCard);
          }
        }
      }
      sections.push(
        createFoldSection({
          key: fk("choices"),
          num: ch ? "5" : "3",
          title: "기자 질문",
          summary: attachedChoices.length
            ? attachedChoices.map((cc) => shortText(getFieldValue(sess.file, cc.sub_id, "question", cc.question) || "(비어 있음)", 14)).join(" / ")
            : "없음",
          tone: attachedChoices.length ? "" : "muted",
          actions: [
            el("button", { type: "button", class: "btn btn-ghost btn-sm", text: "+ 기자 질문 추가", onClick: () => {
              const chId = nextChoiceId(st.id);
              const subId = uniqueSubId("Choice", chId, sess.choices.map((x) => x.sub_id));
              const newChoice = {
                sub_id: subId,
                id: chId,
                question: "",
                answer_line: "",
                available_after_statement_id: st.id,
                reveal_statement_id: "",
                suspect_scores: {},
              };
              sess.choices.push(newChoice);
              pushStructuralOp({
                op: "add_interview_choice",
                file: sess.file,
                sub_id: subId,
                ch_id: chId,
                question: "",
                answer_line: "",
                available_after_statement_id: st.id,
              });
              openNewRow([fk("choices"), `choice:${sess.file}:${subId}`], subId, "question");
              showToast(`진술 ${st.id}에 기자 질문을 넣었어요.`, "ok");
} }),
          ],
          children: choiceRows,
        })
      );

      sections.push(condSection);

      const body = el("div", { class: "card-body fold-stack" }, sections);

      if (ch && includeNestedChildren) {
        for (const revId of revealIds(ch)) {
          const nestedChild = stmtById.has(revId) && !renderedIds.has(revId) ? stmtById.get(revId) : null;
          const nestedChildHidden = nestedChild ? Boolean(getFieldValue(sess.file, nestedChild.sub_id, "is_hidden", nestedChild.is_hidden)) : false;
          if (nestedChild && nestedChildHidden) {
            const nestedCard = renderStatementCard(nestedChild, depth + 1, { parentId: st.id, clueId: curClueId });
            if (nestedCard) body.appendChild(nestedCard);
          }
        }
      }

      const cardStyle =
        depth > 0 && includeNestedChildren
          ? `margin-top:10px; margin-bottom:0; border-left:4px solid var(--accent); background:#fffaf4;`
          : "";
      const inFlow = !includeNestedChildren; // 흐름 화면의 편집 창 안
      const canMove = !linkedHiddenIds.has(st.id);
      const moveButton = (dir) => {
        const [text, title] = dir < 0 ? [inFlow ? "◀" : "▲", "순서를 한 칸 앞으로"] : [inFlow ? "▶" : "▼", "순서를 한 칸 뒤로"];
        return el("button", {
          type: "button",
          class: "btn btn-ghost btn-sm",
          text,
          title,
          "aria-label": title,
          disabled: !topNeighbor(st, dir),
          onClick: () => moveStatement(st, dir),
        });
      };
      const orderTools = canMove
        ? el("div", { class: "stmt-order" }, [el("span", { class: "stmt-order-label", text: "순서" }), moveButton(-1), moveButton(1)])
        : null;
      const addNextButton = canMove
        ? el("button", { type: "button", class: "btn btn-ghost btn-sm", text: "+ 다음 진술", title: "이 진술 바로 다음에 새 진술 넣기", onClick: () => addStatementAfter(st) })
        : null;
      const openedBy =
        depth > 0
          ? el("span", { class: "tag tag-warn", text: `↳ ${parentInfo ? `${parentInfo.parentId} 뒤에 열림` : "딸린 숨김 진술"}` })
          : null;

      body.insertBefore(
        el("div", { class: "fold-foot stmt-delete" }, [
          el("button", {
            type: "button",
            class: "btn btn-danger-ghost btn-sm",
            text: "이 진술 삭제",
            onClick: () => {
              const linkedChoices = sess.choices.filter(
                (c) => getFieldValue(sess.file, c.sub_id, "available_after_statement_id", c.available_after_statement_id || "") === st.id
              );
              if (
                !confirm(
                  `진술 ${st.id}를 삭제할까요?` +
                    (linkedChoices.length ? `\n이 진술에 붙은 기자 질문 ${linkedChoices.length}개는 '진술에 안 붙은 질문'으로 남아요.` : "") +
                    "\n이 진술을 열던 반박·질문의 연결도 함께 지워져요."
                )
              )
                return;
              armUndo(`진술 ${st.id}를 지웠어요.`);
              // 지워질 진술을 가리키던 해금 연결·소속 진술을 비워서 끊어진 id가 남지 않게 함
              clearUnlockLinksTo(st.id);
              for (const c of linkedChoices) {
                setFieldValue(sess.file, c.sub_id, "available_after_statement_id", "", c.available_after_statement_id || "", "string_name");
              }
              const idx = sess.statements.indexOf(st);
              if (idx >= 0) sess.statements.splice(idx, 1);
              if (state.selectedInterviewNode && state.selectedInterviewNode.subId === st.sub_id) {
                state.selectedInterviewNode = null;
              }
              pushStructuralOp({ op: "remove_interview_statement", file: sess.file, sub_id: st.sub_id });
              renderWorkspace();
            },
          }),
        ]),
        body.querySelector(":scope > .card") // 모두 펼쳐 보기에서는 딸린 카드보다 위에
      );

      const cardEl = el("div", { class: "card", style: cardStyle }, [
        inFlow
          ? el("div", { class: "stmt-tools" }, [openedBy, orderTools, addNextButton])
          : el("div", { class: "card-header" }, [
              el("div", { class: "card-title-group" }, [
                openedBy || el("span", { class: `tag ${curHidden ? "tag-warn" : "tag-ev"}`, text: curHidden ? "숨김 진술" : "진술" }),
                el("h3", { class: "card-title", text: `진술 ${st.id}`, title: `데이터 ID: ${st.sub_id}` }),
              ]),
              el("div", { class: "stmt-tools" }, [orderTools, addNextButton]),
            ]),
        body,
      ]);
      return cardEl;
    }

    function renderChoiceCard(ch) {
      return el("div", { class: "card" }, [
        el("div", { class: "card-header" }, [
          el("div", { class: "card-title-group" }, [
            el("span", { class: "tag tag-person", text: `질문 ${ch.id}` }),
            ch.available_after_statement_id
              ? el("span", { class: "tag", text: `조건: ${ch.available_after_statement_id} 이후` })
              : null,
          ]),
        ]),
        el("div", { class: "card-body" }, [
          createTextField({
            file: sess.file,
            section: ch.sub_id,
            prop: "question",
            label: "기자 질문 버튼 (question)",
            original: ch.question,
            shake: Boolean(ch.question_shake),
            multiline: false,
            limit: LIMITS.question,
          }),
          createTextField({
            file: sess.file,
            section: ch.sub_id,
            prop: "answer_line",
            label: "형사 답변 (answer_line)",
            original: ch.answer_line,
            shake: Boolean(ch.answer_line_shake),
          }),
          createSelectField({
            file: sess.file,
            section: ch.sub_id,
            prop: "available_after_statement_id",
            label: "이 질문이 붙을 진술 (available_after_statement_id)",
            original: ch.available_after_statement_id || "",
            options: afterStmtOptions,
            kind: "string_name",
            onAfterChange: () => renderWorkspace(),
          }),
          createSelectField({
            file: sess.file,
            section: ch.sub_id,
            prop: "reveal_statement_id",
            label: "질문하면 나타나는 숨김 진술 (reveal_statement_id)",
            original: ch.reveal_statement_id || "",
            options: revealOptionsFor(ch.sub_id, null),
            kind: "string_name",
            onAfterChange: (val) => {
              if (val) {
                clearUnlockLinksTo(val, ch.sub_id);
                const target = stmtById.get(val);
                if (target && !Boolean(getFieldValue(sess.file, target.sub_id, "is_hidden", target.is_hidden))) {
                  setFieldValue(sess.file, target.sub_id, "is_hidden", true, target.is_hidden, "bool");
                }
              }
              renderWorkspace();
            },
          }),
          createSuspectScoreField({
            file: sess.file,
            section: ch.sub_id,
            prop: "suspect_scores",
            label: "질문하면 의심 점수 (suspect_scores)",
            original: ch.suspect_scores || {},
            emptyText: "점수 변동 없음",
          }),
          el("div", { class: "fold-foot stmt-delete" }, [
          el("button", {
            class: "btn btn-danger-ghost btn-sm",
            text: "질문 삭제",
            onClick: () => {
              if (!confirm(`질문 ${ch.id}를 삭제할까요?`)) return; armUndo("기자 질문을 지웠어요.");
              const idx = sess.choices.indexOf(ch);
              if (idx >= 0) sess.choices.splice(idx, 1);
              if (state.selectedInterviewNode && state.selectedInterviewNode.subId === ch.sub_id) {
                state.selectedInterviewNode = null;
              }
              pushStructuralOp({ op: "remove_interview_choice", file: sess.file, sub_id: ch.sub_id });
              renderWorkspace();
            },
          }),
          ]),
        ]),
      ]);
    }

    if (state.dialogueViewMode === "list") {
      if (commonMatches) {
        frag.appendChild(renderCommonLinesCard());
      }
      // 1. Render top-level (non-linked-hidden) statements in order, nesting their unlocked hidden chains underneath
      for (const st of sess.statements) {
        if (linkedHiddenIds.has(st.id)) continue;
        if (!statementOrDescendantMatches(st)) continue;
        const card = renderStatementCard(st, 0, null);
        if (card) frag.appendChild(card);
      }

      // 2. Fallback: any remaining unrendered hidden statements (e.g. cyclic or orphan)
      for (const st of sess.statements) {
        if (renderedIds.has(st.id)) continue;
        if (!statementOrDescendantMatches(st)) continue;
        const card = renderStatementCard(st, 0, null);
        if (card) frag.appendChild(card);
      }

      if (unattachedChoices.length > 0) {
        const visibleChoices = unattachedChoices.filter((c) => matchesSearch(c.id, c.question, c.answer_line));
        if (visibleChoices.length > 0) {
          frag.appendChild(el("h3", { style: "margin: 24px 0 10px;", text: "진술에 안 붙은 기자 질문" }));
          for (const ch of visibleChoices) {
            frag.appendChild(renderChoiceCard(ch));
          }
        }
      }
      return frag;
    }

    // -----------------------------------------------------------------------
    // Node-Flow + Docked Bottom Inspector Mode
    // -----------------------------------------------------------------------
    const courtInv = state.data.court && state.data.court.investigation;
    const secretSet = new Set(
      courtInv
        ? getFieldValue(state.data.court.file, courtInv.sub_id, "secret_statement_ids", courtInv.secret_statement_ids || [])
        : []
    );
    const evidenceCatalog = getEvidenceCatalog({ includeCrops: true, includeQuiz: true });
    const suspectNameMap = new Map(getSuspectOptions().map((o) => [o.id, o.name]));
    const formatScoreBadges = (scoreObj) =>
      Object.entries(normalizeScoreDict(scoreObj || {})).map(([pid, val]) => {
        const name = suspectNameMap.get(pid) || pid;
        return el("span", {
          class: `node-pill ${val > 0 ? "pill-warn" : "pill-ok"}`,
          text: `🎯 ${name} ${val > 0 ? `+${val}` : val}`,
        });
      });

    const curSel =
      state.selectedInterviewNode && state.selectedInterviewNode.sessionIdx === state.interviewSubTab
        ? state.selectedInterviewNode
        : null;

    const orderedNodes = [];
    const canvasChildren = [];

    // Common lines node
    if (commonMatches) {
      const commonNodeEntry = { type: "common", subId: "__resource__", title: "공통 대사 · 시작 점수" };
      orderedNodes.push(commonNodeEntry);
      const isSelected = curSel && curSel.type === "common";
      const commonDirty = hasSectionDirty(sess.file, "__resource__");
      const curClosing = getFieldValue(sess.file, "__resource__", "closing_line", sess.closing_line);
      const curInitScores = getFieldValue(sess.file, "__resource__", "initial_suspect_scores", sess.initial_suspect_scores || {});
      const initScoreBadges = formatScoreBadges(curInitScores);
      canvasChildren.push(
        el(
          "button",
          {
            type: "button",
            class: `node-block is-common-node${isSelected ? " selected" : ""}`,
            dataset: { nodeSub: "__resource__" },
            onClick: () => {
              state.selectedInterviewNode = isSelected
                ? null
                : { sessionIdx: state.interviewSubTab, type: "common", subId: "__resource__" };
              renderWorkspace();
            },
          },
          [
            el("div", { class: "node-block-head" }, [
              el("span", { class: "tag", text: "⚙️ 공통 대사 · 시작 점수" }),
              el("span", { class: "node-block-title", text: `${sess.title} (오답 · 재제시 · 마무리)` }),
              commonDirty ? el("span", { class: "node-dirty-dot", title: "수정됨" }) : null,
            ]),
            el("div", {
              class: `node-block-preview${curClosing ? "" : " empty"}`,
              text: curClosing ? `마무리: ${curClosing}` : "(마무리 대사 비어 있음)",
            }),
            initScoreBadges.length > 0 ? el("div", { class: "node-block-meta" }, initScoreBadges) : null,
          ]
        )
      );
    }

    function collectStmtSections(st) {
      const secs = [st.sub_id];
      for (const c of st.challenges || []) {
        secs.push(c.sub_id);
        if (c.follow_up) {
          secs.push(c.follow_up.sub_id);
          for (const w of c.follow_up.witnesses || []) secs.push(w.sub_id);
        }
      }
      for (const ch of choicesByStmtId.get(st.id) || []) {
        secs.push(ch.sub_id);
      }
      return secs;
    }

    const nodeVisited = new Set();

    function buildStatementNodeTree(st, depth = 0, parentInfo = null) {
      if (!st || nodeVisited.has(st.id)) return null;
      nodeVisited.add(st.id);

      const curLine = getFieldValue(sess.file, st.sub_id, "line", st.line);
      const curHidden = Boolean(getFieldValue(sess.file, st.sub_id, "is_hidden", st.is_hidden));
      const curBlocks = Boolean(
        getFieldValue(sess.file, st.sub_id, "blocks_advance_until_resolved", Boolean(st.blocks_advance_until_resolved))
      );
      const isSecret = secretSet.has(st.id);
      const curWithheld = Number(getFieldValue(sess.file, st.sub_id, "withheld_at_attitude", st.withheld_at_attitude || 0));
      const dirty = hasSectionDirty(sess.file, collectStmtSections(st));
      const isSelected = curSel && curSel.type === "statement" && curSel.subId === st.sub_id;
      const attachedChoices = choicesByStmtId.get(st.id) || [];

      const entry = {
        type: "statement",
        subId: st.sub_id,
        title: `${curHidden ? "숨김 진술" : "진술"} ${st.id}`,
        st,
        depth,
        parentInfo,
      };
      orderedNodes.push(entry);

      // 블럭에는 대사가 먼저 보이게, 표시는 반박 방법 · 꼬리 질문 · 점수 합계만 둔다
      const metaPills = [];
      const challenges = st.challenges || [];
      const total = {};
      const addScore = (subId, orig) => {
        for (const [pid, v] of Object.entries(normalizeScoreDict(getFieldValue(sess.file, subId, "suspect_scores", orig || {})))) {
          total[pid] = (total[pid] || 0) + v;
        }
      };
      if (challenges.length === 0) metaPills.push(el("span", { class: "node-pill", text: "듣기만" }));
      for (const ch of challenges) {
        const curClue = getFieldValue(sess.file, ch.sub_id, "clue_id", ch.clue_id || "");
        const isQuiz = Boolean(ch.is_quiz || (ch.quiz_options && ch.quiz_options.length > 0));
        const ev = isQuiz ? null : describeEvidenceId(curClue, evidenceCatalog);
        metaPills.push(
          el("span", {
            class: `node-pill ${isQuiz ? "pill-ok" : "pill-accent"}`,
            text: isQuiz ? "📝 객관식" : `🗂 ${ev ? ev.name : "증거 안 정함"}`,
            title: curClue || null,
          })
        );
        if (ch.follow_up) metaPills.push(el("span", { class: "node-pill", text: "💬 꼬리 질문" }));
        if (isReactionEmpty(sess.file, ch)) metaPills.push(el("span", { class: "node-pill pill-warn", text: "⚠ 형사 반응 비어 있음" }));
        addScore(ch.sub_id, ch.suspect_scores);
        for (const o of ch.quiz_options || []) addScore(o.sub_id, o.suspect_scores);
        if (ch.follow_up) {
          addScore(ch.follow_up.sub_id, ch.follow_up.suspect_scores);
          for (const w of ch.follow_up.witnesses || []) addScore(w.sub_id, w.suspect_scores);
        }
      }
      for (const ch of attachedChoices) addScore(ch.sub_id, ch.suspect_scores);
      const totalText = scoreText(total);
      if (totalText) metaPills.push(el("span", { class: "node-pill", text: `🎯 ${totalText}`, title: "이 진술에서 얻는 의심 점수의 합계" }));

      const embeddedChoiceList =
        attachedChoices.length > 0
          ? el(
              "div",
              { class: "node-choice-list" },
              attachedChoices.map((ch) => {
                const curQ = getFieldValue(sess.file, ch.sub_id, "question", ch.question);
                return el("div", { class: "node-choice-item", title: ch.id }, [
                  el("div", { class: "node-choice-item-q", text: `💬 ${curQ || "(질문 비어 있음)"}` }),
                ]);
              })
            )
          : null;

      const blockBtn = el(
        "button",
        {
          type: "button",
          class: `node-block${curHidden ? " is-hidden-node" : ""}${isSelected ? " selected" : ""}`,
          dataset: { nodeSub: st.sub_id },
          onClick: () => {
            state.selectedInterviewNode = isSelected
              ? null
              : { sessionIdx: state.interviewSubTab, type: "statement", subId: st.sub_id };
            renderWorkspace();
          },
        },
        [
          el("div", { class: "node-block-head" }, [
            el("span", {
              class: `tag ${curHidden ? "tag-warn" : "tag-ev"}`,
              text: curHidden ? `숨김 ${st.id}` : `진술 ${st.id}`,
            }),
            curBlocks ? el("span", { class: "tag tag-warn", text: "🔒 반박 필수" }) : null,
            isSecret ? el("span", { class: "tag tag-ok", text: "⭐ 비밀" }) : null,
            curWithheld > 0 ? el("span", { class: "tag tag-warn", text: "🤐 태도 조건", title: withholdText(curWithheld) }) : null,
            dirty ? el("span", { class: "node-dirty-dot", title: "수정됨" }) : null,
          ]),
          el("div", {
            class: `node-block-preview${curLine ? "" : " empty"}`,
            text: curLine || "(대사 비어 있음)",
          }),
          el("div", { class: "node-block-meta" }, metaPills),
          embeddedChoiceList,
        ]
      );

      // Collect unlocked hidden children (from challenges AND attached choices) as visual branches underneath
      const branchItems = [];
      for (const ch of challenges) {
        const curClueId = getFieldValue(sess.file, ch.sub_id, "clue_id", ch.clue_id || "");
        for (const curRevId of revealIds(ch)) {
          const child = stmtById.has(curRevId) && !nodeVisited.has(curRevId) ? stmtById.get(curRevId) : null;
          const childHidden = child ? Boolean(getFieldValue(sess.file, child.sub_id, "is_hidden", child.is_hidden)) : false;
          if (child && childHidden) {
            const childTree = buildStatementNodeTree(child, depth + 1, { parentId: st.id, clueId: curClueId });
            if (childTree) {
              branchItems.push(
                el("div", { class: "node-branch-item" }, [
                  el("div", {
                    class: "node-branch-pill",
                    text: `↳ ${st.id} 반박 성공 → 열림`,
                  }),
                  childTree,
                ])
              );
            }
          }
        }
      }
      for (const ch of attachedChoices) {
        const curRevId = getFieldValue(sess.file, ch.sub_id, "reveal_statement_id", ch.reveal_statement_id || "");
        const child = curRevId && stmtById.has(curRevId) && !nodeVisited.has(curRevId) ? stmtById.get(curRevId) : null;
        const childHidden = child ? Boolean(getFieldValue(sess.file, child.sub_id, "is_hidden", child.is_hidden)) : false;
        if (child && childHidden) {
          const childTree = buildStatementNodeTree(child, depth + 1, { parentId: st.id, clueId: ch.id });
          if (childTree) {
            branchItems.push(
              el("div", { class: "node-branch-item" }, [
                el("div", {
                  class: "node-branch-pill",
                  text: `↳ ${st.id} 기자 질문 → 열림`,
                }),
                childTree,
              ])
            );
          }
        }
      }

      return el("div", { class: "node-flow-item" }, [
        isSelected && !linkedHiddenIds.has(st.id)
          ? el("button", { type: "button", class: "node-insert", text: "+", title: "바로 다음에 진술 넣기", "aria-label": "바로 다음에 진술 넣기", onClick: () => addStatementAfter(st) })
          : null,
        blockBtn,
        branchItems.length > 0 ? el("div", { class: "node-branch-group" }, branchItems) : null,
      ]);
    }

    const flowNodes = [];
    for (const st of sess.statements) {
      if (linkedHiddenIds.has(st.id)) continue;
      if (!statementOrDescendantMatches(st)) continue;
      const tree = buildStatementNodeTree(st, 0, null);
      if (tree) flowNodes.push(tree);
    }

    const flowEl = el("div", { class: "node-flow" });
    flowNodes.forEach((nodeEl, idx) => {
      if (idx > 0) flowEl.appendChild(el("div", { class: "node-arrow", "aria-hidden": "true" }));
      flowEl.appendChild(nodeEl);
    });

    canvasChildren.push(
      el("div", { class: "node-section-label", text: `🎙 진술 · 기자 질문 흐름 (${sess.statements.length}개 — 왼쪽부터 순서대로, 누르면 아래에서 편집)` }),
      flowNodes.length > 0
        ? flowEl
        : el("div", { class: "empty-state", style: "padding:24px;", text: "표시할 진술이 없어요." })
    );

    // Orphan hidden statements fallback
    const orphanTrees = [];
    for (const st of sess.statements) {
      if (nodeVisited.has(st.id)) continue;
      if (!statementOrDescendantMatches(st)) continue;
      const tree = buildStatementNodeTree(st, 0, null);
      if (tree) orphanTrees.push(tree);
    }
    if (orphanTrees.length > 0) {
      canvasChildren.push(
        el("div", { class: "node-section-label", style: "margin-top:18px;", text: `🔒 여는 조건이 없는 숨김 진술 (${orphanTrees.length}개)` }),
        el("div", { class: "node-flow", style: "gap:10px;" }, orphanTrees)
      );
    }

    // Only show unattached reporter choices if any exist (attached ones live inside their parent statement block)
    if (unattachedChoices.length > 0) {
      const visibleChoices = unattachedChoices.filter((c) => matchesSearch(c.id, c.question, c.answer_line));
      if (visibleChoices.length > 0) {
        const choiceGrid = el("div", { class: "node-grid" });
        for (const ch of visibleChoices) {
          orderedNodes.push({ type: "choice", subId: ch.sub_id, title: `안 붙은 질문 ${ch.id}`, ch });
          const isSelected = curSel && curSel.type === "choice" && curSel.subId === ch.sub_id;
          const curQ = getFieldValue(sess.file, ch.sub_id, "question", ch.question);
          const curRev = getFieldValue(sess.file, ch.sub_id, "reveal_statement_id", ch.reveal_statement_id || "");
          const dirty = hasSectionDirty(sess.file, ch.sub_id);

          choiceGrid.appendChild(
            el(
              "button",
              {
                type: "button",
                class: `node-block${isSelected ? " selected" : ""}`,
                dataset: { nodeSub: ch.sub_id },
                onClick: () => {
                  state.selectedInterviewNode = isSelected
                    ? null
                    : { sessionIdx: state.interviewSubTab, type: "choice", subId: ch.sub_id };
                  renderWorkspace();
                },
              },
              [
                el("div", { class: "node-block-head" }, [
                  el("span", { class: "tag tag-person", text: `질문 ${ch.id}` }),
                  curRev ? el("span", { class: "node-pill pill-warn", text: `↳ 열림: ${curRev}` }) : null,
                  dirty ? el("span", { class: "node-dirty-dot", title: "수정됨" }) : null,
                ]),
                el("div", {
                  class: `node-block-preview${curQ ? "" : " empty"}`,
                  text: curQ || "(질문 비어 있음)",
                }),
              ]
            )
          );
        }
        canvasChildren.push(
          el("div", { class: "node-section-label", style: "margin-top:20px;", text: `💬 진술에 안 붙은 기자 질문 (${visibleChoices.length}개)` }),
          choiceGrid
        );
      }
    }

    // Resolve selected node for bottom inspector
    const selIdx = curSel
      ? orderedNodes.findIndex((n) => n.type === curSel.type && n.subId === curSel.subId)
      : -1;
    const selEntry = selIdx >= 0 ? orderedNodes[selIdx] : null;
    let inspectorContent = null;
    let inspectorBadges = [];
    if (selEntry) {
      if (selEntry.type === "common") {
        inspectorContent = renderCommonLinesCard();
        inspectorBadges = [];
      } else if (selEntry.type === "statement") {
        inspectorContent = renderStatementCard(selEntry.st, selEntry.depth, selEntry.parentInfo, {
          includeNestedChildren: false,
        });
        inspectorBadges = [];
      } else if (selEntry.type === "choice") {
        inspectorContent = renderChoiceCard(selEntry.ch);
        inspectorBadges = [];
      }
    }

    const inspector = createBottomInspector({
      hideCardHeader: true,
      title: selEntry ? selEntry.title : "",
      badges: inspectorBadges,
      content: inspectorContent,
      onPrev:
        selIdx > 0
          ? () => {
              const prev = orderedNodes[selIdx - 1];
              state.selectedInterviewNode = { sessionIdx: state.interviewSubTab, type: prev.type, subId: prev.subId };
              renderWorkspace();
            }
          : null,
      onNext:
        selIdx >= 0 && selIdx < orderedNodes.length - 1
          ? () => {
              const next = orderedNodes[selIdx + 1];
              state.selectedInterviewNode = { sessionIdx: state.interviewSubTab, type: next.type, subId: next.subId };
              renderWorkspace();
            }
          : null,
      onClose: () => {
        state.selectedInterviewNode = null;
        renderWorkspace();
      },
    });

    frag.appendChild(
      el("div", { class: `node-workspace${inspector.classList.contains("is-empty") ? "" : " has-selection"}` }, [
        createNodeCanvas(`interview:${state.interviewSubTab}`, canvasChildren),
        inspector,
      ])
    );

    return frag;
  }

  function createEvidenceListField({ file, section, prop, label, original, onAfterChange, addText = "+ 정답 증거 추가" }) {
    const origArr = Array.isArray(original) ? original : [];
    const wrapper = el("div", { class: "sub-block", style: "background:#f6f1e7;" });

    function renderList() {
      wrapper.innerHTML = "";
      const currentArr = [...getFieldValue(file, section, prop, origArr)];
      const dirty = isFieldDirty(file, section, prop);

      const revertBtn = el("button", {
        class: "revert-btn",
        text: "↺ 되돌리기",
        type: "button",
        style: dirty ? "" : "display:none",
        onClick: () => {
          setFieldValue(file, section, prop, [...origArr], origArr, "string_name_array");
          renderList();
          onAfterChange?.();
        },
      });

      const addBtn = el("button", {
        class: "btn btn-ghost btn-sm",
        text: addText,
        type: "button",
        onClick: () =>
          openEvidencePicker({
            title: `${splitDevLabel(label).text} — 추가할 증거`,
            includeQuiz: true,
            onPick: (id) => {
              if (!id) return;
              const next = [...getFieldValue(file, section, prop, origArr), id];
              setFieldValue(file, section, prop, next, origArr, "string_name_array");
              renderList();
              onAfterChange?.();
            },
          }),
      });

      wrapper.appendChild(
        el("div", { class: "field-label-bar" }, [
          el("span", { class: "field-label", text: `${splitDevLabel(label).text} (${currentArr.length}개)` }),
          el("div", { class: "field-meta" }, [revertBtn, addBtn]),
        ])
      );

      if (currentArr.length === 0) {
        wrapper.appendChild(
          el("div", { style: "font-size:12px; color:var(--ink-muted);", text: `연결된 증거가 없어요. '${addText}'를 눌러 추가하세요.` })
        );
        return;
      }

      const listEl = el("div", { class: "line-list" });
      currentArr.forEach((evId, idx) => {
        const sel = createEvidenceButton({
          value: evId,
          placeholder: "정답 증거 고르기",
          onClick: () =>
            openEvidencePicker({
              title: `${splitDevLabel(label).text} #${idx + 1}`,
              current: evId,
              includeQuiz: true,
              onPick: (id) => {
                if (!id) return;
                const next = [...getFieldValue(file, section, prop, origArr)];
                next[idx] = id;
                setFieldValue(file, section, prop, next, origArr, "string_name_array");
                renderList();
                onAfterChange?.();
              },
            }),
        });

        const delBtn = el("button", {
          class: "line-del-btn",
          text: "×",
          type: "button",
          title: "이 증거 제거",
          onClick: () => {
            const next = [...getFieldValue(file, section, prop, origArr)];
            next.splice(idx, 1);
            setFieldValue(file, section, prop, next, origArr, "string_name_array");
            renderList();
            onAfterChange?.();
          },
        });

        listEl.appendChild(
          el("div", { class: "line-item" }, [
            el("span", { class: "line-idx", text: `#${idx + 1}` }),
            el("div", { class: "line-item-body" }, [sel]),
            delBtn,
          ])
        );
      });
      wrapper.appendChild(listEl);
    }

    renderList();
    return wrapper;
  }

  // 법정 화면(속기록 종이) 맨 위에 적히는 글. 모든 회차가 같이 써요
  function renderTranscriptCard() {
    const court = state.data.court;
    const field = (prop, label) =>
      createTextField({ file: court.file, section: "__resource__", prop, label, original: court[prop], multiline: false, limit: LIMITS.short });
    return el("div", { class: "card" }, [
      el("div", { class: "card-header" }, [
        el("div", { class: "card-title-row" }, [el("span", { class: "card-title", text: "속기록 종이 맨 위" })]),
        el("span", { class: "card-subtitle", text: "모든 회차가 같이 써요" }),
      ]),
      el("div", { class: "card-body" }, [
        field("transcript_title", "속기록 제목 (transcript_title)"),
        field("transcript_round_format", "제목 아래 회차 줄 — %d 자리에 회차 숫자가 들어가요 (transcript_round_format)"),
      ]),
    ]);
  }

  // 펼친 서류철의 글. 왼쪽 장(제출 기록)과 발동 블록에 나와요
  function renderCourtScreenCard() {
    const screen = state.data.court.screen;
    const field = (section, prop, label, original, multiline = false) =>
      createTextField({ file: screen.file, section, prop, label, original, multiline, limit: multiline ? LIMITS.dialogue : LIMITS.short });
    const clueName = (id) => {
      const clue = state.data.clues.find((c) => c.id === id);
      return clue ? clue.display_name : id;
    };
    const card = (title, subtitle, body) =>
      el("div", { class: "card" }, [
        el("div", { class: "card-header" }, [
          el("div", { class: "card-title-row" }, [el("span", { class: "card-title", text: title })]),
          el("span", { class: "card-subtitle", text: subtitle }),
        ]),
        el("div", { class: "card-body" }, body),
      ]);
    return el("div", {}, [
      card("서류철 화면의 글", "모든 회차가 같이 써요",
        window.TresCore.COURT_SCREEN_TEXTS.map(([prop, label]) => field("__resource__", prop, `${label} (${prop})`, screen.texts[prop]))),
      card("증거 카드의 짧은 이름", "카드 한 줄은 한글 7자쯤이에요",
        screen.cards.flatMap((c) => [
          field(c.sub_id, "card_name", `${clueName(c.clue_id)} — 짧은 이름`, c.card_name),
          field(c.sub_id, "fact_line", `${clueName(c.clue_id)} — 발동 블록 한 줄. 비워 두면 증거의 설명을 써요`, c.fact_line, true),
        ])),
    ]);
  }

  // 피고인이 자백하는 조건: 피고인의 증거 + 먼저 무너져야 하는 증언의 증거 (저장 전 화면의 값)
  function confessionClueIds(stageIndex, seen = new Set()) {
    const court = state.data.court;
    const st = court.stages[stageIndex];
    if (!st || seen.has(stageIndex)) return [];
    seen.add(stageIndex);
    const own = getFieldValue(court.file, st.sub_id, "correct_clue_ids", st.correct_clue_ids) || [];
    const before = Number(getFieldValue(court.file, st.sub_id, "requires_broken_stage", st.requires_broken_stage ?? -1));
    return before >= 0 ? [...own, ...confessionClueIds(before, seen)] : [...own];
  }

  // 노멀 결말(법정이 열려야 하고 원고지는 보지 않는, 필요 증거가 있는 엔딩)과 자백 조건이 어긋나면 알려 줘요
  function confessionWarnings() {
    const court = state.data.court;
    const value = (ed, prop, orig) => getFieldValue(court.file, ed.sub_id, prop, orig);
    const defendants = court.stages
      .map((st, i) => (getFieldValue(court.file, st.sub_id, "is_key_witness", Boolean(st.is_key_witness)) ? i : -1))
      .filter((i) => i >= 0);
    const confession = new Set(defendants.flatMap((i) => confessionClueIds(i)));
    if (!confession.size) return [];
    const warnings = [];
    for (const ed of court.endings) {
      if (ed.is_unlisted) continue;
      if (!value(ed, "requires_culprit_caught", Boolean(ed.requires_culprit_caught))) continue;
      if (value(ed, "requires_manuscript_correct", Boolean(ed.requires_manuscript_correct))) continue;
      const required = value(ed, "required_clue_ids", ed.required_clue_ids || []) || [];
      if (!required.length) continue;
      const title = value(ed, "title", ed.title);
      const notRequired = [...confession].filter((id) => !required.includes(id));
      const extra = required.filter((id) => !confession.has(id));
      if (notRequired.length) {
        warnings.push(`피고인이 자백하려면 필요한데 '${title}' 결말에는 없어요: ${evidenceNames(notRequired)}`);
      }
      if (extra.length) {
        warnings.push(`'${title}' 결말에는 필요한데 자백 조건에는 없어요: ${evidenceNames(extra)}`);
      }
    }
    return warnings;
  }

  function renderConfessionWarning() {
    const warnings = confessionWarnings();
    if (!warnings.length) return null;
    return el("div", { class: "confession-warning", role: "alert" }, [
      el("div", { text: "⚠ 법정에서 자백하는 조건과 노멀 결말의 필요 증거가 어긋나요. 무너지는 장면과 결말이 다르게 나올 수 있어요." }),
      ...warnings.map((text) => el("div", { text })),
    ]);
  }

  // 증거마다 한 줄인 칸 하나(글과 흔들림 체크). 줄 번호가 증거 목록의 순서예요
  function clueLineCell(st, prop, count, idx, placeholder) {
    const file = state.data.court.file;
    const orig = st[prop] || [];
    const ta = el("textarea", { class: "field-input", rows: 2, placeholder, style: "font-size:12px;" });
    ta.dataset.fkey = `${editKey(file, st.sub_id, prop)}|${idx}`;
    ta.value = (getFieldValue(file, st.sub_id, prop, orig) || [])[idx] || "";
    ta.addEventListener("change", () => {
      // 표를 그린 뒤 다른 칸을 고쳤을 수 있으니 지금 값에서 시작해요
      const next = [...getFieldValue(file, st.sub_id, prop, orig)];
      while (next.length < count) next.push("");
      next[idx] = ta.value;
      setFieldValue(file, st.sub_id, prop, next, orig, "string_array", "Array[String]");
    });
    const shakeProp = `${prop}_shake`;
    const origMarks = st[shakeProp] || [];
    const marksNow = () => getFieldValue(file, st.sub_id, shakeProp, origMarks);
    const shakeCheck = createShakeCheck(`${editKey(file, st.sub_id, shakeProp)}|${idx}`, marksNow().includes(idx), (on) => {
      const others = marksNow().filter((i) => i !== idx);
      setFieldValue(file, st.sub_id, shakeProp, (on ? [...others, idx] : others).sort((a, b) => a - b), origMarks, "int_array");
    });
    return [ta, shakeCheck];
  }

  // 증거 목록이 바뀌면 증거마다 적은 줄도 그 증거를 따라가요. prev는 바뀌기 전 목록
  function realignClueLines(st, listProp, prev, props) {
    const file = state.data.court.file;
    const origIds = st[listProp] || [];
    const next = getFieldValue(file, st.sub_id, listProp, origIds) || [];
    for (const prop of props) {
      const orig = st[prop] || [];
      const cur = getFieldValue(file, st.sub_id, prop, orig) || [];
      const shakeProp = `${prop}_shake`;
      const origMarks = st[shakeProp] || [];
      const marks = getFieldValue(file, st.sub_id, shakeProp, origMarks);
      if (!cur.length && !orig.length) continue;
      const from = next.map((id, i) => {
        const at = prev.indexOf(id);
        // 그 자리에서 다른 증거로 바꾼 것이면 글을 남겨 고쳐 쓰게 해요
        return at >= 0 ? at : next.length === prev.length && !next.includes(prev[i]) ? i : -1;
      });
      const moved = from.map((at, i) => (at >= 0 ? cur[at] || "" : orig[origIds.indexOf(next[i])] || ""));
      const shakes = from.flatMap((at, i) => ((at >= 0 ? marks.includes(at) : origMarks.includes(origIds.indexOf(next[i]))) ? [i] : []));
      setFieldValue(file, st.sub_id, prop, moved, orig, "string_array", "Array[String]");
      setFieldValue(file, st.sub_id, shakeProp, shakes, origMarks, "int_array");
    }
  }

  function renderCourtTab() {
    const court = state.data.court;
    const frag = document.createDocumentFragment();
    const courtTitle = {
      stages: [`법정 ${state.courtRound}회차`, "증인의 증언과, 그 증언을 무너뜨리는 증거, 검사와 증인의 대사예요."],
      endings: ["엔딩", "엔딩마다 나오는 조건과 본문이에요."],
      investigation: ["수사 발표", "면담이 끝나고 경찰이 누구를 지목하는지, 그때 무엇이라고 발표하는지 정해요."],
    }[state.courtSubTab];
    frag.appendChild(
      el("div", { class: "section-header" }, [
        el("div", {}, [
          el("h2", { text: courtTitle[0] }),
          el("p", { class: "section-desc", text: courtTitle[1] }),
        ]),
        state.courtSubTab === "stages" ? createViewModeSwitcher() : null,
      ])
    );

    if (state.courtSubTab === "stages") {
      const allEvOpts = getAllEvidenceOptions();
      frag.appendChild(renderTranscriptCard());
      frag.appendChild(renderCourtScreenCard());
      frag.appendChild(
        el("div", { style: "display:flex; gap:8px; margin-bottom:14px;" }, [
          el("button", {
            class: "btn btn-primary btn-sm",
            text: "+ 증인 추가",
            onClick: () => {
              const subId = nextUniqueSubId("Stage", court.stages.map((s) => s.sub_id));
              const lastRound = state.courtRound;
              const firstEv = allEvOpts[0] ? [allEvOpts[0].id] : [];
              const newStage = {
                sub_id: subId,
                round_number: lastRound,
                witness_name: "새 증인",
                call_reason_line: "",
                testimony_text: "",
                prosecutor_line_broken: "",
                evidence_lines: [],
                optional_evidence_lines: [],
                fallback_evidence_lines: [],
                missing_lines: [],
                has_missing_lines: false,
                prosecutor_line_standing: "",
                correct_line: "",
                link_line: "",
                wrong_line: "",
                correct_clue_ids: firstEv,
              };
              court.stages.push(newStage);
              pushStructuralOp({
                op: "add_court_stage",
                file: court.file,
                sub_id: subId,
                round_number: lastRound,
                witness_name: newStage.witness_name,
                testimony_text: "",
                correct_clue_ids: firstEv,
                prosecutor_line_broken: "",
                prosecutor_line_standing: "",
                correct_line: "",
                wrong_line: "",
              });
              state.selectedCourtStageSubId = subId;
              renderWorkspace();
              showToast("새 증인을 맨 아래에 추가했어요.", "ok");
            },
          }),
        ])
      );

      const roundOpts = [1, 2, 3, 4].map((n) => ({ value: n, label: `${n}회차` }));

      const visibleStages = court.stages.filter((st) =>
        courtRoundOf(st) === state.courtRound &&
        matchesSearch(
          st.witness_name,
          st.call_reason_line,
          st.link_line,
          st.testimony_text,
          st.prosecutor_line_broken,
          st.evidence_lines,
          st.optional_evidence_lines,
          st.fallback_evidence_lines,
          st.prosecutor_line_standing,
          st.correct_line,
          st.wrong_line,
          st.missing_lines,
          st.correct_clue_ids,
          st.optional_clue_ids,
          st.fallback_wrong_line,
          ...(st.evolutions || []).flatMap((ev) => [ev.display_name, ev.content_line, ev.prosecutor_line])
        )
      );

      // 증거가 감정서로 바뀌는 장면 (스토리 136)
      function renderEvolutionBlock(st, ev) {
        const boardIds = [
          ...(getFieldValue(court.file, st.sub_id, "correct_clue_ids", st.correct_clue_ids) || []),
          ...(getFieldValue(court.file, st.sub_id, "optional_clue_ids", st.optional_clue_ids || []) || []),
        ];
        const source = getFieldValue(court.file, ev.sub_id, "clue_id", ev.clue_id);
        if (source && !boardIds.includes(source)) boardIds.push(source);
        const name = getFieldValue(court.file, ev.sub_id, "display_name", ev.display_name);
        const line = (prop, label, extra = {}) =>
          createTextField({ file: court.file, section: ev.sub_id, prop, label, original: ev[prop], ...extra });
        return el("div", { class: "sub-block", style: "background:#faf6ee;", dataset: { evolution: ev.sub_id } }, [
          el("div", { class: "field-label", style: "margin-bottom:4px;", text: `감정서: ${name || "(이름 없음)"} — 증거가 터진 뒤 감정서로 바뀌며 한 번 더 터져요` }),
          createSelectField({
            file: court.file,
            section: ev.sub_id,
            prop: "clue_id",
            label: "감정서로 바뀌는 증거 (clue_id)",
            original: ev.clue_id,
            options: boardIds.map((id) => ({ value: id, label: `${evidenceNames([id])} (${id})` })),
          }),
          createEvidenceListField({
            file: court.file,
            section: ev.sub_id,
            prop: "required_clue_ids",
            label: "함께 냈어야 하는 증거 — 하나라도 안 냈으면 원래 증거로만 터져요. 비워 두면 조건이 없어요 (required_clue_ids)",
            original: ev.required_clue_ids,
            addText: "+ 필요한 증거 추가",
          }),
          line("display_name", "감정서 이름 (display_name)", { multiline: false, limit: LIMITS.short }),
          line("content_line", "감정서 내용 한 줄 (content_line)"),
          line("prosecutor_line", "감정서가 터진 뒤 검사의 말 (prosecutor_line)", { shake: Boolean(ev.prosecutor_line_shake) }),
        ]);
      }

      function renderCourtStageCard(st) {
        const curRound = Number(getFieldValue(court.file, st.sub_id, "round_number", st.round_number));
        const curWitness = getFieldValue(court.file, st.sub_id, "witness_name", st.witness_name);
        const curClues = getFieldValue(court.file, st.sub_id, "correct_clue_ids", st.correct_clue_ids);
        const curKeyWitness = Boolean(getFieldValue(court.file, st.sub_id, "is_key_witness", Boolean(st.is_key_witness)));
        const correctIds = [...(curClues || [])];
        const optionalIds = [...(getFieldValue(court.file, st.sub_id, "optional_clue_ids", st.optional_clue_ids || []) || [])];
        const waitsForStage = Number(getFieldValue(court.file, st.sub_id, "requires_broken_stage", st.requires_broken_stage ?? -1)) >= 0;
        const kwCb = el("input", { type: "checkbox", checked: curKeyWitness });
        kwCb.addEventListener("change", () => {
          setFieldValue(court.file, st.sub_id, "is_key_witness", kwCb.checked, Boolean(st.is_key_witness), "bool");
          renderWorkspace();
        });

        return el("div", { class: "card" }, [
          el("div", { class: "card-header" }, [
            el("div", { class: "card-title-group" }, [
              el("span", { class: "tag tag-ev", text: `${curRound}회차` }),
              curKeyWitness ? el("span", { class: "tag tag-warn", text: "⭐ 핵심 증인" }) : null,
              el("h3", { class: "card-title", text: `${curKeyWitness ? "피고인" : "증인"}: ${curWitness || "(이름 없음)"}` }),
              el("span", { class: "tag tag-id", text: evidenceNames(curClues) || "증거 안 정함", title: curClues.join(", ") }),
            ]),
            el("button", {
              class: "btn btn-danger-ghost btn-sm",
              text: "증인 삭제",
              onClick: () => {
                if (!confirm(`"${curWitness}" 증언(${st.sub_id})을 삭제할까요?`)) return;
                const idx = court.stages.indexOf(st);
                if (idx >= 0) court.stages.splice(idx, 1);
                if (state.selectedCourtStageSubId === st.sub_id) state.selectedCourtStageSubId = null;
                pushStructuralOp({ op: "remove_court_stage", file: court.file, sub_id: st.sub_id });
                renderWorkspace();
              },
            }),
          ]),
          el("div", { class: "card-body" }, [
            el("label", { class: "checkbox-row", style: "font-size:12px; color:var(--ink-soft);" }, [
              kwCb,
              el("span", { text: "⭐ 핵심 증인 — 법정에 피고인으로 나와요" }),
            ]),
            createSelectField({
              file: court.file,
              section: st.sub_id,
              prop: "round_number",
              label: "법정 회차 (round_number)",
              original: st.round_number,
              options: roundOpts,
              kind: "int",
              onAfterChange: () => renderWorkspace(),
            }),
            createTextField({
              file: court.file,
              section: st.sub_id,
              prop: "witness_name",
              label: "증인 이름 (witness_name)",
              original: st.witness_name,
              multiline: false,
              limit: LIMITS.short,
            }),
            createEvidenceListField({
              file: court.file,
              section: st.sub_id,
              prop: "correct_clue_ids",
              label: "이 증언을 무너뜨리는 증거 (correct_clue_ids)",
              original: st.correct_clue_ids,
              onAfterChange: () => {
                realignClueLines(st, "correct_clue_ids", correctIds, ["evidence_lines", "fallback_evidence_lines", "missing_lines", "missing_wrong_lines", "fallback_missing_lines"]);
                renderWorkspace();
              },
            }),
            createEvidenceListField({
              file: court.file,
              section: st.sub_id,
              prop: "optional_clue_ids",
              label: "없어도 무너지는 증거 — 냈으면 위 증거 뒤에 발동해요. 안 냈으면 카드만 '미제출'이에요 (optional_clue_ids)",
              original: st.optional_clue_ids || [],
              onAfterChange: () => {
                realignClueLines(st, "optional_clue_ids", optionalIds, ["optional_evidence_lines"]);
                renderWorkspace();
              },
            }),
            ...(st.evolutions || []).map((ev) => renderEvolutionBlock(st, ev)),
            curKeyWitness ? renderConfessionWarning() : null,
            createTextField({
              file: court.file,
              section: st.sub_id,
              prop: "call_reason_line",
              label: `증언 전 ${curKeyWitness ? "검사" : "변호사"}의 한마디 — 이 사람을 왜 부르는지 말해요. 비워 두면 안 나와요 (call_reason_line)`,
              original: st.call_reason_line,
              shake: Boolean(st.call_reason_line_shake),
            }),
            createTextField({
              file: court.file,
              section: st.sub_id,
              prop: "testimony_text",
              label: "증인 증언 (testimony_text)",
              original: st.testimony_text,
              shake: Boolean(st.testimony_text_shake),
            }),
            correctIds.length + optionalIds.length === 0 ? null : el("div", { class: "sub-block", style: "background:#faf6ee;" }, [
              el("div", { class: "field-label", style: "margin-bottom:4px;", text: "증거를 꺼낼 때 검사의 말 (증거마다 한 줄)" }),
              el("div", { style: "font-size:12px; color:var(--ink-muted); margin-bottom:6px;", text: "플레이어가 낸 증거만 위에서부터 하나씩 나와요. 이 말이 끝나면 그 증거가 터지고 목록에서 사라져요. 다른 증거가 빠져도 자연스럽게 ‘이어서’, ‘마지막으로’ 같은 말은 쓰지 마세요." }),
              el("table", { class: "clue-matrix-table" }, [
                el("thead", {}, [el("tr", {}, [
                  el("th", { text: "증거" }),
                  el("th", { text: "검사의 말" }),
                  waitsForStage ? el("th", { text: "먼저 무너져야 할 증언이 버텼을 때 (비우면 왼쪽 말)" }) : null,
                ])]),
                el("tbody", {}, [
                  ...correctIds.map((cid, idx) => el("tr", {}, [
                    el("td", {}, [el("span", { class: "tag", text: evidenceNames([cid]), title: cid })]),
                    el("td", {}, clueLineCell(st, "evidence_lines", correctIds.length, idx, "이 증거를 꺼내며 하는 말")),
                    waitsForStage ? el("td", {}, clueLineCell(st, "fallback_evidence_lines", correctIds.length, idx, "앞 증언이 버텼을 때 대신할 말")) : null,
                  ])),
                  ...optionalIds.map((cid, idx) => el("tr", {}, [
                    el("td", {}, [el("span", { class: "tag", text: evidenceNames([cid]), title: cid })]),
                    el("td", {}, clueLineCell(st, "optional_evidence_lines", optionalIds.length, idx, "이 증거를 꺼내며 하는 말")),
                    waitsForStage ? el("td", { text: "왼쪽과 같아요" }) : null,
                  ])),
                ]),
              ]),
            ]),
            createTextField({
              file: court.file,
              section: st.sub_id,
              prop: "prosecutor_line_broken",
              label: "증거를 다 꺼낸 뒤 검사의 마무리 말 — 비워 두면 안 나와요 (prosecutor_line_broken)",
              original: st.prosecutor_line_broken,
              shake: Boolean(st.prosecutor_line_broken_shake),
              limit: LIMITS.description,
            }),
            createSelectField({
              file: court.file,
              section: st.sub_id,
              prop: "requires_broken_stage",
              label: "먼저 무너져야 하는 증언 — 그 증언이 버티면 이 사람도 버텨요 (requires_broken_stage)",
              original: st.requires_broken_stage ?? -1,
              kind: "int",
              options: [
                { value: -1, label: "없음 (-1)" },
                ...court.stages.map((cst, idx) => ({
                  value: idx,
                  label: `법정 ${cst.round_number}회차 · ${cst.witness_name || "이름 없음"}`,
                })),
              ],
              onAfterChange: () => renderWorkspace(),
            }),
            createTextField({
              file: court.file,
              section: st.sub_id,
              prop: "fallback_prosecutor_line_broken",
              label: "증거는 다 있는데 먼저 무너져야 할 증언이 버텼을 때의 마무리 말 — 비워 두면 위 마무리 말 (fallback_prosecutor_line_broken)",
              original: st.fallback_prosecutor_line_broken || "",
              shake: Boolean(st.fallback_prosecutor_line_broken_shake),
              limit: LIMITS.description,
            }),
            createTextField({
              file: court.file,
              section: st.sub_id,
              prop: "fallback_wrong_line",
              label: "그 검사의 말에 빠져나가는 대답 — 비워 두면 '버틸 때 하는 말'이 나와요 (fallback_wrong_line)",
              original: st.fallback_wrong_line || "",
              shake: Boolean(st.fallback_wrong_line_shake),
            }),
            (() => {
              const clueIds = [...getFieldValue(court.file, st.sub_id, "correct_clue_ids", st.correct_clue_ids || [])];
              if (clueIds.length === 0) return null;
              return el("div", { class: "sub-block", style: "background:#faf6ee;" }, [
                el("div", { class: "field-label", style: "margin-bottom:4px;", text: "증거가 빠졌을 때의 대사 (증거마다 한 줄)" }),
                el("table", { class: "clue-matrix-table" }, [
                  el("thead", {}, [
                    el("tr", {}, [
                      el("th", { text: "빠진 증거" }),
                      el("th", { text: "검사의 말" }),
                      el("th", { text: "증인의 반박" }),
                      el("th", { text: "먼저 무너져야 할 증언이 버텼을 때" }),
                    ]),
                  ]),
                  el("tbody", {}, clueIds.map((cid, idx) =>
                    el("tr", {}, [
                      el("td", {}, [el("span", { class: "tag tag-id", text: `#${idx} ${cid}` })]),
                      el("td", {}, clueLineCell(st, "missing_lines", clueIds.length, idx, "이 증거가 없을 때 검사의 말")),
                      el("td", {}, clueLineCell(st, "missing_wrong_lines", clueIds.length, idx, "이 증거가 없을 때 증인의 반박")),
                      el("td", {}, clueLineCell(st, "fallback_missing_lines", clueIds.length, idx, "앞 증언이 버텼을 때 대신할 말")),
                    ])
                  )),
                ]),
              ]);
            })(),
            createTextField({
              file: court.file,
              section: st.sub_id,
              prop: "prosecutor_line_standing",
              label: "검사의 말 — 증거가 부족할 때 (prosecutor_line_standing)",
              original: st.prosecutor_line_standing,
              shake: Boolean(st.prosecutor_line_standing_shake),
            }),
            createTextField({
              file: court.file,
              section: st.sub_id,
              prop: "correct_line",
              label: "증인이 무너질 때 하는 말 (correct_line)",
              original: st.correct_line,
              shake: Boolean(st.correct_line_shake),
            }),
            // 피고인 뒤에는 게임에 나오지 않는 말이에요
            curKeyWitness ? null : createTextField({
              file: court.file,
              section: st.sub_id,
              prop: "link_line",
              label: "증인이 무너진 뒤 검사의 한마디 — 이 증언이 피고인과 무슨 상관인지 말해요. 비워 두면 안 나와요 (link_line)",
              original: st.link_line,
              shake: Boolean(st.link_line_shake),
            }),
            createTextField({
              file: court.file,
              section: st.sub_id,
              prop: "wrong_line",
              label: "증인이 버틸 때 하는 말 (wrong_line)",
              original: st.wrong_line,
              shake: Boolean(st.wrong_line_shake),
            }),
          ]),
        ]);
      }

      if (state.dialogueViewMode === "list") {
        for (const st of visibleStages) {
          frag.appendChild(renderCourtStageCard(st));
        }
      } else {
        // Node-Flow + Bottom Inspector mode (grouped by round)
        const roundMap = new Map();
        for (const st of visibleStages) {
          const r = Number(getFieldValue(court.file, st.sub_id, "round_number", st.round_number)) || 1;
          if (!roundMap.has(r)) roundMap.set(r, []);
          roundMap.get(r).push(st);
        }
        const sortedRounds = Array.from(roundMap.keys()).sort((a, b) => a - b);
        const orderedStages = sortedRounds.flatMap((r) => roundMap.get(r));
        const selectedStage = orderedStages.find((s) => s.sub_id === state.selectedCourtStageSubId) || null;
        const selectedIdx = selectedStage ? orderedStages.indexOf(selectedStage) : -1;

        const roundFlow = el("div", { class: "node-flow" });
        sortedRounds.forEach((roundNum, rIdx) => {
          if (rIdx > 0) roundFlow.appendChild(el("div", { class: "node-arrow", "aria-hidden": "true" }));
          const stList = roundMap.get(roundNum);
          const grid = el("div", { class: "node-round-stack" });
          for (const st of stList) {
            const isSelected = selectedStage && selectedStage.sub_id === st.sub_id;
            const curWitness = getFieldValue(court.file, st.sub_id, "witness_name", st.witness_name);
            const curTestimony = getFieldValue(court.file, st.sub_id, "testimony_text", st.testimony_text);
            const curClues = getFieldValue(court.file, st.sub_id, "correct_clue_ids", st.correct_clue_ids) || [];
            const curKeyWitness = Boolean(getFieldValue(court.file, st.sub_id, "is_key_witness", Boolean(st.is_key_witness)));
            const dirty = hasSectionDirty(court.file, st.sub_id);

            grid.appendChild(
              el(
                "button",
                {
                  type: "button",
                  class: `node-block${isSelected ? " selected" : ""}`,
                  dataset: { nodeSub: st.sub_id },
                  onClick: () => {
                    state.selectedCourtStageSubId = isSelected ? null : st.sub_id;
                    renderWorkspace();
                  },
                },
                [
                  el("div", { class: "node-block-head" }, [
                    el("span", { class: "tag tag-ev", text: `${roundNum}회차` }),
                    el("span", { class: "node-block-title", text: curWitness || "(증인 안 정함)" }),
                    curKeyWitness ? el("span", { class: "tag tag-warn", text: "⭐ 핵심" }) : null,
                    dirty ? el("span", { class: "node-dirty-dot", title: "수정됨" }) : null,
                  ]),
                  el("div", {
                    class: `node-block-preview${curTestimony ? "" : " empty"}`,
                    text: curTestimony || "(증언 비어 있음)",
                  }),
                  el("div", { class: "node-block-meta" }, [
                    el("span", {
                      class: `node-pill ${curClues.length > 0 ? "pill-accent" : ""}`,
                      text: curClues.length > 0 ? `🗂 정답 증거 ${curClues.length}개: ${evidenceNames(curClues)}` : "증거 안 정함",
                    }),
                  ]),
                ]
              )
            );
          }

          roundFlow.appendChild(
            el("div", { class: "node-round-group" }, [
              el("div", { class: "node-round-title", text: `⚖️ ${roundNum}회차 (${stList.length}명)` }),
              grid,
            ])
          );
        });

        const inspector = createBottomInspector({
          title: selectedStage
            ? `${getFieldValue(court.file, selectedStage.sub_id, "round_number", selectedStage.round_number)}회차 — ${getFieldValue(court.file, selectedStage.sub_id, "is_key_witness", Boolean(selectedStage.is_key_witness)) ? "피고인" : "증인"}: ${getFieldValue(court.file, selectedStage.sub_id, "witness_name", selectedStage.witness_name) || "(이름 없음)"}`
            : "",
          badges: selectedStage ? [el("span", { class: "tag tag-id", text: selectedStage.sub_id })] : [],
          content: selectedStage ? renderCourtStageCard(selectedStage) : null,
          onPrev:
            selectedIdx > 0
              ? () => {
                  state.selectedCourtStageSubId = orderedStages[selectedIdx - 1].sub_id;
                  renderWorkspace();
                }
              : null,
          onNext:
            selectedIdx >= 0 && selectedIdx < orderedStages.length - 1
              ? () => {
                  state.selectedCourtStageSubId = orderedStages[selectedIdx + 1].sub_id;
                  renderWorkspace();
                }
              : null,
          onClose: () => {
            state.selectedCourtStageSubId = null;
            renderWorkspace();
          },
        });

        frag.appendChild(
          el("div", { class: `node-workspace${inspector.classList.contains("is-empty") ? "" : " has-selection"}` }, [
            createNodeCanvas(`court:stages:${state.courtRound}`, [
              el("div", { class: "node-section-label", text: `⚖️ 증언 순서 (증인 ${visibleStages.length}명 — 누르면 아래에서 편집)` }),
              visibleStages.length > 0
                ? roundFlow
                : el("div", { class: "empty-state", style: "padding:24px;", text: "이 회차에는 증인이 없어요." }),
            ]),
            inspector,
          ])
        );
      }
    } else if (state.courtSubTab === "endings") {
      frag.appendChild(
        el("div", { class: "card", style: "background:#faf6ee;" }, [
          el("div", { class: "card-body", style: "font-size:13px; color:var(--ink-soft);" }, [
            el("div", { text: "📌 위에서부터 보면서 조건을 모두 채운 첫 엔딩이 나와요 (▲/▼로 순서 변경). 경찰이 엉뚱한 사람을 지목하면 목록과 상관없이 '범인을 놓친 엔딩'이 나와요." }),
          ]),
        ])
      );

      const confessionWarning = renderConfessionWarning();
      if (confessionWarning) frag.appendChild(confessionWarning);

      frag.appendChild(
        el("div", { style: "display:flex; gap:8px; margin-bottom:14px;" }, [
          el("button", {
            class: "btn btn-primary btn-sm",
            text: "+ 새 엔딩 추가",
            onClick: () => {
              const subId = nextUniqueSubId("Ending", court.endings.map((e) => e.sub_id));
              const edId = `ending_${court.endings.length + 1}`;
              const newEd = {
                sub_id: subId,
                id: edId,
                title: "새 엔딩",
                text: "",
                requires_culprit_caught: false,
                requires_manuscript_correct: false,
                required_clue_ids: [],
                allows_interview_return: false,
                is_unlisted: false,
              };
              court.endings.push(newEd);
              pushStructuralOp({
                op: "add_court_ending",
                file: court.file,
                sub_id: subId,
                ending_id: edId,
                title: newEd.title,
                text: "",
              });
              renderWorkspace();
              showToast("새 엔딩이 추가됐어요.", "ok");
            },
          }),
        ])
      );

      const normalEndings = court.endings.filter((e) => !e.is_unlisted);
      for (const ed of court.endings) {
        if (!matchesSearch(ed.id, ed.title, ed.text)) continue;
        const normIdx = normalEndings.indexOf(ed);
        const curCaught = Boolean(getFieldValue(court.file, ed.sub_id, "requires_culprit_caught", Boolean(ed.requires_culprit_caught)));
        const curManuscript = Boolean(getFieldValue(court.file, ed.sub_id, "requires_manuscript_correct", Boolean(ed.requires_manuscript_correct)));
        const curReqClues = getFieldValue(court.file, ed.sub_id, "required_clue_ids", ed.required_clue_ids || []);
        const curAllowRet = Boolean(getFieldValue(court.file, ed.sub_id, "allows_interview_return", Boolean(ed.allows_interview_return)));

        const makeBoolCb = (prop, origVal, curVal, text) => {
          const cb = el("input", { type: "checkbox", checked: curVal });
          cb.addEventListener("change", () => {
            setFieldValue(court.file, ed.sub_id, prop, cb.checked, Boolean(origVal), "bool");
            renderWorkspace();
          });
          return el("label", { class: "checkbox-row", style: "font-size:12px; color:var(--ink-soft);" }, [
            cb,
            el("span", { text }),
          ]);
        };

        const condSummary = ed.is_unlisted
          ? "경찰이 엉뚱한 사람을 지목하면 나와요"
          : [
              curCaught ? "진범 검거 필요" : "진범 검거와 상관없음",
              curManuscript ? "원고지 모두 정답" : null,
              curReqClues.length ? `필수 증거 ${curReqClues.length}개` : "필수 증거 없음",
            ].filter(Boolean).join(" · ");

        frag.appendChild(
          el("div", { class: "card" }, [
            el("div", { class: "card-header" }, [
              el("div", { class: "card-title-group" }, [
                ed.is_unlisted
                  ? el("span", { class: "tag tag-person", text: "범인을 놓친 엔딩" })
                  : el("span", { class: "tag tag-warn", text: `#${normIdx + 1} ${ed.id}` }),
                el("h3", { class: "card-title", text: ed.title }),
                el("span", { class: "tag tag-id", text: condSummary }),
              ]),
              el("div", { style: "display:flex; gap:4px; align-items:center;" }, [
                !ed.is_unlisted && normIdx > 0
                  ? el("button", {
                      class: "btn btn-ghost btn-sm",
                      text: "▲",
                      title: "우선순위 위로",
                      onClick: () => {
                        const i = court.endings.indexOf(ed);
                        const prev = normalEndings[normIdx - 1];
                        const pi = court.endings.indexOf(prev);
                        court.endings[i] = prev;
                        court.endings[pi] = ed;
                        pushStructuralOp({ op: "move_court_ending", file: court.file, sub_id: ed.sub_id, direction: -1 });
                        renderWorkspace();
                      },
                    })
                  : null,
                !ed.is_unlisted && normIdx >= 0 && normIdx < normalEndings.length - 1
                  ? el("button", {
                      class: "btn btn-ghost btn-sm",
                      text: "▼",
                      title: "우선순위 아래로",
                      onClick: () => {
                        const i = court.endings.indexOf(ed);
                        const next = normalEndings[normIdx + 1];
                        const ni = court.endings.indexOf(next);
                        court.endings[i] = next;
                        court.endings[ni] = ed;
                        pushStructuralOp({ op: "move_court_ending", file: court.file, sub_id: ed.sub_id, direction: 1 });
                        renderWorkspace();
                      },
                    })
                  : null,
                !ed.is_unlisted
                  ? el("button", {
                      class: "btn btn-danger-ghost btn-sm",
                      text: "엔딩 삭제",
                      onClick: () => {
                        if (!confirm(`엔딩 "${ed.title}" (${ed.sub_id})를 삭제할까요?`)) return;
                        const idx = court.endings.indexOf(ed);
                        if (idx >= 0) court.endings.splice(idx, 1);
                        pushStructuralOp({ op: "remove_court_ending", file: court.file, sub_id: ed.sub_id });
                        renderWorkspace();
                      },
                    })
                  : null,
              ]),
            ]),
            el("div", { class: "card-body" }, [
              !ed.is_unlisted
                ? el("div", { class: "sub-block", style: "background:#f6f1e7;" }, [
                    el("div", { style: "display:flex; flex-direction:column; gap:8px;" }, [
                      makeBoolCb("requires_culprit_caught", ed.requires_culprit_caught, curCaught, "🕵️ 진범 검거 필요 (requires_culprit_caught)"),
                      makeBoolCb("requires_manuscript_correct", ed.requires_manuscript_correct, curManuscript, "📝 원고지 모두 정답 (requires_manuscript_correct)"),
                      createEvidenceListField({
                        file: court.file,
                        section: ed.sub_id,
                        prop: "required_clue_ids",
                        label: "필요 증거 — 모두 법정에 제출돼야 함 (required_clue_ids)",
                        original: ed.required_clue_ids || [],
                        onAfterChange: () => renderWorkspace(),
                      }),
                      makeBoolCb("allows_interview_return", ed.allows_interview_return, curAllowRet, "↺ 면담으로 돌아가기 버튼 표시 (allows_interview_return)"),
                    ]),
                  ])
                : el("div", { class: "sub-block", style: "background:#f6f1e7;" }, [
                    makeBoolCb("allows_interview_return", ed.allows_interview_return, curAllowRet, "↺ 면담으로 돌아가기 버튼 표시 (allows_interview_return)"),
                  ]),
              createTextField({
                file: court.file,
                section: ed.sub_id,
                prop: "title",
                label: "엔딩 제목 (title)",
                original: ed.title,
                multiline: false,
                limit: LIMITS.short,
              }),
              createTextField({
                file: court.file,
                section: ed.sub_id,
                prop: "text",
                label: "엔딩 본문 (text)",
                original: ed.text,
                multiline: true,
                limit: LIMITS.ending,
              }),
            ]),
          ])
        );
      }
    } else if (court.investigation) {
      const inv = court.investigation;
      const mainSess = (state.data.interviews && state.data.interviews.sessions || [])[0] || null;
      const mainStmts = mainSess ? mainSess.statements : [];
      const curMinCulprit = Number(getFieldValue(court.file, inv.sub_id, "min_culprit_evidence", inv.min_culprit_evidence || 1));
      const minCulpritInput = el("input", {
        class: "field-input",
        type: "number",
        min: 1,
        max: 20,
        value: String(curMinCulprit),
        style: "max-width:110px;",
      });
      minCulpritInput.addEventListener("change", () => {
        const val = Math.max(1, parseInt(minCulpritInput.value, 10) || 1);
        setFieldValue(court.file, inv.sub_id, "min_culprit_evidence", val, inv.min_culprit_evidence || 1, "int");
        renderWorkspace();
      });

      // Secret statement multi-picker (synced bidirectionally with interview tab)
      const origSecrets = Array.isArray(inv.secret_statement_ids) ? inv.secret_statement_ids : [];
      const secretBox = el("div", { class: "sub-block", style: "background:#fdf6e9; border-left:4px solid var(--accent);" });
      const renderSecretPicker = () => {
        secretBox.innerHTML = "";
        const curSec = [...getFieldValue(court.file, inv.sub_id, "secret_statement_ids", origSecrets)];
        secretBox.appendChild(
          el("div", { class: "field-label-bar" }, [
            el("span", { class: "field-label", text: `🔑 비밀 진술 (${curSec.length}개 · 면담 화면에서도 바뀜)` }),
            el("button", {
              class: "btn btn-ghost btn-sm",
              text: "+ 비밀 진술 추가",
              type: "button",
              onClick: () => {
                const candidate = mainStmts.find((s) => !curSec.includes(s.id));
                const next = [...curSec, candidate ? candidate.id : ""];
                setFieldValue(court.file, inv.sub_id, "secret_statement_ids", next, origSecrets, "string_name_array");
                renderSecretPicker();
              },
            }),
          ])
        );
        if (curSec.length === 0) {
          secretBox.appendChild(el("div", { style: "font-size:12px; color:var(--ink-muted);", text: "정해 둔 비밀 진술이 없어요." }));
          return;
        }
        const listEl = el("div", { class: "line-list" });
        curSec.forEach((sid, idx) => {
          const opts = mainStmts.map((s) => {
            const lineTxt = (getFieldValue(mainSess.file, s.sub_id, "line", s.line) || "").slice(0, 32);
            return { value: s.id, label: `진술 ${s.id}${s.is_hidden ? " [숨김]" : ""}: ${lineTxt}` };
          });
          if (sid && !opts.some((o) => o.value === sid)) opts.unshift({ value: sid, label: `[목록에 없음] ${sid}` });
          opts.unshift({ value: "", label: "(면담 진술 선택)" });
          const sel = el(
            "select",
            { class: "field-input" },
            opts.map((o) => el("option", { value: o.value, text: o.label, selected: o.value === sid }))
          );
          sel.addEventListener("change", () => {
            const next = [...getFieldValue(court.file, inv.sub_id, "secret_statement_ids", origSecrets)];
            next[idx] = sel.value;
            setFieldValue(court.file, inv.sub_id, "secret_statement_ids", next, origSecrets, "string_name_array");
            renderSecretPicker();
          });
          const delBtn = el("button", {
            class: "line-del-btn",
            text: "×",
            type: "button",
            title: "제거",
            onClick: () => {
              const next = [...getFieldValue(court.file, inv.sub_id, "secret_statement_ids", origSecrets)];
              next.splice(idx, 1);
              setFieldValue(court.file, inv.sub_id, "secret_statement_ids", next, origSecrets, "string_name_array");
              renderSecretPicker();
            },
          });
          listEl.appendChild(
            el("div", { class: "line-item" }, [
              el("span", { class: "line-idx", text: `#${idx + 1}` }),
              el("div", { class: "line-item-body" }, [sel]),
              delBtn,
            ])
          );
        });
        secretBox.appendChild(listEl);
      };
      renderSecretPicker();

      const personClues = (state.data.clues || []).filter(
        (c) => Number(getFieldValue(c.file, "__resource__", "kind", c.kind)) === 3 || c.id.startsWith("person_")
      );
      const allEvOpts = getAllEvidenceOptions();
      const makeEndingOpts = (emptyLabel) => [
        { value: "", label: emptyLabel },
        ...court.endings.map((e) => ({
          value: e.sub_id,
          label: `${getFieldValue(court.file, e.sub_id, "title", e.title) || e.id} (${e.id})`,
        })),
      ];

      // 1. 진범 지목 판정 카드
      const curCulpritId = getFieldValue(court.file, inv.sub_id, "culprit_clue_id", inv.culprit_clue_id || "");
      frag.appendChild(
        el("div", { class: "card" }, [
          el("div", { class: "card-header" }, [
            el("div", { class: "card-title-group" }, [
              el("span", { class: "tag tag-ev", text: "1단계 · 진범 지목" }),
              el("h3", { class: "card-title", text: "진범을 지목하는 조건 (채우면 법정이 열려요)" }),
            ]),
          ]),
          el("div", { class: "card-body" }, [
            createEvidencePickerField({
              file: court.file,
              section: inv.sub_id,
              prop: "culprit_clue_id",
              label: "진범으로 지목할 인물 (culprit_clue_id)",
              original: inv.culprit_clue_id || "",
              onlyCats: ["person"],
              placeholder: "인물 고르기",
              onAfterChange: () => renderWorkspace(),
            }),
            createEvidenceListField({
              file: court.file,
              section: inv.sub_id,
              prop: "culprit_evidence_clue_ids",
              label: "진범을 가리키는 증거·객관식 (culprit_evidence_clue_ids)",
              original: inv.culprit_evidence_clue_ids || [],
            }),
            el("div", { class: "field-row" }, [
              fieldLabel("그중 필요한 개수 (min_culprit_evidence)"),
              minCulpritInput,
            ]),
            createTextField({
              file: court.file,
              section: inv.sub_id,
              prop: "announce_line_culprit",
              label: "진범을 지목했을 때 발표 (announce_line_culprit)",
              original: inv.announce_line_culprit,
            }),
          ]),
        ])
      );

      // 2. 다중 오판 분기 규칙 카드
      const wrongRules = inv.wrong_suspect_rules || (inv.wrong_suspect_rules = []);
      const rulesBody = el("div", { class: "card-body" }, [
        el("p", {
          style: "font-size:12px; color:var(--ink-soft); margin:0 0 8px;",
          text: "진범 조건을 못 채우면 위에서부터 보면서 처음 맞는 규칙의 인물·발표·엔딩을 써요.",
        }),
      ]);

      if (wrongRules.length === 0) {
        rulesBody.appendChild(
          el("div", {
            style: "font-size:12px; color:var(--ink-muted); padding:8px 0;",
            text: "규칙이 없어요. 진범을 못 찾으면 항상 아래 '기본 설정'을 써요.",
          })
        );
      }

      wrongRules.forEach((rule, rIdx) => {
        const curMode = Number(getFieldValue(court.file, rule.sub_id, "trigger_mode", rule.trigger_mode || 0));
        const curClue = getFieldValue(court.file, rule.sub_id, "clue_id", rule.clue_id || "");
        const curSusp = getFieldValue(court.file, rule.sub_id, "suspect_clue_id", rule.suspect_clue_id || "");

        rulesBody.appendChild(
          el("div", { class: "sub-block", style: "background:#faf6ee; border-left:4px solid #b55442;" }, [
            el("div", { class: "sub-block-title", style: "justify-content:space-between;" }, [
              el("div", { style: "display:flex; align-items:center; gap:8px; flex-wrap:wrap;" }, [
                el("span", { class: "tag tag-warn", text: `잘못 지목 규칙 #${rIdx + 1}` }),
                el("span", {
                  class: "tag tag-id",
                  text: `${curClue || "증거 안 고름"} ${curMode === 1 ? "맞혔으면" : "못 맞혔으면"} → ${curSusp || "인물 안 고름"}`,
                }),
              ]),
              el("div", { style: "display:flex; gap:4px; align-items:center;" }, [
                rIdx > 0
                  ? el("button", {
                      class: "btn btn-ghost btn-sm",
                      text: "▲",
                      title: "우선순위 위로",
                      onClick: () => {
                        const [moved] = wrongRules.splice(rIdx, 1);
                        wrongRules.splice(rIdx - 1, 0, moved);
                        pushStructuralOp({
                          op: "move_wrong_suspect_rule",
                          file: court.file,
                          investigation_sub_id: inv.sub_id,
                          sub_id: rule.sub_id,
                          direction: -1,
                        });
                        renderWorkspace();
                      },
                    })
                  : null,
                rIdx < wrongRules.length - 1
                  ? el("button", {
                      class: "btn btn-ghost btn-sm",
                      text: "▼",
                      title: "우선순위 아래로",
                      onClick: () => {
                        const [moved] = wrongRules.splice(rIdx, 1);
                        wrongRules.splice(rIdx + 1, 0, moved);
                        pushStructuralOp({
                          op: "move_wrong_suspect_rule",
                          file: court.file,
                          investigation_sub_id: inv.sub_id,
                          sub_id: rule.sub_id,
                          direction: 1,
                        });
                        renderWorkspace();
                      },
                    })
                  : null,
                el("button", {
                  class: "btn btn-danger-ghost btn-sm",
                  text: "규칙 삭제",
                  onClick: () => {
                    if (!confirm(`잘못 지목 규칙 #${rIdx + 1} (${rule.sub_id})를 삭제할까요?`)) return;
                    wrongRules.splice(rIdx, 1);
                    pushStructuralOp({
                      op: "remove_wrong_suspect_rule",
                      file: court.file,
                      investigation_sub_id: inv.sub_id,
                      sub_id: rule.sub_id,
                    });
                    renderWorkspace();
                  },
                }),
              ]),
            ]),
            createSelectField({
              file: court.file,
              section: rule.sub_id,
              prop: "trigger_mode",
              label: "조건 방식 (trigger_mode)",
              original: rule.trigger_mode || 0,
              options: [
                { value: 0, label: "❌ 이 증거·객관식을 못 맞혔을 때" },
                { value: 1, label: "✅ 이 증거·객관식을 맞혔을 때" },
              ],
              kind: "int",
              onAfterChange: () => renderWorkspace(),
            }),
            createEvidencePickerField({
              file: court.file,
              section: rule.sub_id,
              prop: "clue_id",
              label: "기준 증거 · 객관식 반박 (clue_id)",
              original: rule.clue_id || "",
              includeQuiz: true,
              placeholder: "기준 증거·객관식 고르기",
              onAfterChange: () => renderWorkspace(),
            }),
            createEvidencePickerField({
              file: court.file,
              section: rule.sub_id,
              prop: "suspect_clue_id",
              label: "대신 지목할 인물 (suspect_clue_id)",
              original: rule.suspect_clue_id || "",
              onlyCats: ["person"],
              placeholder: "인물 고르기",
              onAfterChange: () => renderWorkspace(),
            }),
            createTextField({
              file: court.file,
              section: rule.sub_id,
              prop: "announce_line",
              label: "이때의 발표 (비우면 아래 기본 발표)",
              original: rule.announce_line || "",
            }),
            createSelectField({
              file: court.file,
              section: rule.sub_id,
              prop: "ending",
              label: "이때의 엔딩 (비우면 아래 기본 엔딩)",
              original: rule.ending_sub_id || "",
              options: makeEndingOpts("(기본 엔딩 사용)"),
              kind: "sub_resource",
            }),
          ])
        );
      });

      frag.appendChild(
        el("div", { class: "card" }, [
          el("div", { class: "card-header" }, [
            el("div", { class: "card-title-group" }, [
              el("span", { class: "tag tag-warn", text: "2단계 · 잘못 지목" }),
              el("h3", { class: "card-title", text: `엉뚱한 사람을 지목하는 규칙 (${wrongRules.length}개)` }),
            ]),
            el("button", {
              class: "btn btn-primary btn-sm",
              text: "+ 규칙 추가",
              onClick: () => {
                const subId = nextUniqueSubId("WrongRule", wrongRules.map((r) => r.sub_id));
                const firstPerson = personClues[0] ? personClues[0].id : "";
                const firstEv = allEvOpts[0] ? allEvOpts[0].id : "";
                const newRule = {
                  sub_id: subId,
                  suspect_clue_id: firstPerson,
                  trigger_mode: 0,
                  clue_id: firstEv,
                  announce_line: "",
                  ending_sub_id: "",
                };
                wrongRules.push(newRule);
                pushStructuralOp({
                  op: "add_wrong_suspect_rule",
                  file: court.file,
                  investigation_sub_id: inv.sub_id,
                  sub_id: subId,
                  suspect_clue_id: firstPerson,
                  trigger_mode: 0,
                  clue_id: firstEv,
                  announce_line: "",
                  ending_sub_id: "",
                });
                renderWorkspace();
                showToast("새 규칙을 추가했어요.", "ok");
              },
            }),
          ]),
          rulesBody,
        ])
      );

      // 3. 기본 오판 및 비밀 엔딩 조건 카드
      const curWrongId = getFieldValue(court.file, inv.sub_id, "wrong_suspect_clue_id", inv.wrong_suspect_clue_id || "");
      frag.appendChild(
        el("div", { class: "card" }, [
          el("div", { class: "card-header" }, [
            el("div", { class: "card-title-group" }, [
              el("span", { class: "tag tag-person", text: "3단계 · 기본 설정" }),
              el("h3", { class: "card-title", text: "맞는 규칙이 없을 때 · 비밀 진술" }),
            ]),
          ]),
          el("div", { class: "card-body" }, [
            createEvidencePickerField({
              file: court.file,
              section: inv.sub_id,
              prop: "wrong_suspect_clue_id",
              label: "대신 지목할 인물 (wrong_suspect_clue_id)",
              original: inv.wrong_suspect_clue_id || "",
              onlyCats: ["person"],
              placeholder: "인물 고르기",
              onAfterChange: () => renderWorkspace(),
            }),
            createTextField({
              file: court.file,
              section: inv.sub_id,
              prop: "announce_line_wrong",
              label: "이때의 발표 (announce_line_wrong)",
              original: inv.announce_line_wrong,
            }),
            createSelectField({
              file: court.file,
              section: inv.sub_id,
              prop: "unlisted_ending",
              label: "이때의 엔딩 (unlisted_ending)",
              original: inv.unlisted_ending_sub_id || "",
              options: makeEndingOpts("(엔딩 없음 — 게임오버 화면 표시)"),
              kind: "sub_resource",
            }),
            createTextField({
              file: court.file,
              section: inv.sub_id,
              prop: "wrong_game_over_message",
              label: "게임 오버 문구 (엔딩을 안 정했을 때)",
              original: inv.wrong_game_over_message,
            }),
            secretBox,
          ]),
        ])
      );
    }

    return frag;
  }

  // -------------------------------------------------------------------------
  // Visual Photo Key Region Editor Tab
  // -------------------------------------------------------------------------
  function getOrCreatePhotoEntry(clueId) {
    let entry = state.photoRegionsDraft.find((p) => p.clue_id === clueId);
    if (!entry) {
      entry = { set_sub_id: `s_${clueId}`, clue_id: clueId, regions: [] };
      state.photoRegionsDraft.push(entry);
    }
    return entry;
  }

  function renderPhotoRegionsTab() {
    const frag = document.createDocumentFragment();
    frag.appendChild(
      el("div", { class: "section-header" }, [
        el("div", {}, [
          el("h2", { text: "사진 핵심 부분" }),
          el("p", {
            class: "section-desc",
            text: "플레이어가 사진에서 짚어야 하는 부분을 정하는 곳이에요. 사진을 고르고 그 위에서 끌어 위치와 크기를 맞춰 주세요.",
          }),
        ]),
      ])
    );

    const photoClues = state.data.clues.filter((c) => c.kind === 2);
    if (!state.selectedPhotoClueId && photoClues.length > 0) {
      // Prefer first clue that already has regions
      const firstWithRegion = state.photoRegionsDraft.find((p) => p.regions.length > 0);
      state.selectedPhotoClueId = firstWithRegion ? firstWithRegion.clue_id : photoClues[0].id;
    }

    const selectedClue = photoClues.find((c) => c.id === state.selectedPhotoClueId) || photoClues[0];
    const photoEntry = selectedClue
      ? state.photoRegionsDraft.find((p) => p.clue_id === selectedClue.id)
      : null;
    const regions = photoEntry ? photoEntry.regions : [];
    if (state.selectedRegionIdx >= regions.length) {
      state.selectedRegionIdx = Math.max(0, regions.length - 1);
    }

    // Left panel: photo clues list
    const listPanel = el(
      "div",
      { class: "photo-list-panel" },
      photoClues.map((c) => {
        const pe = state.photoRegionsDraft.find((p) => p.clue_id === c.id);
        const rCount = pe ? pe.regions.length : 0;
        return el(
          "button",
          {
            class: `photo-list-item${selectedClue && c.id === selectedClue.id ? " active" : ""}`,
            onClick: () => {
              state.selectedPhotoClueId = c.id;
              state.selectedRegionIdx = 0;
              renderWorkspace();
            },
          },
          [
            el("span", { class: "photo-list-name", text: c.display_name || c.id }),
            el("span", {
              class: "photo-list-meta",
              text: `${rCount > 0 ? `🔍 영역 ${rCount}개` : "영역 없음"}${c.photo_url ? " · 🖼 올린 이미지" : ""}`,
            }),
          ]
        );
      })
    );

    // Center panel: toolbar + canvas
    const fileInput = el("input", {
      type: "file",
      accept: "image/png,image/jpeg,image/webp",
      hidden: true,
      onChange: (e) => selectedClue && uploadCluePhoto(selectedClue, e.target.files[0]),
    });

    const addRegion = (shape) => {
      if (!selectedClue) return;
      const entry = getOrCreatePhotoEntry(selectedClue.id);
      // 핵심 부분 id: 사진id__r번호 (게임 확대 증거 id는 crop_사진id__r번호)
      const usedRegionIds = new Set(entry.regions.map((r) => r.region_id));
      let n = entry.regions.length + 1;
      while (usedRegionIds.has(`${selectedClue.id}__r${n}`)) n++;
      entry.regions.push({
        sub_id: `r_${selectedClue.id}_${n}`,
        region_id: `${selectedClue.id}__r${n}`,
        shape,
        rect: { x: 0.35, y: 0.35, w: 0.25, h: 0.22 },
        circle_center: { x: 0.5, y: 0.5 },
        circle_radius: 0.12,
        crop_name: `${selectedClue.display_name} — 핵심 부분`,
        memo_text: "",
      });
      state.selectedRegionIdx = entry.regions.length - 1;
      updateDirtyUI();
      renderWorkspace();
    };

    const canvas = el("canvas", { id: "region-canvas", width: 520, height: 520 });
    const hasCustomPhoto = Boolean(selectedClue && selectedClue.photo_url);
    const hasProcedural = Boolean(
      !hasCustomPhoto &&
        selectedClue &&
        selectedClue.photo_subject > 0 &&
        state.photoPreviewRenderer &&
        state.photoPreviewRenderer.hasSubject(selectedClue.photo_subject)
    );
    const subjectName = selectedClue
      ? state.data.meta.photo_subject_names[selectedClue.photo_subject] || `#${selectedClue.photo_subject}`
      : "";
    const bgStatusText = hasCustomPhoto
      ? "배경: 올린 이미지"
      : hasProcedural
      ? `배경: 기본 도형 미리보기 (${subjectName})`
      : "배경: 미리보기 없음";
    const opacityPct = Math.round((typeof state.photoBgOpacity === "number" ? state.photoBgOpacity : 0.5) * 100);
    const opacityValEl = el("span", { class: "opacity-val", text: `${opacityPct}%` });
    const opacitySlider = el("input", {
      type: "range",
      min: "15",
      max: "100",
      step: "5",
      value: String(opacityPct),
      onInput: (e) => {
        const pct = Number(e.target.value);
        state.photoBgOpacity = Math.max(0.15, Math.min(1, pct / 100));
        opacityValEl.textContent = `${pct}%`;
        drawRegionCanvas(canvas, selectedClue, regions);
      },
    });
    const bgControlBar = el("div", { class: "canvas-bg-bar" }, [
      el("span", { class: "canvas-bg-status", text: bgStatusText }),
      el("label", { class: "canvas-opacity-control" }, [
        el("span", { text: "이미지 진하기" }),
        opacitySlider,
        opacityValEl,
      ]),
    ]);

    const canvasPanel = el("div", { class: "canvas-panel" }, [
      el("div", { class: "canvas-toolbar" }, [
        el("button", { class: "btn btn-primary btn-sm", text: "+ 사각형", onClick: () => addRegion(0) }),
        el("button", { class: "btn btn-ghost btn-sm", text: "+ 원형", onClick: () => addRegion(1) }),
        el("div", { class: "spacer" }),
        el("button", {
          class: "btn btn-ghost btn-sm",
          text: selectedClue && selectedClue.photo_url ? "🖼 이미지 교체" : "🖼 이미지 올리기",
          onClick: () => fileInput.click(),
        }),
        selectedClue && selectedClue.photo_url
          ? el("button", {
              class: "btn btn-danger-ghost btn-sm",
              text: "기본 도형으로",
              onClick: () => clearCluePhoto(selectedClue),
            })
          : null,
        fileInput,
      ]),
      bgControlBar,
      el("div", { class: "canvas-wrap" }, [canvas]),
      el("div", {
        style: "font-size:12px; color:var(--ink-soft);",
        text: "💡 안쪽을 끌면 움직이고, 주황색 꼭짓점을 끌면 크기가 바뀌어요.",
      }),
    ]);

    // Right panel: inspector for selected region
    const inspector = el("div", { class: "inspector-panel" });
    if (regions.length === 0) {
      inspector.appendChild(
        el("div", {
          class: "empty-state",
          style: "padding:24px 12px;",
          text: "이 사진에는 아직 핵심 부분이 없어요.\n위의 '+ 사각형' 또는 '+ 원형' 버튼을 눌러 추가하세요.",
        })
      );
    } else {
      // Region selector pills
      inspector.appendChild(
        el(
          "div",
          { class: "pill-bar", style: "margin-bottom:4px;" },
          regions.map((r, idx) =>
            el("button", {
              class: `pill${idx === state.selectedRegionIdx ? " active" : ""}`,
              text: `영역 #${idx + 1}`,
              onClick: () => {
                state.selectedRegionIdx = idx;
                renderWorkspace();
              },
            })
          )
        )
      );

      const reg = regions[state.selectedRegionIdx];
      const onRegChange = () => {
        updateDirtyUI();
        drawRegionCanvas(canvas, selectedClue, regions);
      };

      // region_id
      const idInput = el("input", { class: "field-input", value: reg.region_id });
      idInput.addEventListener("input", () => {
        reg.region_id = idInput.value.trim();
        onRegChange();
      });

      // shape select
      const shapeSelect = el("select", { class: "field-input" }, [
        el("option", { value: "0", text: "사각형", selected: reg.shape === 0 }),
        el("option", { value: "1", text: "원형", selected: reg.shape === 1 }),
      ]);
      shapeSelect.addEventListener("change", () => {
        reg.shape = Number(shapeSelect.value);
        updateDirtyUI();
        renderWorkspace();
      });

      // crop_name
      const cropInput = el("input", { class: "field-input", value: reg.crop_name });
      cropInput.addEventListener("input", () => {
        reg.crop_name = cropInput.value;
        onRegChange();
      });

      // memo_text
      const memoTa = el("textarea", { class: "field-textarea", rows: 3 });
      memoTa.value = reg.memo_text || "";
      const memoCounter = el("span", {
        class: formatCounter(reg.memo_text, LIMITS.dialogue).cls,
        text: formatCounter(reg.memo_text, LIMITS.dialogue).text,
      });
      memoTa.addEventListener("input", () => {
        reg.memo_text = memoTa.value;
        const ci = formatCounter(reg.memo_text, LIMITS.dialogue);
        memoCounter.className = ci.cls;
        memoCounter.textContent = ci.text;
        onRegChange();
      });

      for (const [node, prop] of [[idInput, "region_id"], [cropInput, "crop_name"], [memoTa, "memo_text"]]) {
        node.dataset.fkey = `region|${selectedClue.id}|${state.selectedRegionIdx}|${prop}`;
      }

      inspector.appendChild(
        el("div", { class: "field-row" }, [fieldLabel("부분 id (region_id)"), idInput])
      );
      inspector.appendChild(
        el("div", { class: "field-row" }, [el("span", { class: "field-label", text: "모양" }), shapeSelect])
      );
      inspector.appendChild(
        el("div", { class: "field-row" }, [
          fieldLabel("확대 사진 이름 (crop_name)"),
          cropInput,
        ])
      );
      inspector.appendChild(
        el("div", { class: "field-row" }, [
          el("div", { class: "field-label-bar" }, [
            fieldLabel("짚으면 남는 메모 (memo_text)"),
            memoCounter,
          ]),
          memoTa,
        ])
      );

      // Numeric coordinate controls
      const makeNumInput = (labelText, val, setter) => {
        const inp = el("input", { type: "number", step: "0.01", min: "0", max: "1", value: Number(val).toFixed(3) });
        inp.addEventListener("input", () => {
          const n = parseFloat(inp.value);
          if (!Number.isNaN(n)) {
            setter(Math.max(0, Math.min(1, n)));
            onRegChange();
          }
        });
        return el("label", {}, [labelText, inp]);
      };

      if (reg.shape === 0) {
        inspector.appendChild(
          el("div", { class: "coord-grid", id: "coord-grid" }, [
            makeNumInput("X (왼쪽)", reg.rect.x, (v) => (reg.rect.x = v)),
            makeNumInput("Y (위쪽)", reg.rect.y, (v) => (reg.rect.y = v)),
            makeNumInput("W (너비)", reg.rect.w, (v) => (reg.rect.w = Math.max(0.02, v))),
            makeNumInput("H (높이)", reg.rect.h, (v) => (reg.rect.h = Math.max(0.02, v))),
          ])
        );
      } else {
        inspector.appendChild(
          el("div", { class: "coord-grid", id: "coord-grid" }, [
            makeNumInput("중심 X", reg.circle_center.x, (v) => (reg.circle_center.x = v)),
            makeNumInput("중심 Y", reg.circle_center.y, (v) => (reg.circle_center.y = v)),
            makeNumInput("반지름 (너비 비례)", reg.circle_radius, (v) => (reg.circle_radius = Math.max(0.02, v))),
          ])
        );
      }

      inspector.appendChild(
        el("button", {
          class: "btn btn-danger-ghost btn-sm",
          text: "이 핵심 부분 삭제",
          onClick: () => {
            regions.splice(state.selectedRegionIdx, 1);
            if (regions.length === 0 && photoEntry) {
              const idx = state.photoRegionsDraft.indexOf(photoEntry);
              if (idx >= 0) state.photoRegionsDraft.splice(idx, 1);
            }
            state.selectedRegionIdx = Math.max(0, state.selectedRegionIdx - 1);
            updateDirtyUI();
            renderWorkspace();
          },
        })
      );
    }

    frag.appendChild(el("div", { class: "region-editor-layout" }, [listPanel, canvasPanel, inspector]));

    // Common photo_regions.tres lines
    const pr = state.data.photo_regions;
    frag.appendChild(
      el("div", { class: "card", style: "margin-top:20px;" }, [
        el("div", { class: "card-header" }, [
          el("h3", { class: "card-title", text: "사진을 살펴보고 내밀 때, 면담을 끝낼 때의 안내" }),
        ]),
        el("div", { class: "card-body" }, [
          createTextField({
            file: pr.file,
            section: "__resource__",
            prop: "reask_line",
            label: "핵심 부분을 안 짚었을 때 되묻는 말 (reask_line)",
            original: pr.tuning.reask_line,
            shake: Boolean(pr.tuning.reask_line_shake),
            multiline: false,
          }),
          createTextField({
            file: pr.file,
            section: "__resource__",
            prop: "original_photo_hint_line",
            label: "원본 사진을 냈을 때 힌트 (original_photo_hint_line)",
            original: pr.tuning.original_photo_hint_line,
            shake: Boolean(pr.tuning.original_photo_hint_line_shake),
            multiline: false,
          }),
          createTextField({
            file: pr.file,
            section: "__resource__",
            prop: "exit_confirm_line",
            label: "안 짚은 사진이 있을 때 끝내려 하면 (exit_confirm_line)",
            original: pr.tuning.exit_confirm_line,
            multiline: false,
          }),
          createTextField({
            file: pr.file,
            section: "__resource__",
            prop: "exit_evidence_line",
            label: "면담을 끝낼지 묻는 말 (exit_evidence_line)",
            original: pr.tuning.exit_evidence_line,
            multiline: false,
          }),
          createTextField({
            file: pr.file,
            section: "__resource__",
            prop: "loupe_hint_line",
            label: "사진 살펴보기 안내 (loupe_hint_line)",
            original: pr.tuning.loupe_hint_line,
            multiline: false,
          }),
          createTextField({
            file: pr.file,
            section: "__resource__",
            prop: "loupe_miss_line",
            label: "핵심 부분이 없는 곳을 짚었을 때 (loupe_miss_line)",
            original: pr.tuning.loupe_miss_line,
            multiline: false,
          }),
          createTextField({
            file: pr.file,
            section: "__resource__",
            prop: "loupe_point_hint_line",
            label: "면담에서 지점 짚기 안내 (loupe_point_hint_line)",
            original: pr.tuning.loupe_point_hint_line,
            multiline: false,
          }),
          createTextField({
            file: pr.file,
            section: "__resource__",
            prop: "loupe_unset_line",
            label: "지점을 아직 안 짚었을 때 표시 (loupe_unset_line)",
            original: pr.tuning.loupe_unset_line,
            multiline: false,
          }),
          createTextField({
            file: pr.file,
            section: "__resource__",
            prop: "loupe_set_line",
            label: "지점을 짚었을 때 표시 (loupe_set_line)",
            original: pr.tuning.loupe_set_line,
            multiline: false,
          }),
        ]),
      ])
    );

    // Initialize interactive canvas after mount
    requestAnimationFrame(() => initRegionCanvas(canvas, selectedClue, regions));
    return frag;
  }

  // Interactive Canvas for Photo Key Regions
  const imgCache = new Map();
  const proceduralCanvasCache = new Map();
  const proceduralThumbCache = new Map();

  function getProceduralCanvas(subject, W, H) {
    if (!subject || subject <= 0) return null;
    if (!state.photoPreviewRenderer || !state.photoPreviewRenderer.hasSubject(subject)) return null;
    const cacheKey = `${subject}:${W}x${H}`;
    if (proceduralCanvasCache.has(cacheKey)) {
      return proceduralCanvasCache.get(cacheKey);
    }
    const off = document.createElement("canvas");
    off.width = W;
    off.height = H;
    if (!state.photoPreviewRenderer.renderToCanvas(off, subject, W, H)) {
      return null;
    }
    proceduralCanvasCache.set(cacheKey, off);
    return off;
  }

  function getProceduralThumbUrl(subject) {
    if (!subject || subject <= 0) return "";
    if (!state.photoPreviewRenderer || !state.photoPreviewRenderer.hasSubject(subject)) return "";
    if (proceduralThumbCache.has(subject)) {
      return proceduralThumbCache.get(subject);
    }
    const aspect = (state.data && state.data.meta && state.data.meta.picture_aspect) || 0.975;
    const w = 240;
    const h = Math.round(w / aspect);
    const url = state.photoPreviewRenderer.renderToDataUrl(subject, w, h);
    if (url) proceduralThumbCache.set(subject, url);
    return url;
  }

  function drawRegionCanvas(canvas, clue, regions) {
    if (!canvas) return;
    const aspect = state.data.meta.picture_aspect || 0.975;
    const W = 500;
    const H = Math.round(W / aspect);
    if (canvas.width !== W || canvas.height !== H) {
      canvas.width = W;
      canvas.height = H;
    }
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = "#231f1c";
    ctx.fillRect(0, 0, W, H);

    const bgOpacity = typeof state.photoBgOpacity === "number" ? state.photoBgOpacity : 0.5;
    let hasDrawnBg = false;

    // Background evidence photo or procedural PhotoPrint preview drawn faintly
    if (clue && clue.photo_url) {
      let img = imgCache.get(clue.photo_url);
      if (!img) {
        img = new Image();
        img.onload = () => drawRegionCanvas(canvas, clue, regions);
        img.src = clue.photo_url;
        imgCache.set(clue.photo_url, img);
      }
      if (img.complete && img.naturalWidth > 0) {
        ctx.save();
        ctx.globalAlpha = bgOpacity;
        ctx.drawImage(img, 0, 0, W, H);
        ctx.restore();
        hasDrawnBg = true;
      }
    } else if (clue && clue.photo_subject > 0) {
      const off = getProceduralCanvas(clue.photo_subject, W, H);
      if (off) {
        ctx.save();
        ctx.globalAlpha = bgOpacity;
        ctx.drawImage(off, 0, 0, W, H);
        ctx.restore();
        hasDrawnBg = true;
      }
    }

    if (!hasDrawnBg) {
      ctx.fillStyle = "#2d2824";
      ctx.fillRect(0, 0, W, H);
    }

    // Subtle 10% coordinate grid
    ctx.strokeStyle = "rgba(255,255,255,0.12)";
    ctx.lineWidth = 1;
    for (let i = 1; i < 10; i++) {
      ctx.beginPath();
      ctx.moveTo((W * i) / 10, 0);
      ctx.lineTo((W * i) / 10, H);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, (H * i) / 10);
      ctx.lineTo(W, (H * i) / 10);
      ctx.stroke();
    }

    if (!hasDrawnBg) {
      ctx.fillStyle = "rgba(255,255,255,0.45)";
      ctx.font = "14px sans-serif";
      ctx.textAlign = "center";
      const subj = clue ? state.data.meta.photo_subject_names[clue.photo_subject] || clue.id : "";
      ctx.fillText("기본 도형 그림 (올린 이미지를 올리면 여기에 표시돼요)", W / 2, H / 2 - 10);
      ctx.fillText(subj, W / 2, H / 2 + 14);
    }

    // Draw regions with dark outer halo so outlines stay crisp over bright/warm photos
    regions.forEach((reg, idx) => {
      const selected = idx === state.selectedRegionIdx;
      ctx.save();
      const strokeColor = selected ? "#ff8c38" : "#56d49b";
      ctx.fillStyle = selected ? "rgba(255, 140, 56, 0.22)" : "rgba(86, 212, 155, 0.16)";

      if (reg.shape === 0) {
        const x = reg.rect.x * W;
        const y = reg.rect.y * H;
        const w = reg.rect.w * W;
        const h = reg.rect.h * H;
        ctx.fillRect(x, y, w, h);
        ctx.strokeStyle = "rgba(0, 0, 0, 0.65)";
        ctx.lineWidth = selected ? 5 : 4;
        ctx.strokeRect(x, y, w, h);
        ctx.strokeStyle = strokeColor;
        ctx.lineWidth = selected ? 3 : 2;
        ctx.strokeRect(x, y, w, h);
        // Label tag
        ctx.fillStyle = selected ? "#ff8c38" : "#2e7d4f";
        ctx.fillRect(x, Math.max(0, y - 20), 64, 20);
        ctx.fillStyle = "#fff";
        ctx.font = "bold 12px sans-serif";
        ctx.textAlign = "left";
        ctx.fillText(`영역 #${idx + 1}`, x + 6, Math.max(14, y - 6));
        // Resize handle at bottom-right
        if (selected) {
          ctx.fillStyle = "#ff8c38";
          ctx.fillRect(x + w - 7, y + h - 7, 14, 14);
          ctx.strokeStyle = "#fff";
          ctx.lineWidth = 2;
          ctx.strokeRect(x + w - 7, y + h - 7, 14, 14);
        }
      } else {
        const cx = reg.circle_center.x * W;
        const cy = reg.circle_center.y * H;
        const r = reg.circle_radius * W;
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = "rgba(0, 0, 0, 0.65)";
        ctx.lineWidth = selected ? 5 : 4;
        ctx.stroke();
        ctx.strokeStyle = strokeColor;
        ctx.lineWidth = selected ? 3 : 2;
        ctx.stroke();
        ctx.fillStyle = selected ? "#ff8c38" : "#2e7d4f";
        ctx.fillRect(cx - 30, Math.max(0, cy - r - 22), 64, 20);
        ctx.fillStyle = "#fff";
        ctx.font = "bold 12px sans-serif";
        ctx.textAlign = "left";
        ctx.fillText(`영역 #${idx + 1}`, cx - 24, Math.max(14, cy - r - 8));
        if (selected) {
          ctx.fillStyle = "#ff8c38";
          ctx.fillRect(cx + r - 7, cy - 7, 14, 14);
          ctx.strokeStyle = "#fff";
          ctx.lineWidth = 2;
          ctx.strokeRect(cx + r - 7, cy - 7, 14, 14);
        }
      }
      ctx.restore();
    });
  }

  function initRegionCanvas(canvas, clue, regions) {
    drawRegionCanvas(canvas, clue, regions);
    let dragMode = null; // "move" | "resize"
    let startNorm = { x: 0, y: 0 };
    let startSnap = null;

    const getNorm = (e) => {
      const rect = canvas.getBoundingClientRect();
      return {
        x: Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)),
        y: Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height)),
      };
    };

    canvas.onpointerdown = (e) => {
      if (regions.length === 0) return;
      const p = getNorm(e);
      const W = canvas.width;
      const H = canvas.height;
      const hitPx = e.pointerType === "touch" ? 26 : 16;

      // Check selected region handle first
      const sel = regions[state.selectedRegionIdx];
      if (sel) {
        if (sel.shape === 0) {
          const hx = sel.rect.x + sel.rect.w;
          const hy = sel.rect.y + sel.rect.h;
          if (Math.hypot((p.x - hx) * W, (p.y - hy) * H) <= hitPx) {
            dragMode = "resize";
            startNorm = p;
            startSnap = JSON.parse(JSON.stringify(sel));
            canvas.setPointerCapture(e.pointerId);
            return;
          }
        } else {
          const hx = sel.circle_center.x + sel.circle_radius;
          const hy = sel.circle_center.y;
          if (Math.hypot((p.x - hx) * W, (p.y - hy) * H) <= hitPx) {
            dragMode = "resize";
            startNorm = p;
            startSnap = JSON.parse(JSON.stringify(sel));
            canvas.setPointerCapture(e.pointerId);
            return;
          }
        }
      }

      // Hit test regions to select & move
      for (let i = regions.length - 1; i >= 0; i--) {
        const r = regions[i];
        let hit = false;
        if (r.shape === 0) {
          hit = p.x >= r.rect.x && p.x <= r.rect.x + r.rect.w && p.y >= r.rect.y && p.y <= r.rect.y + r.rect.h;
        } else {
          hit = Math.hypot((p.x - r.circle_center.x) * W, (p.y - r.circle_center.y) * H) <= r.circle_radius * W;
        }
        if (hit) {
          if (state.selectedRegionIdx !== i) {
            state.selectedRegionIdx = i;
            renderWorkspace();
            return;
          }
          dragMode = "move";
          startNorm = p;
          startSnap = JSON.parse(JSON.stringify(r));
          canvas.setPointerCapture(e.pointerId);
          return;
        }
      }
    };

    canvas.onpointermove = (e) => {
      if (!dragMode || !startSnap) return;
      const reg = regions[state.selectedRegionIdx];
      if (!reg) return;
      const p = getNorm(e);
      const dx = p.x - startNorm.x;
      const dy = p.y - startNorm.y;

      if (reg.shape === 0) {
        if (dragMode === "move") {
          reg.rect.x = Math.max(0, Math.min(1 - startSnap.rect.w, startSnap.rect.x + dx));
          reg.rect.y = Math.max(0, Math.min(1 - startSnap.rect.h, startSnap.rect.y + dy));
        } else {
          reg.rect.w = Math.max(0.03, Math.min(1 - startSnap.rect.x, startSnap.rect.w + dx));
          reg.rect.h = Math.max(0.03, Math.min(1 - startSnap.rect.y, startSnap.rect.h + dy));
        }
      } else {
        if (dragMode === "move") {
          reg.circle_center.x = Math.max(0, Math.min(1, startSnap.circle_center.x + dx));
          reg.circle_center.y = Math.max(0, Math.min(1, startSnap.circle_center.y + dy));
        } else {
          const W = canvas.width;
          const H = canvas.height;
          const dist = Math.hypot((p.x - reg.circle_center.x) * W, (p.y - reg.circle_center.y) * H);
          reg.circle_radius = Math.max(0.03, Math.min(0.5, dist / W));
        }
      }
      updateDirtyUI();
      drawRegionCanvas(canvas, clue, regions);
    };

    canvas.onpointerup = canvas.onpointercancel = () => {
      if (dragMode) {
        dragMode = null;
        startSnap = null;
        renderWorkspace();
      }
    };
  }

  // -------------------------------------------------------------------------
  // Tab: Auto-discovered Extra / New Texts
  // -------------------------------------------------------------------------
  function renderExtraTextsTab() {
    const frag = document.createDocumentFragment();
    const extraFiles = (state.data.extra_texts || [])
      .map((f) => ({ ...f, sections: (f.sections || []).map((s) => ({ ...s, fields: (s.fields || []).filter((x) => !isHiddenExtra(x, f.file)) })).filter((s) => s.fields.length) }))
      .filter((f) => f.sections.length);
    const totalFields = extraFiles.reduce(
      (acc, f) => acc + (f.sections || []).reduce((sAcc, s) => sAcc + (s.fields || []).length, 0),
      0
    );

    frag.appendChild(
      el("div", { class: "section-header" }, [
        el("h2", { text: "기타 문구" }),
        el("p", {
          text:
            "아직 전용 화면이 없는 문구가 자동으로 모이는 곳이에요. 여기서 고쳐도 게임에 그대로 저장돼요.",
        }),
      ])
    );

    if (totalFields === 0) {
      frag.appendChild(
        el("div", {
          class: "empty-state",
          text: "지금은 모든 문구에 전용 화면이 있어요. 새 문구가 생기면 여기에 나타나요.",
        })
      );
      return frag;
    }

    let renderedCount = 0;
    for (const fileEntry of extraFiles) {
      const shortFile = extraFileName(fileEntry.file);
      const matchingSections = [];
      for (const sec of fileEntry.sections || []) {
        const matchingFields = (sec.fields || []).filter((f) =>
          matchesSearch(
            shortFile,
            sec.section,
            f.prop,
            Array.isArray(f.value) ? f.value.join(" ") : f.value
          )
        );
        if (matchingFields.length > 0) {
          matchingSections.push({ section: sec.section, fields: matchingFields });
        }
      }
      if (matchingSections.length === 0) continue;

      const fileFieldCount = matchingSections.reduce((acc, s) => acc + s.fields.length, 0);
      renderedCount += fileFieldCount;

      const body = el("div", { class: "card-body" });
      for (const sec of matchingSections) {
        const named = sec.fields.find((x) => x.prop === "level_name" || x.prop === "display_name");
        const secLabel = sec.section === "__resource__" ? "기본 문구" : named ? String(named.value) : `묶음 ${matchingSections.indexOf(sec) + 1}`;
        const secBox = el("div", { class: "sub-block" }, [
          el("div", { class: "sub-block-header" }, [
            el("strong", { text: secLabel }),
            el("span", { class: "badge", text: `${sec.fields.length}개 항목` }),
          ]),
        ]);

        for (const f of sec.fields) {
          if (f.kind === "string_array") {
            secBox.appendChild(
              createArrayField({
                file: fileEntry.file,
                section: sec.section,
                prop: f.prop,
                label: extraFieldName(f.prop),
                original: f.value,
                arrayKind: f.array_kind || "PackedStringArray",
                limit: LIMITS.dialogue,
              })
            );
          } else {
            const isShort = (f.value || "").length <= 28 && !(f.value || "").includes("\n");
            secBox.appendChild(
              createTextField({
                file: fileEntry.file,
                section: sec.section,
                prop: f.prop,
                label: extraFieldName(f.prop),
                original: f.value,
                multiline: !isShort,
                limit: isShort ? LIMITS.short : LIMITS.dialogue,
                shake: f.shake,
              })
            );
          }
        }
        body.appendChild(secBox);
      }

      frag.appendChild(
        el("div", { class: "card" }, [
          el("div", { class: "card-header" }, [
            el("div", { class: "card-title-row" }, [
              el("span", { class: "card-title", text: shortFile }),
            ]),
            el("span", { class: "card-subtitle", text: `${fileFieldCount}개 항목` }),
          ]),
          body,
        ])
      );
    }

    if (renderedCount === 0) {
      frag.appendChild(el("div", { class: "empty-state", text: "검색 조건에 맞는 기타 문구가 없어요." }));
    }
    return frag;
  }

  // -------------------------------------------------------------------------
  // Tab: Rediscovery (RecordPoint, RediscoveryItem, CourtKeyword)
  // -------------------------------------------------------------------------
  function renderRediscoveryTab() {
    const frag = document.createDocumentFragment();
    const rd = state.data.rediscovery;
    if (!rd || !rd.exists) {
      frag.appendChild(el("div", { class: "empty-state" }, [
        el("p", { text: "다시 볼 기록 데이터(assets/data/rediscovery)를 찾지 못했어요." }),
      ]));
      return frag;
    }
    const allEvOpts = getAllEvidenceOptions().filter((o) => !o.id.startsWith("mc_"));
    const evSelectOpts = (cur) => {
      const opts = allEvOpts.map((o) => ({ value: o.id, label: o.label }));
      if (cur && !opts.some((o) => o.value === cur)) opts.unshift({ value: cur, label: `[목록에 없음] ${cur}` });
      opts.unshift({ value: "", label: "(증거 선택)" });
      return opts;
    };

    frag.appendChild(el("div", { class: "section-header" }, [
      el("div", {}, [
        el("h2", { text: "다시 볼 기록" }),
        el("p", { class: "section-desc", text: "진술이나 증언을 들은 뒤 예전 기록을 다시 보게 하는 설정이에요. 여기서 만든 대목은 면담에서 증거의 정답 대목으로 고를 수 있어요." }),
      ]),
    ]));

    frag.appendChild(el("div", { class: "card", style: "background:#faf6ee;" }, [
      el("div", { class: "card-body" }, [
        createNumberField({
          file: rd.file,
          section: "__resource__",
          prop: "wind_step_seconds",
          label: "테이프를 한 칸 감는 시간(초) (wind_step_seconds)",
          original: rd.wind_step_seconds ?? 0.35,
          kind: "float",
          step: 0.05,
          min: 0.05,
          max: 3,
        }),
        createTextField({
          file: rd.file,
          section: "__resource__",
          prop: "title_recording",
          label: "녹음 밑줄 화면 제목 (title_recording)",
          original: rd.title_recording || "",
          multiline: false,
        }),
        createTextField({
          file: rd.file,
          section: "__resource__",
          prop: "title_memo",
          label: "메모 밑줄 화면 제목 (title_memo)",
          original: rd.title_memo || "",
          multiline: false,
        }),
      ]),
    ]));

    // RecordPoint list
    frag.appendChild(el("div", { class: "card" }, [
      el("div", { class: "card-header" }, [
        el("div", { class: "card-title-group" }, [
          el("h3", { class: "card-title", text: `📍 기록 대목 (${rd.points.length}개)` }),
        ]),
        el("button", {
          type: "button",
          class: "btn btn-primary btn-sm",
          text: "+ 대목 추가",
          onClick: () => {
            const subId = nextUniqueSubId("p_pt", rd.points.map((x) => x.sub_id));
            const pid = `new_point_${rd.points.length + 1}`;
            const item = { sub_id: subId, point_id: pid, evidence_id: "", kind: 0, text: "" };
            rd.points.push(item);
            pushStructuralOp({ op: "add_record_point", file: rd.file, sub_id: subId, point_id: pid, evidence_id: "", kind: 0, text: "" });
            renderWorkspace();
          },
        }),
      ]),
      el("div", { class: "card-body" }, rd.points.map((pt) => {
        const curPid = getFieldValue(rd.file, pt.sub_id, "point_id", pt.point_id);
        const curEv = getFieldValue(rd.file, pt.sub_id, "evidence_id", pt.evidence_id);
        if (!matchesSearch(curPid, curEv, pt.text)) return null;
        return el("div", { class: "sub-block", style: "background:#f9f6f0; margin-bottom:10px;" }, [
          el("div", { style: "display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:6px;" }, [
            el("span", { class: "tag tag-id", text: curPid || pt.sub_id }),
            el("button", {
              type: "button",
              class: "btn btn-danger-ghost btn-sm",
              text: "삭제",
              onClick: () => {
                if (!confirm(`기록 대목 ${curPid}을(를) 삭제할까요?`)) return;
                rd.points = rd.points.filter((x) => x.sub_id !== pt.sub_id);
                pushStructuralOp({ op: "remove_record_point", file: rd.file, sub_id: pt.sub_id });
                renderWorkspace();
              },
            }),
          ]),
          createTextField({ file: rd.file, section: pt.sub_id, prop: "point_id", label: "대목 id (point_id)", original: pt.point_id, kind: "string_name", multiline: false }),
          createSelectField({ file: rd.file, section: pt.sub_id, prop: "evidence_id", label: "어느 증거의 대목인지 (evidence_id)", original: pt.evidence_id, options: evSelectOpts(curEv), kind: "string_name" }),
          createSelectField({ file: rd.file, section: pt.sub_id, prop: "kind", label: "종류 (kind)", original: pt.kind ?? 0, kind: "int", options: [{ value: 0, label: "녹음 대목" }, { value: 1, label: "메모 대목" }] }),
          createTextField({ file: rd.file, section: pt.sub_id, prop: "text", label: "밑줄 칠 문구 (text)", original: pt.text }),
        ]);
      })),
    ]));

    // RediscoveryItem list
    frag.appendChild(el("div", { class: "card" }, [
      el("div", { class: "card-header" }, [
        el("div", { class: "card-title-group" }, [
          el("h3", { class: "card-title", text: `🔁 다시 볼 기록 (${rd.items.length}개)` }),
        ]),
        el("button", {
          type: "button",
          class: "btn btn-primary btn-sm",
          text: "+ 다시 볼 기록 추가",
          onClick: () => {
            const subId = nextUniqueSubId("i_rd", rd.items.map((x) => x.sub_id));
            const item = { sub_id: subId, evidence_id: "", triggers: [], display_name: "새 재발견", memo_text: "" };
            rd.items.push(item);
            pushStructuralOp({ op: "add_rediscovery_item", file: rd.file, sub_id: subId, evidence_id: "", triggers: [], display_name: "새 재발견", memo_text: "" });
            renderWorkspace();
          },
        }),
      ]),
      el("div", { class: "card-body" }, rd.items.map((it) => {
        const curEv = getFieldValue(rd.file, it.sub_id, "evidence_id", it.evidence_id);
        const curTriggers = getFieldValue(rd.file, it.sub_id, "triggers", it.triggers || []);
        if (!matchesSearch(curEv, it.display_name, it.memo_text, curTriggers.join(" "))) return null;
        return el("div", { class: "sub-block", style: "background:#f9f6f0; margin-bottom:10px;" }, [
          el("div", { style: "display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:6px;" }, [
            el("span", { class: "tag tag-ev", text: curEv || it.sub_id }),
            el("button", {
              type: "button",
              class: "btn btn-danger-ghost btn-sm",
              text: "삭제",
              onClick: () => {
                if (!confirm(`다시 볼 기록(${curEv || it.sub_id})을 삭제할까요?`)) return;
                rd.items = rd.items.filter((x) => x.sub_id !== it.sub_id);
                pushStructuralOp({ op: "remove_rediscovery_item", file: rd.file, sub_id: it.sub_id });
                renderWorkspace();
              },
            }),
          ]),
          createSelectField({ file: rd.file, section: it.sub_id, prop: "evidence_id", label: "다시 볼 증거 id (evidence_id)", original: it.evidence_id, options: evSelectOpts(curEv), kind: "string_name" }),
          (() => {
            const inp = el("input", { type: "text", class: "field-input", placeholder: "예: court:0, note:kw_contract, stmt:s07-a01", value: curTriggers.join(", ") });
            inp.addEventListener("change", () => {
              const arr = inp.value.split(",").map((s) => s.trim()).filter(Boolean);
              setFieldValue(rd.file, it.sub_id, "triggers", arr, it.triggers || [], "string_name_array");
            });
            inp.dataset.fkey = editKey(rd.file, it.sub_id, "triggers");
            return el("div", { class: "field-row" }, [
              el("div", { class: "field-label-bar" }, [el("span", { class: "field-label", text: "언제 뜨는지 (triggers, 쉼표로 구분)" })]),
              inp,
            ]);
          })(),
          createTextField({ file: rd.file, section: it.sub_id, prop: "display_name", label: "게임에 보이는 이름 (display_name)", original: it.display_name, multiline: false }),
          createTextField({ file: rd.file, section: it.sub_id, prop: "memo_text", label: "다시 봤을 때의 메모 (memo_text)", original: it.memo_text }),
        ]);
      })),
    ]));

    // CourtKeyword list
    frag.appendChild(el("div", { class: "card" }, [
      el("div", { class: "card-header" }, [
        el("div", { class: "card-title-group" }, [
          el("h3", { class: "card-title", text: `📌 법정에서 받아 적는 낱말 (${rd.keywords.length}개)` }),
        ]),
        el("button", {
          type: "button",
          class: "btn btn-primary btn-sm",
          text: "+ 낱말 추가",
          onClick: () => {
            const subId = nextUniqueSubId("k_kw", rd.keywords.map((x) => x.sub_id));
            const kid = `kw_${rd.keywords.length + 1}`;
            const item = { sub_id: subId, id: kid, text: "", match_text: "", stage_index: 0 };
            rd.keywords.push(item);
            pushStructuralOp({ op: "add_court_keyword", file: rd.file, sub_id: subId, id: kid, text: "", match_text: "", stage_index: 0 });
            renderWorkspace();
          },
        }),
      ]),
      el("div", { class: "card-body" }, rd.keywords.map((kw) => {
        const curId = getFieldValue(rd.file, kw.sub_id, "id", kw.id);
        if (!matchesSearch(curId, kw.text, kw.match_text)) return null;
        return el("div", { class: "sub-block", style: "background:#f9f6f0; margin-bottom:10px;" }, [
          el("div", { style: "display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:6px;" }, [
            el("span", { class: "tag tag-warn", text: curId }),
            el("button", {
              type: "button",
              class: "btn btn-danger-ghost btn-sm",
              text: "삭제",
              onClick: () => {
                if (!confirm(`낱말 ${curId}을(를) 삭제할까요?`)) return;
                rd.keywords = rd.keywords.filter((x) => x.sub_id !== kw.sub_id);
                pushStructuralOp({ op: "remove_court_keyword", file: rd.file, sub_id: kw.sub_id });
                renderWorkspace();
              },
            }),
          ]),
          createTextField({ file: rd.file, section: kw.sub_id, prop: "id", label: "낱말 id (id)", original: kw.id, kind: "string_name", multiline: false }),
          createTextField({ file: rd.file, section: kw.sub_id, prop: "text", label: "보이는 낱말 (text)", original: kw.text, multiline: false }),
          createTextField({ file: rd.file, section: kw.sub_id, prop: "match_text", label: "증언에서 찾을 글자 (match_text, 비우면 보이는 낱말과 같음)", original: kw.match_text || "", multiline: false }),
          createNumberField({ file: rd.file, section: kw.sub_id, prop: "stage_index", label: "몇 번째 증언인지 (stage_index, 0부터)", original: kw.stage_index ?? 0, min: 0, max: 20 }),
        ]);
      })),
    ]));
    return frag;
  }

  // -------------------------------------------------------------------------
  // Tab: Time-Slot Manuscript (ManuscriptData)
  // -------------------------------------------------------------------------
  function renderManuscriptTab() {
    const frag = document.createDocumentFragment();
    const ms = state.data.manuscript;
    if (!ms || !ms.exists) {
      frag.appendChild(el("div", { class: "empty-state" }, [
        el("p", { text: "원고지 데이터(assets/data/manuscript)를 찾지 못했어요." }),
      ]));
      return frag;
    }

    const unlockOpts = [
      { value: 0, label: "처음부터 있음" },
      { value: 1, label: "증거를 얻으면" },
      { value: 2, label: "질문의 답을 들으면" },
      { value: 3, label: "사물·인물을 조사하면" },
    ];

    frag.appendChild(el("div", { class: "section-header" }, [
      el("div", {}, [
        el("h2", { text: "원고지" }),
        el("p", { class: "section-desc", text: "시간대를 마칠 때 기자가 채우는 초고예요. 문장 속 {b1}, {b2}, {b3} 자리에 빈칸이 순서대로 들어가요." }),
      ]),
    ]));

    frag.appendChild(el("div", { class: "card", style: "background:#faf6ee;" }, [
      el("div", { class: "card-body" }, [
        createNumberField({ file: ms.file, section: "__resource__", prop: "blanks_per_paragraph", label: "문단당 빈칸 수 (blanks_per_paragraph)", original: ms.blanks_per_paragraph ?? 3, min: 1, max: 6 }),
        createTextField({ file: ms.file, section: "__resource__", prop: "look_around_text", label: "현장으로 돌아가는 버튼 (look_around_text)", original: ms.look_around_text, multiline: false }),
        createTextField({ file: ms.file, section: "__resource__", prop: "next_text", label: "다음 시간대로 가는 버튼 — 빈칸을 다 채우면 켜져요 (next_text)", original: ms.next_text, multiline: false }),
      ]),
    ]));

    frag.appendChild(el("div", { style: "margin-bottom:12px;" }, [
      el("button", {
        type: "button",
        class: "btn btn-primary btn-sm",
        text: "+ 원고지 문단 추가",
        onClick: () => {
          const pid = `p${ms.paragraphs.length + 1}`;
          const subId = nextUniqueSubId(`para_${pid}`, ms.paragraphs.map((p) => p.sub_id));
          const newP = { sub_id: subId, id: pid, opens_after_phase: ms.paragraphs.length + 1, template: "{b1} {b2} {b3}", blanks: [], chips: [] };
          ms.paragraphs.push(newP);
          pushStructuralOp({ op: "add_manuscript_paragraph", file: ms.file, sub_id: subId, id: pid, opens_after_phase: newP.opens_after_phase, template: newP.template });
          renderWorkspace();
        },
      }),
    ]));

    for (const para of ms.paragraphs) {
      const curPid = getFieldValue(ms.file, para.sub_id, "id", para.id);
      const curTpl = getFieldValue(ms.file, para.sub_id, "template", para.template);
      const chipOpts = [
        { value: "", label: "(정답 낱말 고르기)" },
        ...para.chips.map((c) => ({
          value: getFieldValue(ms.file, c.sub_id, "id", c.id),
          label: `${getFieldValue(ms.file, c.sub_id, "id", c.id)} — ${getFieldValue(ms.file, c.sub_id, "text", c.text)}`,
        })),
      ];
      frag.appendChild(el("div", { class: "card" }, [
        el("div", { class: "card-header" }, [
          el("div", { class: "card-title-group" }, [
            el("span", { class: "tag tag-ev", text: curPid }),
            el("h3", { class: "card-title", text: `${phaseLabel(getFieldValue(ms.file, para.sub_id, "opens_after_phase", para.opens_after_phase))}이 끝나면 · 빈칸 ${para.blanks.length}개 · 낱말 ${para.chips.length}개` }),
          ]),
          el("button", {
            type: "button",
            class: "btn btn-danger-ghost btn-sm",
            text: "문단 삭제",
            onClick: () => {
              if (!confirm(`원고지 문단 ${curPid}을(를) 삭제할까요?`)) return;
              ms.paragraphs = ms.paragraphs.filter((p) => p.sub_id !== para.sub_id);
              pushStructuralOp({ op: "remove_manuscript_paragraph", file: ms.file, sub_id: para.sub_id });
              renderWorkspace();
            },
          }),
        ]),
        el("div", { class: "card-body" }, [
          createNumberField({ file: ms.file, section: para.sub_id, prop: "opens_after_phase", label: "몇 번째 시간대가 끝나면 나오는지 (opens_after_phase, 1 아침 · 2 낮 · 3 오후 · 4 저녁)", original: para.opens_after_phase ?? 1, min: 0, max: 20 }),
          createTextField({ file: ms.file, section: para.sub_id, prop: "template", label: "원고 문장 ({b1}, {b2}, {b3}이 빈칸 자리)", original: curTpl }),
          el("div", { class: "sub-block", style: "background:#f6f1e7;" }, [
            el("div", { style: "display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;" }, [
              el("strong", { style: "font-size:12.5px;", text: `빈칸 (${para.blanks.length}개)` }),
              el("button", {
                type: "button",
                class: "btn btn-ghost btn-sm",
                text: "+ 빈칸 추가",
                onClick: () => {
                  const subId = nextUniqueSubId(`${curPid}_blank`, para.blanks.map((b) => b.sub_id));
                  const bl = { sub_id: subId, kind: para.blanks.length, correct_chip_id: "" };
                  para.blanks.push(bl);
                  pushStructuralOp({ op: "add_manuscript_blank", file: ms.file, paragraph_sub_id: para.sub_id, sub_id: subId, kind: bl.kind, correct_chip_id: "" });
                  renderWorkspace();
                },
              }),
            ]),
            ...para.blanks.map((bl, bi) => el("div", { style: "border-top:1px solid #e3dac8; padding-top:8px; margin-top:8px;" }, [
              el("div", { style: "display:flex; justify-content:space-between; align-items:center;" }, [
                el("span", { class: "tag tag-id", text: `{b${bi + 1}} (${bl.sub_id})` }),
                el("button", {
                  type: "button",
                  class: "btn btn-danger-ghost btn-sm",
                  text: "삭제",
                  onClick: () => {
                    para.blanks = para.blanks.filter((x) => x.sub_id !== bl.sub_id);
                    pushStructuralOp({ op: "remove_manuscript_blank", file: ms.file, paragraph_sub_id: para.sub_id, sub_id: bl.sub_id });
                    renderWorkspace();
                  },
                }),
              ]),
              createSelectField({ file: ms.file, section: bl.sub_id, prop: "correct_chip_id", label: "정답 낱말 (correct_chip_id)", original: bl.correct_chip_id, kind: "string_name", options: chipOpts }),
            ])),
          ]),
          el("div", { class: "sub-block", style: "background:#f9f6f0; margin-top:10px;" }, [
            el("div", { style: "display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;" }, [
              el("strong", { style: "font-size:12.5px;", text: `고를 수 있는 낱말 (${para.chips.length}개)` }),
              el("button", {
                type: "button",
                class: "btn btn-ghost btn-sm",
                text: "+ 낱말 추가",
                onClick: () => {
                  const cid = `${curPid}_chip_${para.chips.length + 1}`;
                  const subId = nextUniqueSubId(`${curPid}_chip`, para.chips.map((c) => c.sub_id));
                  const ch = { sub_id: subId, kind: 0, id: cid, text: "", unlock: 0, unlock_target: "" };
                  para.chips.push(ch);
                  pushStructuralOp({ op: "add_manuscript_chip", file: ms.file, paragraph_sub_id: para.sub_id, sub_id: subId, kind: 0, id: cid, text: "", unlock: 0, unlock_target: "" });
                  renderWorkspace();
                },
              }),
            ]),
            ...para.chips.map((c) => el("div", { class: "edit-row" }, [
              el("span", { class: "tag tag-id", text: getFieldValue(ms.file, c.sub_id, "id", c.id) }),
              (() => {
                const inp = el("input", { class: "field-input", placeholder: "낱말", value: getFieldValue(ms.file, c.sub_id, "text", c.text) });
                inp.addEventListener("change", () => setFieldValue(ms.file, c.sub_id, "text", inp.value, c.text, "string"));
                inp.dataset.fkey = editKey(ms.file, c.sub_id, "text");
                return inp;
              })(),
              (() => {
                const sel = el("select", { class: "field-input" }, unlockOpts.map((o) => el("option", { value: o.value, text: o.label.split(" (")[0], selected: Number(getFieldValue(ms.file, c.sub_id, "unlock", c.unlock)) === o.value })));
                sel.addEventListener("change", () => setFieldValue(ms.file, c.sub_id, "unlock", parseInt(sel.value, 10), c.unlock, "int"));
                return sel;
              })(),
              (() => {
                const inp = el("input", { class: "field-input", placeholder: "조건이 되는 증거·사물 id 또는 인물/질문 (예: choi_dohyeon/q1)", value: getFieldValue(ms.file, c.sub_id, "unlock_target", c.unlock_target) });
                inp.addEventListener("change", () => setFieldValue(ms.file, c.sub_id, "unlock_target", inp.value, c.unlock_target, "string_name"));
                inp.dataset.fkey = editKey(ms.file, c.sub_id, "unlock_target");
                return inp;
              })(),
              el("button", {
                type: "button",
                class: "btn btn-danger-ghost btn-sm",
                text: "✕",
                onClick: () => {
                  para.chips = para.chips.filter((x) => x.sub_id !== c.sub_id);
                  pushStructuralOp({ op: "remove_manuscript_chip", file: ms.file, paragraph_sub_id: para.sub_id, sub_id: c.sub_id });
                  renderWorkspace();
                },
              }),
            ])),
          ]),
        ]),
      ]));
    }
    return frag;
  }

  // -------------------------------------------------------------------------
  // Tab: Front Page Layout & Aftermath (FrontPageData)
  // -------------------------------------------------------------------------
  function renderFrontPageTab() {
    const frag = document.createDocumentFragment();
    const fp = state.data.front_page;
    if (!fp || !fp.exists) {
      frag.appendChild(el("div", { class: "empty-state" }, [
        el("p", { text: "신문 1면 데이터(assets/data/court)를 찾지 못했어요." }),
      ]));
      return frag;
    }
    const axisOpts = (fp.axes || ["power", "drama", "ensemble", "unconfirmed"]).map((a) => ({ value: a, label: axisLabel(a) }));
    const allEvOpts = getAllEvidenceOptions().filter((o) => !o.id.startsWith("mc_"));

    frag.appendChild(el("div", { class: "section-header" }, [
      el("div", {}, [
        el("h2", { text: "신문 1면" }),
        el("p", { class: "section-desc", text: "엔딩 직전에 짜는 신문 1면이에요. 고른 헤드라인·사진·문단의 관점에 따라 기사와 파장이 달라져요." }),
      ]),
    ]));

    frag.appendChild(el("div", { class: "card", style: "background:#faf6ee;" }, [
      el("div", { class: "card-body" }, [
        el("div", { style: "display:grid; grid-template-columns:repeat(auto-fit, minmax(180px, 1fr)); gap:10px;" }, [
          createNumberField({ file: fp.file, section: "__resource__", prop: "headline_slots", label: "헤드라인 빈칸 수", original: fp.headline_slots ?? 2, min: 1, max: 5 }),
          createNumberField({ file: fp.file, section: "__resource__", prop: "vote_headline", label: "헤드라인의 관점 점수", original: fp.vote_headline ?? 2, min: 0, max: 10 }),
          createNumberField({ file: fp.file, section: "__resource__", prop: "vote_photo", label: "사진의 관점 점수", original: fp.vote_photo ?? 1, min: 0, max: 10 }),
          createNumberField({ file: fp.file, section: "__resource__", prop: "vote_paragraph", label: "문단의 관점 점수", original: fp.vote_paragraph ?? 1, min: 0, max: 10 }),
        ]),
        createTextField({ file: fp.file, section: "__resource__", prop: "no_draft_text", label: "쓴 초고가 없을 때 문구 (no_draft_text)", original: fp.no_draft_text, multiline: false }),
        createTextField({ file: fp.file, section: "__resource__", prop: "blank_text", label: "빈칸 표기 (blank_text)", original: fp.blank_text, multiline: false }),
      ]),
    ]));

    // Words
    frag.appendChild(el("div", { class: "card" }, [
      el("div", { class: "card-header" }, [
        el("h3", { class: "card-title", text: `헤드라인 낱말 (${fp.words.length}개)` }),
        el("button", {
          type: "button",
          class: "btn btn-primary btn-sm",
          text: "+ 낱말 추가",
          onClick: () => {
            const subId = nextUniqueSubId("w_word", fp.words.map((x) => x.sub_id));
            const wid = `word_${fp.words.length + 1}`;
            const w = { sub_id: subId, id: wid, text: "", axis: fp.axes[0] || "power", requires: [] };
            fp.words.push(w);
            pushStructuralOp({ op: "add_fp_word", file: fp.file, sub_id: subId, id: wid, text: "", axis: w.axis, requires: [] });
            renderWorkspace();
          },
        }),
      ]),
      el("div", { class: "card-body" }, fp.words.map((w) => el("div", { class: "edit-row" }, [
        el("span", { class: "tag tag-id", text: w.id }),
        (() => {
          const inp = el("input", { class: "field-input", value: getFieldValue(fp.file, w.sub_id, "text", w.text), placeholder: "헤드라인 낱말" });
          inp.addEventListener("change", () => setFieldValue(fp.file, w.sub_id, "text", inp.value, w.text, "string"));
          inp.dataset.fkey = editKey(fp.file, w.sub_id, "text");
          return inp;
        })(),
        (() => {
          const sel = el("select", { class: "field-input" }, axisOpts.map((o) => el("option", { value: o.value, text: o.label, selected: getFieldValue(fp.file, w.sub_id, "axis", w.axis) === o.value })));
          sel.addEventListener("change", () => setFieldValue(fp.file, w.sub_id, "axis", sel.value, w.axis, "string_name"));
          return sel;
        })(),
        (() => {
          const reqs = getFieldValue(fp.file, w.sub_id, "requires", w.requires || []);
          const inp = el("input", { class: "field-input", value: reqs.join(", "), placeholder: "조건 (예: court:0, secret:s10)" });
          inp.addEventListener("change", () => setFieldValue(fp.file, w.sub_id, "requires", inp.value.split(",").map((s) => s.trim()).filter(Boolean), w.requires || [], "string_name_array"));
          return inp;
        })(),
        el("button", {
          type: "button",
          class: "btn btn-danger-ghost btn-sm",
          text: "✕",
          onClick: () => {
            fp.words = fp.words.filter((x) => x.sub_id !== w.sub_id);
            pushStructuralOp({ op: "remove_fp_word", file: fp.file, sub_id: w.sub_id });
            renderWorkspace();
          },
        }),
      ]))),
    ]));

    // Photos & Paragraphs axis mapping
    frag.appendChild(el("div", { class: "card" }, [
      el("div", { class: "card-header" }, [
        el("h3", { class: "card-title", text: `사진·문단의 관점 (사진 ${fp.photos.length}개 · 문단 ${fp.paragraphs.length}개)` }),
        el("div", { style: "display:flex; gap:6px;" }, [
          el("button", {
            type: "button",
            class: "btn btn-ghost btn-sm",
            text: "+ 사진 추가",
            onClick: () => {
              const subId = nextUniqueSubId("ph_fp", fp.photos.map((x) => x.sub_id));
              const ph = { sub_id: subId, clue_id: "", axis: fp.axes[0] || "power" };
              fp.photos.push(ph);
              pushStructuralOp({ op: "add_fp_photo", file: fp.file, sub_id: subId, clue_id: "", axis: ph.axis });
              renderWorkspace();
            },
          }),
          el("button", {
            type: "button",
            class: "btn btn-ghost btn-sm",
            text: "+ 문단 추가",
            onClick: () => {
              const subId = nextUniqueSubId("pa_fp", fp.paragraphs.map((x) => x.sub_id));
              const pa = { sub_id: subId, paragraph_id: `p${fp.paragraphs.length + 1}`, axis: fp.axes[0] || "power" };
              fp.paragraphs.push(pa);
              pushStructuralOp({ op: "add_fp_paragraph", file: fp.file, sub_id: subId, paragraph_id: pa.paragraph_id, axis: pa.axis });
              renderWorkspace();
            },
          }),
        ]),
      ]),
      el("div", { class: "card-body" }, [
        ...fp.paragraphs.map((pa) => el("div", { class: "edit-row" }, [
          (() => {
            const inp = el("input", { class: "field-input", value: getFieldValue(fp.file, pa.sub_id, "paragraph_id", pa.paragraph_id), placeholder: "문단 ID (p1)" });
            inp.addEventListener("change", () => setFieldValue(fp.file, pa.sub_id, "paragraph_id", inp.value, pa.paragraph_id, "string_name"));
            inp.dataset.fkey = editKey(fp.file, pa.sub_id, "paragraph_id");
            return inp;
          })(),
          (() => {
            const sel = el("select", { class: "field-input" }, axisOpts.map((o) => el("option", { value: o.value, text: o.label, selected: getFieldValue(fp.file, pa.sub_id, "axis", pa.axis) === o.value })));
            sel.addEventListener("change", () => setFieldValue(fp.file, pa.sub_id, "axis", sel.value, pa.axis, "string_name"));
            return sel;
          })(),
          el("button", {
            type: "button",
            class: "btn btn-danger-ghost btn-sm",
            text: "문단 삭제",
            onClick: () => {
              fp.paragraphs = fp.paragraphs.filter((x) => x.sub_id !== pa.sub_id);
              pushStructuralOp({ op: "remove_fp_paragraph", file: fp.file, sub_id: pa.sub_id });
              renderWorkspace();
            },
          }),
        ])),
        el("hr", { style: "border:none; border-top:1px solid #e3dac8; margin:10px 0;" }),
        ...fp.photos.map((ph) => el("div", { class: "edit-row" }, [
          (() => {
            const curClue = getFieldValue(fp.file, ph.sub_id, "clue_id", ph.clue_id);
            const opts = [{ value: "", label: "(사진 증거 선택)" }, ...allEvOpts.map((o) => ({ value: o.id, label: o.label }))];
            if (curClue && !opts.some((o) => o.value === curClue)) opts.splice(1, 0, { value: curClue, label: `[목록에 없음] ${curClue}` });
            const sel = el("select", { class: "field-input" }, opts.map((o) => el("option", { value: o.value, text: o.label, selected: o.value === curClue })));
            sel.addEventListener("change", () => setFieldValue(fp.file, ph.sub_id, "clue_id", sel.value, ph.clue_id, "string_name"));
            return sel;
          })(),
          (() => {
            const sel = el("select", { class: "field-input" }, axisOpts.map((o) => el("option", { value: o.value, text: o.label, selected: getFieldValue(fp.file, ph.sub_id, "axis", ph.axis) === o.value })));
            sel.addEventListener("change", () => setFieldValue(fp.file, ph.sub_id, "axis", sel.value, ph.axis, "string_name"));
            return sel;
          })(),
          el("button", {
            type: "button",
            class: "btn btn-danger-ghost btn-sm",
            text: "✕",
            onClick: () => {
              fp.photos = fp.photos.filter((x) => x.sub_id !== ph.sub_id);
              pushStructuralOp({ op: "remove_fp_photo", file: fp.file, sub_id: ph.sub_id });
              renderWorkspace();
            },
          }),
        ])),
      ]),
    ]));

    // Aftermaths
    const renderAftermathSection = (title, list, isDefault) =>
      el("div", { class: "card" }, [
        el("div", { class: "card-header" }, [
          el("h3", { class: "card-title", text: `${title} (${list.length}개)` }),
          el("button", {
            type: "button",
            class: "btn btn-primary btn-sm",
            text: "+ 파장 문구 추가",
            onClick: () => {
              const subId = nextUniqueSubId(isDefault ? "df_fp" : "af_fp", list.map((x) => x.sub_id));
              const af = { sub_id: subId, axis: fp.axes[0] || "power", ending_ids: [], requires: [], text: "" };
              list.push(af);
              pushStructuralOp({ op: "add_fp_aftermath", file: fp.file, sub_id: subId, is_default: isDefault, axis: af.axis, ending_ids: [], requires: [], text: "" });
              renderWorkspace();
            },
          }),
        ]),
        el("div", { class: "card-body" }, list.map((af) => {
          const curAxis = getFieldValue(fp.file, af.sub_id, "axis", af.axis);
          const curEndings = getFieldValue(fp.file, af.sub_id, "ending_ids", af.ending_ids || []);
          const curReqs = getFieldValue(fp.file, af.sub_id, "requires", af.requires || []);
          return el("div", { class: "sub-block", style: "background:#f9f6f0; margin-bottom:10px;" }, [
            el("div", { style: "display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:6px;" }, [
              el("span", { class: "tag tag-warn", text: axisLabel(curAxis), title: af.sub_id }),
              el("button", {
                type: "button",
                class: "btn btn-danger-ghost btn-sm",
                text: "삭제",
                onClick: () => {
                  const idx = list.indexOf(af);
                  if (idx >= 0) list.splice(idx, 1);
                  pushStructuralOp({ op: "remove_fp_aftermath", file: fp.file, sub_id: af.sub_id, is_default: isDefault });
                  renderWorkspace();
                },
              }),
            ]),
            createSelectField({ file: fp.file, section: af.sub_id, prop: "axis", label: "관점 (axis)", original: af.axis, kind: "string_name", options: axisOpts }),
            !isDefault
              ? (() => {
                  const inp = el("input", { class: "field-input", value: curEndings.join(", "), placeholder: "예: true_ending, normal_ending" });
                  inp.addEventListener("change", () => setFieldValue(fp.file, af.sub_id, "ending_ids", inp.value.split(",").map((s) => s.trim()).filter(Boolean), af.ending_ids || [], "string_name_array"));
                  return el("div", { class: "field-row" }, [el("div", { class: "field-label-bar" }, [el("span", { class: "field-label", text: "나올 엔딩 id (쉼표로 구분)" })]), inp]);
                })()
              : null,
            !isDefault
              ? (() => {
                  const inp = el("input", { class: "field-input", value: curReqs.join(", "), placeholder: "예: secret:s10, court:4" });
                  inp.addEventListener("change", () => setFieldValue(fp.file, af.sub_id, "requires", inp.value.split(",").map((s) => s.trim()).filter(Boolean), af.requires || [], "string_name_array"));
                  return el("div", { class: "field-row" }, [el("div", { class: "field-label-bar" }, [el("span", { class: "field-label", text: "조건 (쉼표로 구분)" })]), inp]);
                })()
              : null,
            createTextField({ file: fp.file, section: af.sub_id, prop: "text", label: "파장 문구 (text)", original: af.text }),
          ]);
        })),
      ]);

    frag.appendChild(renderAftermathSection("조건이 맞을 때의 파장", fp.aftermaths, false));
    frag.appendChild(renderAftermathSection("관점별 기본 파장", fp.default_aftermaths, true));
    return frag;
  }

  // -------------------------------------------------------------------------
  // Navigation & Counts
  // -------------------------------------------------------------------------
  // -------------------------------------------------------------------------
  // 이야기 순서 메뉴
  // -------------------------------------------------------------------------
  const AXIS_LABELS = { power: "권력·비리", drama: "인간 드라마", ensemble: "상가 군상", unconfirmed: "미확인 의혹" };

  function evidenceNames(ids) {
    const catalog = getEvidenceCatalog({ includeCrops: true, includeQuiz: true });
    return ids.map((id) => (catalog.find((it) => it.id === id) || {}).name || id).join(", ");
  }

  function axisLabel(axis) {
    return AXIS_LABELS[axis] || axis;
  }

  function phaseLabel(n) {
    const tl = state.data.field.timeline;
    const ph = tl.phases[Number(n) - 1];
    return (ph && getFieldValue(tl.file, ph.sub_id, "time_label", ph.time_label)) || `${n}번째 시간대`;
  }

  function phaseRange(first, last) {
    if (!last) return `${phaseLabel(first)}부터 끝까지`;
    return Number(first) === Number(last) ? phaseLabel(first) : `${phaseLabel(first)}~${phaseLabel(last)}`;
  }

  function interviewTitle(subTab) {
    if (subTab === "attitude") return state.data.interviews.sessions[0]?.title || "면담";
    const sess = state.data.interviews.sessions[subTab];
    return sess ? sess.title : "면담";
  }

  function courtRoundOf(st) {
    return Number(getFieldValue(state.data.court.file, st.sub_id, "round_number", st.round_number)) || 1;
  }

  // 편집 중인 증인의 회차를 바꾸면 화면도 그 회차로 따라간다
  function followSelectedCourtRound() {
    const st = state.data.court.stages.find((x) => x.sub_id === state.selectedCourtStageSubId);
    if (st) state.courtRound = courtRoundOf(st);
  }

  // 메뉴 항목: { icon, label, count, tab, sub?, round?, child? }. 순서는 게임이 진행되는 순서다.
  function buildNavGroups() {
    const d = state.data;
    const floorCount = d.field.floors.reduce((n, f) => n + f.people.length + f.objects.length, 0);
    const sessions = d.interviews.sessions.map((s, idx) => ({ s, idx, count: s.statements.length + s.choices.length }));
    const story = [
      { icon: "🎬", label: "오프닝", count: d.opening.steps.length, tab: "opening" },
      {
        icon: "🏢",
        label: "현장 취재",
        count: floorCount + d.field.timeline.phases.length + d.field.timeline.cutscenes.length,
        tab: "field",
      },
    ];
    story.push({ icon: "📦", label: "사물 대사", count: d.field.floors.reduce((n, f) => n + f.objects.length, 0), tab: "objects", child: true });
    if (d.manuscript) {
      story.push({ icon: "📝", label: "원고지", count: d.manuscript.paragraphs.length, tab: "manuscript", child: true });
    }
    for (const { s, idx, count } of sessions) {
      story.push({ icon: "🎙", label: s.title, count, tab: "interviews", sub: idx });
    }
    story.push({ icon: "📢", label: "수사 발표", tab: "court", sub: "investigation" });

    const rounds = new Set(d.court.stages.map(courtRoundOf));
    rounds.add(1);
    const lastRound = Math.max(...rounds);
    for (let r = 1; r <= lastRound; r++) {
      story.push({
        icon: "⚖️",
        label: `법정 ${r}회차`,
        count: d.court.stages.filter((st) => courtRoundOf(st) === r).length,
        tab: "court",
        sub: "stages",
        round: r,
      });
    }
    if (d.front_page) {
      story.push({ icon: "📰", label: "신문 1면", count: d.front_page.words.length + d.front_page.aftermaths.length, tab: "front_page" });
    }
    story.push({ icon: "🏁", label: "엔딩", count: d.court.endings.length, tab: "court", sub: "endings" });

    const store = [
      { icon: "🗂", label: "증거·인물", count: d.clues.length, tab: "clues" },
      { icon: "🔍", label: "사진 핵심 부분", count: state.photoRegionsDraft.reduce((n, p) => n + p.regions.length, 0), tab: "photo_regions" },
    ];
    if (d.rediscovery) {
      const rd = d.rediscovery;
      store.push({ icon: "🔁", label: "다시 볼 기록", count: rd.points.length + rd.items.length + rd.keywords.length, tab: "rediscovery" });
    }
    const extraCount = (d.extra_texts || []).reduce((n, f) => n + (f.sections || []).reduce((m, s) => m + (s.fields || []).filter((x) => !isHiddenExtra(x, f.file)).length, 0), 0);
    store.push({ icon: "✨", label: "기타 문구", count: extraCount, tab: "extra_texts" });
    return [
      { label: "이야기 순서", items: story },
      { label: "재료 창고", items: store },
    ];
  }

  function isNavItemActive(it) {
    if (it.tab !== state.activeTab) return false;
    if (it.tab === "interviews") {
      return it.sub === (state.interviewSubTab === "attitude" ? 0 : state.interviewSubTab);
    }
    if (it.tab === "court") {
      return it.sub === state.courtSubTab && (it.sub !== "stages" || it.round === state.courtRound);
    }
    return true;
  }

  function renderNav() {
    const nav = $("#nav-tabs");
    if (!nav || !state.data) return;
    const left = nav.scrollLeft;
    nav.replaceChildren(
      ...buildNavGroups().flatMap((g) => [
        el("div", { class: "nav-group-label", text: g.label }),
        ...g.items.map((it) =>
          el("button", {
            type: "button",
            class: `nav-item${it.child ? " nav-child" : ""}${isNavItemActive(it) ? " active" : ""}`,
            onClick: () => openNavItem(it),
          }, [
            el("span", { class: "nav-icon", text: it.icon }),
            el("span", { class: "nav-label", text: it.label }),
            it.count === undefined ? null : el("span", { class: "nav-count", text: String(it.count) }),
          ])
        ),
      ])
    );
    nav.scrollLeft = left;
    const active = nav.querySelector(".nav-item.active .nav-label");
    const toggle = $("#btn-nav-toggle");
    if (toggle) toggle.textContent = `☰ ${active ? active.textContent : "화면 고르기"} ▾`;
  }

  function setNavOpen(open) {
    $(".sidebar").classList.toggle("is-open", open);
    $("#btn-nav-toggle").setAttribute("aria-expanded", open ? "true" : "false");
  }

  function openNavItem(it) {
    setNavOpen(false);
    if (it.tab === "interviews") state.interviewSubTab = it.sub;
    if (it.tab === "court") {
      state.courtSubTab = it.sub;
      if (it.sub === "stages") state.courtRound = it.round;
      state.selectedCourtStageSubId = null;
    }
    switchTab(it.tab);
  }

  function switchTab(tab) {
    state.activeTab = tab;
    if (state.search.trim()) clearSearch();
    renderWorkspace();
  }

  function clearSearch() {
    state.search = "";
    const inp = $("#global-search");
    if (inp) inp.value = "";
    $("#search-count").textContent = "";
  }

  // 화면마다 보던 위치를 기억한다
  const viewScroll = new Map();
  let lastViewKey = "";

  function currentViewKey() {
    if (state.search.trim()) return "search";
    const t = state.activeTab;
    const sub =
      t === "clues" ? state.clueFilter
      : t === "field" ? `${state.fieldSubTab}/${state.fieldKindFilter}`
      : t === "objects" ? `${state.objectFilter}/${state.objectPlace}`
      : t === "interviews" ? state.interviewSubTab
      : t === "court" ? `${state.courtSubTab}/${state.courtRound}`
      : "";
    return `${t}:${sub}`;
  }

  // ---- 카드 접기: 카드가 3개 이상인 화면은 접어 두고, 누른 것만 펼친다
  function cardKey(card) {
    const own = card.dataset.cardKey;
    if (own) return `card:${own}`;
    const title = card.querySelector(":scope > .card-header .card-title");
    return `card:${currentViewKey()}:${title ? title.textContent : ""}`;
  }

  function setCardOpen(card, open) {
    card.classList.toggle("is-collapsed", !open);
    const head = card.querySelector(":scope > .card-header");
    if (head) head.setAttribute("aria-expanded", open ? "true" : "false");
    state.uiOpen.set(cardKey(card), open);
  }

  function setupCardFolding(ws) {
    const cards = $$(":scope > .card", ws).filter(
      (c) => c.querySelector(":scope > .card-header .card-title") && c.querySelector(":scope > .card-body")
    );
    if (cards.length < 3) return;
    for (const card of cards) {
      const head = card.querySelector(":scope > .card-header");
      const open = isUiOpen(cardKey(card), false);
      card.classList.add("is-foldable");
      card.classList.toggle("is-collapsed", !open);
      head.setAttribute("role", "button");
      head.setAttribute("tabindex", "0");
      head.setAttribute("aria-expanded", open ? "true" : "false");
      const toggle = (e) => {
        if (e.target !== head && e.target.closest("button, input, textarea, select, a, label")) return;
        setCardOpen(card, card.classList.contains("is-collapsed"));
      };
      head.addEventListener("click", toggle);
      head.addEventListener("keydown", (e) => {
        if (e.target === head && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          toggle(e);
        }
      });
    }
    const allButton = (text, open) =>
      el("button", { type: "button", class: "btn btn-ghost btn-sm", text, onClick: () => cards.forEach((c) => setCardOpen(c, open)) });
    ws.insertBefore(el("div", { class: "fold-all-bar" }, [allButton("모두 펼치기", true), allButton("모두 접기", false)]), cards[0]);
  }

  // ---- 전체 검색: 모든 화면의 글에서 찾아 그 칸으로 바로 간다
  function collectAllTexts() {
    const d = state.data;
    const out = new Map();
    const visit = (key, name, where, nav, value) => {
      const v = String(value ?? "");
      if (!v.trim() || out.has(key)) return;
      // 결과에는 영어 id 대신 사람이 읽는 이름만
      const clue = nav.tab === "clues" ? d.clues.find((c) => key.startsWith(`${c.file}|`)) : null;
      const place = clue
        ? `증거·인물 · ${getFieldValue(clue.file, "__resource__", "display_name", clue.display_name)}`
        : where.replace(/ · (상태|대목|낱말)? ?[a-z][A-Za-z0-9_]*(?= · |$)/g, "");
      out.set(key, { key, name, where: place, nav, value: v });
    };
    findRequiredTextProblems(null, visit);
    const more = (file, section, prop, orig, name, where, nav) =>
      visit(editKey(file, section, prop), name, where, nav, getFieldValue(file, section, prop, orig));
    const moreLines = (file, section, prop, orig, name, where, nav) =>
      (getFieldValue(file, section, prop, orig || []) || []).forEach((line, i) =>
        visit(`${editKey(file, section, prop)}|${i}`, name, where, nav, line)
      );
    for (const c of d.clues) {
      const where = `증거·인물 · ${getFieldValue(c.file, "__resource__", "display_name", c.display_name)}`;
      const nav = { tab: "clues", clueFilter: clueCategoryOf(c) };
      for (const [prop, name] of [["photo_caption", "사진 아래 손글씨"], ["person_note", "인물 카드 한 줄 메모"], ["transcript_line", "녹음에 담긴 말"], ["memo_text", "목격 메모 본문"]]) {
        more(c.file, "__resource__", prop, c[prop], name, where, nav);
      }
    }
    for (const st of d.opening.steps) {
      more(d.opening.file, st.sub_id, "note", st.note, "연출 메모", `오프닝 · #${st.index}`, { tab: "opening", selectedOpeningSubId: st.sub_id, dialogueViewMode: "node" });
    }
    for (const fl of d.field.floors) {
      for (const o of fl.objects) {
        const nav = objectNav(o);
        const where = `${fl.floor_label} · ${o.display_name || o.id}`;
        for (const sh of shotsForObject(o)) {
          const file = d.photo_shots.file;
          for (const st of sh.stages) more(file, st.sub_id, "label", st.label, "찍을 때 뜨는 이름", where, nav);
          more(file, sh.sub_id, "success_line", sh.success_line, "잘 찍었을 때", where, nav);
        }
      }
    }
    const mainIdx = 0;
    const ivNav = (sessionIdx, type, subId) => ({ tab: "interviews", interviewSubTab: sessionIdx, dialogueViewMode: "node", selectedInterviewNode: { sessionIdx, type, subId } });
    const att = d.interviews.attitude_tuning;
    for (const lv of att.levels || []) {
      const where = `공통 대사 · 형사 태도 ${lv.level_name}`;
      more(att.file, lv.sub_id, "wrong_line", lv.wrong_line, "틀린 증거를 냈을 때", where, ivNav(mainIdx, "common", "__resource__"));
      more(att.file, lv.sub_id, "repeat_line", lv.repeat_line, "같은 증거를 또 냈을 때", where, ivNav(mainIdx, "common", "__resource__"));
    }
    d.interviews.sessions.forEach((sess, idx) => {
      for (const st of sess.statements) {
        const where = `${sess.title} · 진술 ${st.id}`;
        const nav = ivNav(idx, "statement", st.sub_id);
        for (const ch of (st.challenges || []).slice(0, 1)) {
          more(sess.file, ch.sub_id, "quiz_prompt", ch.quiz_prompt, "객관식 질문", where, nav);
          const fu = ch.follow_up;
          const presents = fu && String(getFieldValue(sess.file, fu.sub_id, "present_option_text", fu.present_option_text) || "").trim();
          const showsWitnesses = fu && (!presents || String(getFieldValue(sess.file, fu.sub_id, "witness_option_text", fu.witness_option_text) || "").trim());
          for (const o of [...(ch.quiz_options || []), ...((showsWitnesses && fu.witnesses) || [])]) {
            if (getFieldValue(sess.file, o.sub_id, "is_correct", o.is_correct)) more(sess.file, o.sub_id, "success_line", o.success_line, "고르면 형사 답변", where, nav);
            else more(sess.file, o.sub_id, "detective_line", o.detective_line, "오답을 고르면 받아치는 대사", where, nav);
          }
          if (presents) {
            more(sess.file, fu.sub_id, "present_option_text", fu.present_option_text, "증거를 낼 때 기자의 첫마디", where, nav);
            more(sess.file, fu.sub_id, "present_success_line", fu.present_success_line, "증거를 더 낸 뒤 형사 반응", where, nav);
          }
        }
      }
    });
    for (const cs of d.field.timeline.cutscenes) {
      const where = `장면 · ${cs.speaker}`;
      const nav = { tab: "field", fieldSubTab: "timeline" };
      const shots = shotsForScene(cs);
      if (!shots.length) more(d.field.timeline.file, cs.sub_id, "photo_card_caption", cs.photo_card_caption, "촬영 카드에 적힌 글", where, nav);
      for (const sh of shots) {
        for (const st of sh.stages) more(d.photo_shots.file, st.sub_id, "label", st.label, "찍을 때 뜨는 이름", where, nav);
        more(d.photo_shots.file, sh.sub_id, "success_line", sh.success_line, "잘 찍었을 때", where, nav);
      }
    }
    for (const entry of d.extra_texts || []) {
      for (const sec of entry.sections || []) {
        for (const f of sec.fields || []) {
          if (!EXTRA_OPTIONAL_PROPS.has(f.prop) || isHiddenExtra(f, entry.file)) continue;
          const where = `기타 문구 · ${extraFileName(entry.file)}`;
          const nav = { tab: "extra_texts" };
          if (f.kind === "string_array") moreLines(entry.file, sec.section, f.prop, f.value, extraFieldName(f.prop), where, nav);
          else more(entry.file, sec.section, f.prop, f.value, extraFieldName(f.prop), where, nav);
        }
      }
    }
    return Array.from(out.values());
  }

  const SEARCH_LIMIT = 80;

  function renderSearchResults(query) {
    const q = query.toLowerCase();
    const hits = collectAllTexts().filter((t) => t.value.toLowerCase().includes(q));
    $("#search-count").textContent = `${hits.length}건`;
    const snippet = (v) => {
      const i = v.toLowerCase().indexOf(q);
      const from = Math.max(0, i - 30);
      return [
        `${from > 0 ? "…" : ""}${v.slice(from, i)}`,
        el("mark", { text: v.slice(i, i + q.length) }),
        `${v.slice(i + q.length, i + q.length + 60)}${v.length > i + q.length + 60 ? "…" : ""}`,
      ];
    };
    return el("div", {}, [
      el("div", { class: "search-head" }, [
        el("span", { text: `모든 화면에서 "${query}" ${hits.length}건${hits.length > SEARCH_LIMIT ? ` (앞 ${SEARCH_LIMIT}건만 보여요)` : ""}` }),
        el("button", {
          type: "button",
          class: "btn btn-ghost btn-sm",
          text: "닫기 ✕",
          onClick: () => {
            clearSearch();
            renderWorkspace();
          },
        }),
      ]),
      ...hits.slice(0, SEARCH_LIMIT).map((hit) =>
        el("button", { type: "button", class: "search-hit", onClick: () => goToRequiredField({ key: hit.key.split("|").slice(0, 3).join("|"), nav: hit.nav, query: hit.value }) }, [
          el("span", { class: "search-hit-where", text: `${hit.where} · ${hit.name}` }),
          el("span", { class: "search-hit-text" }, snippet(hit.value)),
        ])
      ),
      hits.length ? null : el("div", { class: "empty-state", text: "찾는 글이 없어요." }),
    ]);
  }

  document.addEventListener("input", (e) => fitTextarea(e.target));
  document.addEventListener("focusin", (e) => fitTextarea(e.target));
  let fitTimer = 0;
  window.addEventListener("resize", () => {
    clearTimeout(fitTimer);
    fitTimer = setTimeout(() => fitTextareas(), 120);
  });
  // 접혀 있다가 펼쳐지는 칸, 모달 안의 칸도 보이는 순간 맞춘다
  new MutationObserver((records) => {
    for (const rec of records) {
      for (const n of rec.addedNodes) if (n.nodeType === 1) fitTextareas(n.parentElement || n);
      if (rec.type === "attributes" && rec.target.nodeType === 1) fitTextareas(rec.target);
    }
  }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "open", "hidden"] });

  // 새로 고른 블럭(또는 방금 만들거나 옮긴 블럭)이 편집 창 위에 보이게 화면과 흐름을 옮긴다
  let lastRevealed = "";
  function revealNode(ws, viewKey) {
    const flashSub = state.flashNodeSub;
    state.flashNodeSub = null;
    const focusKey = state.focusFieldKey;
    state.focusFieldKey = null;
    const selected = ws.querySelector(".node-block.selected");
    const selKey = selected ? `${viewKey}:${selected.dataset.nodeSub || ""}` : "";
    const isNew = selKey !== "" && selKey !== lastRevealed;
    lastRevealed = selKey;
    const flash = flashSub ? ws.querySelector(`.node-block[data-node-sub="${CSS.escape(flashSub)}"]`) : null;
    const node = flash || (isNew ? selected : null);
    const canvas = node && node.closest(".node-canvas");
    if (!canvas && !focusKey) return;
    // 흐름 화면의 스크롤 복원(rAF)이 끝난 뒤에 옮긴다
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (canvas && canvas.isConnected) {
          const space = canvas.closest(".node-workspace.has-selection");
          if (space) space.scrollIntoView({ block: "start" });
          const cr = canvas.getBoundingClientRect();
          const nr = node.getBoundingClientRect();
          canvas.scrollLeft += nr.left - cr.left - Math.max(0, (canvas.clientWidth - nr.width) / 2);
          canvas.scrollTop += nr.top - cr.top - 12;
          if (canvas.dataset.scrollKey) {
            state.nodeCanvasScroll.set(canvas.dataset.scrollKey, { left: canvas.scrollLeft, top: canvas.scrollTop });
          }
          if (flash) {
            flash.classList.add("is-flash");
            setTimeout(() => flash.classList.remove("is-flash"), 1800);
          }
        }
        const field = focusKey && ws.querySelector(`[data-fkey="${CSS.escape(focusKey)}"]`);
        if (field) {
          const body = field.closest(".bottom-inspector-body");
          if (body) body.scrollTop += field.getBoundingClientRect().top - body.getBoundingClientRect().top - 90;
          else field.scrollIntoView({ block: "center" });
          field.focus({ preventScroll: true });
          if (field.select && /^새 선택지$/.test(field.value)) field.select();
        }
      })
    );
  }

  function renderWorkspace() {
    if (!state.data) return;
    scheduleSnapshot();
    followSelectedCourtRound();
    renderNav();
    const ws = $("#workspace");
    const prevWsScrollTop = ws.scrollTop;
    const prevInsp = ws.querySelector(".bottom-inspector-body");
    const prevInspKey = prevInsp ? prevInsp.dataset.scrollKey : null;
    const prevInspTop = prevInsp ? prevInsp.scrollTop : 0;
    $$(".node-canvas[data-scroll-key]", ws).forEach((c) => {
      state.nodeCanvasScroll.set(c.dataset.scrollKey, { left: c.scrollLeft, top: c.scrollTop });
    });
    if (lastViewKey) viewScroll.set(lastViewKey, { ws: prevWsScrollTop, win: window.scrollY });
    const viewKey = currentViewKey();
    const viewChanged = viewKey !== lastViewKey;
    lastViewKey = viewKey;
    ws.innerHTML = "";
    try {
      if (state.search.trim()) {
        ws.appendChild(renderSearchResults(state.search.trim()));
        if (viewChanged) {
          ws.scrollTop = 0;
          window.scrollTo(0, 0);
        }
        return;
      }
      if (
        state.data.clues.length === 0 &&
        state.data.opening.steps.length === 0 &&
        state.data.field.floors.length === 0 &&
        state.data.interviews.sessions.length === 0 &&
        (!state.data.extra_texts || state.data.extra_texts.length === 0)
      ) {
        ws.appendChild(
          el("div", { class: "empty-state" }, [
            el("p", { text: `현재 연결된 곳(${state.backend ? state.backend.label : "없음"})에서 게임 데이터 파일(assets/data/*.tres)을 찾지 못했어요.` }),
            el("p", { style: "font-size:12px; margin-top:6px;", text: "저장소 이름이 게임 저장소(소유자/저장소이름)와 브랜치(main)가 맞는지 상단의 '연결 변경'에서 확인해 주세요." }),
            el("button", { class: "btn btn-primary btn-sm", style: "margin-top:10px;", text: "연결 변경 열기", onClick: openConnectModal }),
          ])
        );
        return;
      }
      let content;
      switch (state.activeTab) {
        case "clues":
          content = renderCluesTab();
          break;
        case "opening":
          content = renderOpeningTab();
          break;
        case "field":
          content = renderFieldTab();
          break;
        case "objects":
          content = renderObjectsTab();
          break;
        case "interviews":
          content = renderInterviewsTab();
          break;
        case "rediscovery":
          content = renderRediscoveryTab();
          break;
        case "manuscript":
          content = renderManuscriptTab();
          break;
        case "court":
          content = renderCourtTab();
          break;
        case "front_page":
          content = renderFrontPageTab();
          break;
        case "photo_regions":
          content = renderPhotoRegionsTab();
          break;
        case "extra_texts":
          content = renderExtraTextsTab();
          break;
        default:
          content = document.createDocumentFragment();
      }
      ws.appendChild(content);
      fitTextareas(ws);
      $$(".node-canvas[data-scroll-key]", ws).forEach((c) => {
        if (typeof c._restoreScroll === "function") c._restoreScroll();
      });
      setupCardFolding(ws);
      if (viewChanged) {
        const saved = viewScroll.get(viewKey) || { ws: 0, win: 0 };
        ws.scrollTop = saved.ws;
        window.scrollTo(0, saved.win);
      } else {
        ws.scrollTop = prevWsScrollTop;
      }
      revealNode(ws, viewKey);
      const nextInsp = ws.querySelector(".bottom-inspector-body");
      if (nextInsp && prevInspKey !== null && nextInsp.dataset.scrollKey === prevInspKey) {
        nextInsp.scrollTop = prevInspTop;
      }
      refreshRequiredWarnings();
      if (ws.children.length === 0) {
        ws.innerHTML = `<div class="empty-state">표시할 항목이 없어요. (탭: ${state.activeTab})</div>`;
      }
    } catch (err) {
      console.error("renderWorkspace error:", err);
      ws.innerHTML = `<div class="empty-state">화면 표시 오류: ${err && err.message ? err.message : err}</div>`;
    }
  }

  // -------------------------------------------------------------------------
  // Diff, Save, Backup, CSV
  // -------------------------------------------------------------------------
  function openModal(id) {
    $(`#${id}`).classList.remove("hidden");
  }
  function closeModal(id) {
    $(`#${id}`).classList.add("hidden");
  }

  function renderDiffHtml(diffText) {
    return diffText
      .split("\n")
      .map((line) => {
        const esc = line.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
        if (line.startsWith("+") && !line.startsWith("+++")) return `<span class="diff-add">${esc}</span>`;
        if (line.startsWith("-") && !line.startsWith("---")) return `<span class="diff-del">${esc}</span>`;
        if (line.startsWith("@@")) return `<span class="diff-hunk">${esc}</span>`;
        return esc;
      })
      .join("\n");
  }

  async function openDiffModal() {
    if (!state.backend) return;
    const body = $("#diff-body");
    body.innerHTML = '<div class="loading-state">변경사항을 계산하는 중...</div>';
    const commitInput = $("#gh-commit-msg");
    if (commitInput) {
      commitInput.classList.toggle("hidden", state.backend.mode !== "github");
      commitInput.value = "";
    }
    openModal("modal-diff");
    try {
      const diffs = await state.backend.previewDiff(buildSavePayload());
      body.innerHTML = "";
      if (!diffs || diffs.length === 0) {
        body.appendChild(el("div", { class: "empty-state", text: "실제 변경된 내용이 없어요." }));
        return;
      }
      for (const d of diffs) {
        body.appendChild(
          el("div", { class: "diff-file" }, [
            el("div", { class: "diff-file-title", text: d.file }),
            el("pre", { class: "diff-pre", html: renderDiffHtml(d.diff) }),
          ])
        );
      }
    } catch (err) {
      body.innerHTML = `<div class="empty-state">${err.message}</div>`;
    }
  }

  // -------------------------------------------------------------------------
  // 비어 있으면 저장할 수 없는 글 칸 (Story 240)
  // 비워도 게임이 정상인 칸(코드에 대신할 말이 있거나 안 쓰는 칸)만 여기에서 빠짐.
  // 칸을 찾는 열쇠: "파일|항목|속성" (여러 줄은 뒤에 "|줄번호"), 화면의 data-fkey와 같음.
  // -------------------------------------------------------------------------

  // 이름 끝 글자의 받침에 맞춰 '이/가'를 고름
  function subjectParticle(name) {
    const s = String(name).replace(/\([^)]*\)/g, "").replace(/[^가-힣0-9A-Za-z]+$/g, "");
    const last = s.slice(-1);
    if (/[가-힣]/.test(last)) return (last.charCodeAt(0) - 0xac00) % 28 ? "이" : "가";
    return /[2459]/.test(last) ? "가" : "이";
  }

  function requiredMessage(name) {
    return `${name}${subjectParticle(name)} 비어있어 저장할 수 없어요`;
  }

  // '기타 문구' 화면의 칸 이름. 선택 칸은 EXTRA_OPTIONAL_PROPS
  const EXTRA_FIELD_NAMES = {
    judge_name: "재판장 이름",
    prosecutor_name: "검사 이름",
    defense_name: "변호인 이름",
    intro_line: "개정 선언",
    defense_rebuttal_line: "변호인의 반박",
    empty_refill_notice_format: "필름 재지급 알림",
    chars_root: "인물 그림 폴더",
    success_line: "맞혔을 때 기자의 말",
    empty_refill_line: "필름이 떨어졌다고 하면 하는 말",
    level_name: "태도 이름",
    wrong_line: "틀린 증거를 냈을 때",
    repeat_line: "같은 증거를 또 냈을 때",
    floor_label: "층 이름",
    wrong_point_line: "대목이 틀렸을 때 되묻는 말",
    blocked_line: "선행 조건 전 반응",
    button_text: "설정 버튼 문구",
    panel_title: "설정 창 제목",
    master_label: "전체음량 이름",
    music_label: "배경음량 이름",
    sfx_label: "효과음량 이름",
    quit_text: "종료 버튼 문구",
    close_text: "닫기 버튼 문구",
    confirm_text: "타이틀 복귀 확인 문구",
    confirm_yes_text: "돌아가기 버튼 문구",
    confirm_cancel_text: "취소 버튼 문구",
    percent_format: "음량 표시 모양",
  };
  const extraFieldName = (prop) => EXTRA_FIELD_NAMES[prop] || `${prop} 칸`;
  const EXTRA_FILE_NAMES = {
    "court/eunha_trial": "법정",
    "field/eunha_floor1": "현장 1층",
    "field/eunha_floor2": "현장 2층",
    "field/eunha_floor3": "현장 3층",
    "interviews/attitude_tuning": "형사의 태도 이름",
    "interviews/detective_eunha_first": "형사 면담",
    "settings/settings_tuning": "설정 창",
  };
  const extraFileName = (file) => {
    const key = file.replace(/^assets\/data\//, "").replace(/\.tres$/, "");
    return EXTRA_FILE_NAMES[key] || key;
  };
  // 파일 경로는 글이 아니라서 보여 주지 않는다 (바꾸면 그림이 깨짐)
  // 면담 화면(공통 대사 · 보기)에서 고치는 글도 여기서는 뺀다
  const INTERVIEW_SCREEN_PROPS = new Set(["wrong_line", "repeat_line", "wrong_point_line", "success_line"]);
  const isHiddenExtra = (f, file = "") =>
    (typeof f.value === "string" && f.value.startsWith("res://")) || (file.startsWith("assets/data/interviews/") && INTERVIEW_SCREEN_PROPS.has(f.prop));
  const EXTRA_OPTIONAL_PROPS = new Set([
    "success_line", "empty_refill_line", "level_name", "wrong_line", "repeat_line", "floor_label",
  ]);
  // 게임 코드가 읽지 않거나 대신할 말이 있는 '획득 · 촬영 문구'
  const ACQUIRE_OPTIONAL_PROPS = new Set(["shutter_text", "retry_text", "continue_text"]);
  const PHOTO_TUNING_REQUIRED = [
    ["reask_line", "핵심 부분을 안 짚었을 때 되묻는 말"],
    ["original_photo_hint_line", "원본 사진을 냈을 때 힌트"],
    ["exit_confirm_line", "안 짚은 사진이 있을 때 하는 말"],
    ["exit_evidence_line", "면담을 끝낼지 묻는 말"],
  ];

  // saved: CSV처럼 화면의 수정과 따로 저장할 때 쓰는 값 (Map: 열쇠 → 값). 없으면 화면의 지금 값.
  function findRequiredTextProblems(saved = null, visit = null) {
    const problems = [];
    const d = state.data;
    if (!d) return problems;
    const get = (file, section, prop, orig) => {
      if (!saved) return getFieldValue(file, section, prop, orig);
      const key = editKey(file, section, prop);
      return saved.has(key) ? saved.get(key) : orig;
    };
    const blank = (v) => !String(v ?? "").trim();
    const add = (key, name, where, nav, fallback = "") => problems.push({ key, name, where, nav, fallback });
    const text = (file, section, prop, orig, name, where, nav, fallback) => {
      const value = get(file, section, prop, orig);
      if (visit) visit(editKey(file, section, prop), name, where, nav, value);
      if (blank(value)) add(editKey(file, section, prop), name, where, nav, fallback);
    };
    // 여러 줄 칸: 빈 줄은 빈 대사창이 되므로 선택 칸이어도 막음. optional이면 줄이 하나도 없는 것은 괜찮음
    const lines = (file, section, prop, orig, name, where, nav, optional = false) => {
      const arr = get(file, section, prop, orig || []) || [];
      const key = editKey(file, section, prop);
      if (!arr.length && !optional) add(key, name, where, nav);
      arr.forEach((line, i) => {
        if (visit) visit(`${key}|${i}`, name, where, nav, line);
        if (blank(line)) add(`${key}|${i}`, `${name} ${i + 1}번째 줄`, where, nav);
      });
    };
    const at = (tab, extra = {}) => ({ tab, ...extra });

    // 증거 · 인물
    for (const c of d.clues) {
      const kind = Number(get(c.file, "__resource__", "kind", c.kind));
      const where = `증거·인물 · ${c.id}`;
      const nav = at("clues", { clueFilter: clueCategoryOf(c) });
      text(c.file, "__resource__", "display_name", c.display_name, "게임에 보이는 이름", where, nav);
      text(c.file, "__resource__", "description", c.description, "증거 설명", where, nav);
      if (kind === 4) text(c.file, "__resource__", "transcript_line", c.transcript_line, "녹음에 담긴 말", where, nav);
      if (kind === 5) text(c.file, "__resource__", "memo_text", c.memo_text, "목격 메모 본문", where, nav);
    }

    // 오프닝 (제목 카드는 말하는 사람이 없음)
    for (const s of d.opening.steps) {
      const where = `오프닝 · #${s.index}`;
      const nav = at("opening", { selectedOpeningSubId: s.sub_id, dialogueViewMode: "node" });
      if (s.kind === 1) text(d.opening.file, s.sub_id, "speaker", s.speaker, "말하는 사람", where, nav);
      text(d.opening.file, s.sub_id, "text", s.text, s.kind === 0 ? "제목 카드 문구" : "대사", where, nav);
    }

    // 현장 취재
    for (const fl of d.field.floors) {
      const nav = at("field", { fieldSubTab: fl.floor_id, fieldKindFilter: "all" });
      const f = fl.file;
      for (const p of fl.people) {
        const where = `${fl.floor_label} · ${p.display_name || p.id}`;
        lines(f, p.sub_id, "greeting_lines", p.greeting_lines, "첫인사 대사", where, nav);
        // 질문이 없는 인물은 첫인사로 대화가 끝나고 다음부터 반복 대사만 하므로, 나머지 세 칸은 비워도 됨
        const talksOnce = !p.questions.length;
        if (!talksOnce) text(f, p.sub_id, "resume_line", p.resume_line, "다시 말 걸었을 때 대사", where, nav);
        else if (!(get(f, p.sub_id, "farewell_lines", p.farewell_lines) || []).length) text(f, p.sub_id, "repeat_line", p.repeat_line, "대화 완료 후 반복 대사", where, nav);
        lines(f, p.sub_id, "leave_lines", p.leave_lines, "자리 비울 때 대사", where, nav, talksOnce);
        lines(f, p.sub_id, "farewell_lines", p.farewell_lines, "작별 대사", where, nav, talksOnce);
        for (const q of p.questions) {
          const qw = `${where} · 질문 ${q.id}`;
          text(f, q.sub_id, "label", q.label, "질문 버튼 문구", qw, nav);
          lines(f, q.sub_id, "lines", q.lines, "답변 대사", qw, nav);
          if (q.has_variant) lines(f, q.sub_id, "variant_lines", q.variant_lines, "다른 시간대의 답변", qw, nav, true);
          if (q.has_post_clue) lines(f, q.sub_id, "post_clue_lines", q.post_clue_lines, "증거를 얻은 뒤의 답변", qw, nav, true);
        }
      }
      for (const o of fl.objects) {
        const nav = objectNav(o);
        const where = `${fl.floor_label} · ${o.display_name || o.id}`;
        text(f, o.sub_id, "display_name", o.display_name, "사물 이름", where, nav);
        // 모든 때가 한마디 상황이면 "조사했을 때" 대사는 나오지 않으니 비어 있어도 돼요 (2층 비상계단 문)
        const scenes = saved ? o.phase_states : effectiveStates(fl, o);
        const investigates = scenes.some((s) => s.gives_evidence) || phaseNumbers().some((p) => !scenes.some((s) => !s.required_clue && coversPhase(s, p)));
        lines(f, o.sub_id, "lines", o.lines, "조사 대사", where, nav, !investigates);
        if (o.has_empty_refill_line && visit) {
          const value = get(f, o.sub_id, "empty_refill_line", o.empty_refill_line);
          visit(editKey(f, o.sub_id, "empty_refill_line"), "필름이 떨어졌다고 하면 하는 말", where, nav, value);
        }
        // Story 258: 얻는 때를 바꿔 생긴 빈칸도 채워야 해요 (CSV 검사는 불러온 값 기준)
        const op = saved ? null : timingOp(fl, o);
        for (const [i, st] of (op ? op.states : o.phase_states).entries()) {
          const sw = `${where} · 상황 ${i + 1}`;
          if (op && !st.gives_evidence && !String(get(f, st.sub_id, "line", st.line) || "").trim()) {
            text(f, st.sub_id, "line", st.line, NO_EVIDENCE_LINE, op.manual ? sw : where, op.manual ? nav : at("clues", { clueFilter: op.navCat }));
          } else if (st.line && !st.gives_evidence) text(f, st.sub_id, "line", st.line, "이때 나오는 대사", sw, nav);
          if (st.has_result_lines) lines(f, st.sub_id, "result_lines", st.result_lines, "조사 뒤 이어지는 대사", sw, nav, true);
        }
        for (const sh of shotsForObject(o)) {
          const file = d.photo_shots.file;
          sh.stages.forEach((st, i) => {
            if (i < sh.stages.length - 1) text(file, st.sub_id, "pass_line", st.pass_line, `${i + 1}단계를 넘겼을 때 문구`, where, nav);
          });
          lines(file, sh.sub_id, "monologue_lines", sh.monologue_lines, "찍고 난 뒤 혼잣말", where, nav, true);
        }
      }
    }
    const tl = d.field.timeline;
    const tlNav = at("field", { fieldSubTab: "timeline" });
    for (const ph of tl.phases) {
      const where = `시간대 · ${ph.time_label || ph.sub_id}`;
      text(tl.file, ph.sub_id, "time_label", ph.time_label, "시간대 이름", where, tlNav);
      lines(tl.file, ph.sub_id, "transition_lines", ph.transition_lines, "시간대 전환 전 독백", where, tlNav, true);
    }
    lines(tl.file, "__resource__", "final_lines", tl.final_lines, "마지막 원고지 뒤 독백", "시간대 · 비명 직전", tlNav, true);
    for (const cs of tl.cutscenes) {
      const where = `장면 · ${cs.sub_id}`;
      text(tl.file, cs.sub_id, "speaker", cs.speaker, "말하는 사람", where, tlNav);
      lines(tl.file, cs.sub_id, "lines", cs.lines, "장면 대사", where, tlNav);
      for (const sh of shotsForScene(cs)) lines(d.photo_shots.file, sh.sub_id, "monologue_lines", sh.monologue_lines, "찍고 난 뒤 혼잣말", where, tlNav, true);
    }
    for (const t of d.acquire_texts || []) {
      if (ACQUIRE_OPTIONAL_PROPS.has(t.prop)) continue;
      let name = splitDevLabel(t.label).text.replace(/\s*\([^)]*\)/g, "");
      if (t.group === "사진 찍기 버튼") name = `${name} 버튼 문구`;
      else if (name.endsWith("때")) name = `${name} 문구`;
      text(t.file, t.section, t.prop, t.value, name, `획득 · 촬영 문구 · ${t.group}`, at("field", { fieldSubTab: "acquire" }));
    }

    // 면담
    d.interviews.sessions.forEach((sess, idx) => {
      const file = sess.file;
      const nodeNav = (type, subId) =>
        at("interviews", {
          interviewSubTab: idx,
          dialogueViewMode: "node",
          selectedInterviewNode: { sessionIdx: idx, type, subId },
          flashNodeSub: type === "statement" ? subId : null,
        });
      const common = nodeNav("common", "__resource__");
      text(file, "__resource__", "wrong_reaction_line", sess.wrong_reaction_line, "틀린 증거 반응", sess.title, common);
      text(file, "__resource__", "already_resolved_line", sess.already_resolved_line, "이미 반박한 진술 반응", sess.title, common);
      text(file, "__resource__", "closing_line", sess.closing_line, "면담 마무리 대사", sess.title, common);
      text(file, "__resource__", "wrong_point_line", sess.wrong_point_line, "대목이 틀렸을 때 되묻는 말", sess.title, common);
      const stmtIds = new Set(sess.statements.map((s) => s.id));
      for (const st of sess.statements) {
        const where = `${sess.title} · 진술 ${st.id}`;
        const nav = nodeNav("statement", st.sub_id);
        text(file, st.sub_id, "line", st.line, "형사가 하는 말", where, nav);
        if (get(file, st.sub_id, "blocks_advance_until_resolved", Boolean(st.blocks_advance_until_resolved))) {
          text(file, st.sub_id, "blocks_advance_line", st.blocks_advance_line, "넘어가려 할 때 막는 말", where, nav);
        }
        // 화면은 진술의 첫 번째 반박만 보여 줌
        for (const ch of (st.challenges || []).slice(0, 1)) {
          const isQuiz = Boolean(ch.is_quiz || (ch.quiz_options && ch.quiz_options.length > 0));
          text(file, ch.sub_id, "reaction_line", ch.reaction_line, "형사 반응", where, nav);
          if (!isQuiz) {
            // 메모 증거는 정답 문구가 하나는 있어야 함
            const memo = memoClueOf(sess, ch);
            if (memo) {
              const chosen = get(file, ch.sub_id, "correct_phrases", ch.correct_phrases || []);
              const { pieces } = memoAnswerModel(sess, ch, memo, chosen).rows[0];
              if (pieces.length && !pieces.some((pc) => pc.on)) add(editKey(file, ch.sub_id, "correct_phrases"), "정답 메모 문구", where, nav);
            }
          }
          for (const q of ch.quiz_options || []) {
            text(file, q.sub_id, "text", q.text, "보기 버튼 문구", where, nav);
            lines(file, q.sub_id, "reporter_lines", q.reporter_lines, "기자가 덧붙이는 대사", where, nav, true);
          }
          const fu = ch.follow_up;
          if (!fu) continue;
          const fold = `iv:${file}:${st.sub_id}:followup`;
          const witnesses = fu.witnesses || [];
          const hasPresent = !blank(get(file, fu.sub_id, "present_option_text", fu.present_option_text));
          const hasWitnessButton = !blank(get(file, fu.sub_id, "witness_option_text", fu.witness_option_text));
          text(file, fu.sub_id, "prompt_line", fu.prompt_line, "형사가 캐묻는 말", where, nav, fold);
          if (!hasPresent && !witnesses.length) {
            add(editKey(file, fu.sub_id, "present_option_text"), "증거를 낼 때 기자의 첫마디", where, nav, fold);
          }
          if (hasPresent) {
            lines(file, fu.sub_id, "present_reporter_lines", fu.present_reporter_lines, "증거를 더 낸 뒤 기자 대사", where, nav, true);
            text(file, fu.sub_id, "same_clue_line", fu.same_clue_line, "같은 증거를 또 냈을 때 반응", where, nav, fold);
          }
          // 보기가 게임에 나오는 방식일 때만 (증거만 더 내는 방식이면 안 나옴)
          if (!hasPresent || (witnesses.length && hasWitnessButton)) {
            for (const w of witnesses) {
              text(file, w.sub_id, "text", w.text, "꼬리 질문 보기 문구", where, nav, fold);
              lines(file, w.sub_id, "reporter_lines", w.reporter_lines, "기자가 덧붙이는 대사", where, nav, true);
              if (!get(file, w.sub_id, "is_correct", w.is_correct)) {
                text(file, w.sub_id, "detective_line", w.detective_line, "오답을 고르면 형사가 받아치는 대사", where, nav, fold);
              }
            }
          }
        }
      }
      for (const c of sess.choices) {
        const after = get(file, c.sub_id, "available_after_statement_id", c.available_after_statement_id || "");
        const owner = stmtIds.has(after) ? sess.statements.find((s) => s.id === after) : null;
        const where = `${sess.title} · 기자 질문 ${c.id}`;
        const nav = owner ? nodeNav("statement", owner.sub_id) : nodeNav("choice", c.sub_id);
        text(file, c.sub_id, "question", c.question, "기자 질문", where, nav);
        text(file, c.sub_id, "answer_line", c.answer_line, "형사 답변", where, nav);
      }
    });
    const att = d.interviews.attitude_tuning;
    if (d.interviews.sessions.length) {
      text(att.file, "__resource__", "accusation_line", att.accusation_line, "추궁하는 말", "강한 경계 추궁", at("interviews", { interviewSubTab: "attitude" }));
    }

    // 법정 · 엔딩 · 수사 발표
    const transcriptNav = at("court", { courtSubTab: "stages" });
    text(d.court.file, "__resource__", "transcript_title", d.court.transcript_title, "속기록 제목", "법정 · 속기록 종이", transcriptNav);
    text(d.court.file, "__resource__", "transcript_round_format", d.court.transcript_round_format, "속기록 회차 줄", "법정 · 속기록 종이", transcriptNav);
    const court = d.court;
    for (const st of court.stages) {
      const round = Number(get(court.file, st.sub_id, "round_number", st.round_number)) || 1;
      const where = `법정 ${round}회차 · ${st.witness_name || st.sub_id}`;
      const nav = at("court", { courtSubTab: "stages", courtRound: round, selectedCourtStageSubId: st.sub_id, dialogueViewMode: "node" });
      for (const [prop, name] of [
        ["witness_name", "증인 이름"],
        ["testimony_text", "증인 증언"],
        ["prosecutor_line_standing", "증거가 부족할 때 검사의 말"],
        ["correct_line", "증인이 무너질 때 하는 말"],
        ["wrong_line", "증인이 버틸 때 하는 말"],
      ]) {
        text(court.file, st.sub_id, prop, st[prop], name, where, nav);
      }
      for (const [list, prop] of [["correct_clue_ids", "evidence_lines"], ["optional_clue_ids", "optional_evidence_lines"]]) {
        const said = get(court.file, st.sub_id, prop, st[prop] || []) || [];
        (get(court.file, st.sub_id, list, st[list] || []) || []).forEach((id, i) => {
          const key = `${editKey(court.file, st.sub_id, prop)}|${i}`;
          const name = `“${evidenceNames([id])}” 증거를 꺼낼 때 검사의 말`;
          if (visit) visit(key, name, where, nav, said[i]);
          if (blank(said[i])) add(key, name, where, nav);
        });
      }
      for (const ev of st.evolutions || []) {
        for (const [prop, name] of [
          ["display_name", "감정서 이름"],
          ["content_line", "감정서 내용"],
          ["prosecutor_line", "감정서 뒤 검사의 말"],
        ]) {
          text(court.file, ev.sub_id, prop, ev[prop], name, where, nav);
        }
      }
    }
    for (const ed of court.endings) {
      const where = `엔딩 · ${ed.id}`;
      const nav = at("court", { courtSubTab: "endings" });
      text(court.file, ed.sub_id, "title", ed.title, "엔딩 제목", where, nav);
      text(court.file, ed.sub_id, "text", ed.text, "엔딩 본문", where, nav);
    }
    const inv = court.investigation;
    if (inv) {
      const nav = at("court", { courtSubTab: "investigation" });
      text(court.file, inv.sub_id, "announce_line_culprit", inv.announce_line_culprit, "진범 발표", "수사 발표", nav);
      text(court.file, inv.sub_id, "announce_line_wrong", inv.announce_line_wrong, "잘못 지목 발표", "수사 발표", nav);
      text(court.file, inv.sub_id, "wrong_game_over_message", inv.wrong_game_over_message, "게임 오버 문구", "수사 발표", nav);
    }

    // 다시 볼 기록
    const rd = d.rediscovery;
    if (rd && rd.exists) {
      const nav = at("rediscovery");
      text(rd.file, "__resource__", "title_recording", rd.title_recording, "녹음 밑줄 화면 제목", "다시 볼 기록", nav);
      text(rd.file, "__resource__", "title_memo", rd.title_memo, "메모 밑줄 화면 제목", "다시 볼 기록", nav);
      for (const p of rd.points) {
        const where = `다시 볼 기록 · 대목 ${p.point_id || p.sub_id}`;
        text(rd.file, p.sub_id, "point_id", p.point_id, "대목 id", where, nav);
        text(rd.file, p.sub_id, "text", p.text, "밑줄 칠 문구", where, nav);
      }
      for (const it of rd.items) {
        const where = `다시 볼 기록 · ${it.evidence_id || it.sub_id}`;
        if (!(get(rd.file, it.sub_id, "triggers", it.triggers) || []).length) {
          add(editKey(rd.file, it.sub_id, "triggers"), "언제 뜨는지", where, nav);
        }
        text(rd.file, it.sub_id, "memo_text", it.memo_text, "다시 봤을 때의 메모", where, nav);
      }
      for (const kw of rd.keywords) {
        const where = `다시 볼 기록 · 낱말 ${kw.id || kw.sub_id}`;
        text(rd.file, kw.sub_id, "id", kw.id, "낱말 id", where, nav);
        text(rd.file, kw.sub_id, "text", kw.text, "보이는 낱말", where, nav);
      }
    }

    // 원고지
    const ms = d.manuscript;
    if (ms && ms.exists) {
      const nav = at("manuscript");
      text(ms.file, "__resource__", "look_around_text", ms.look_around_text, "현장으로 돌아가는 버튼", "원고지", nav);
      text(ms.file, "__resource__", "next_text", ms.next_text, "다음 시간대 버튼", "원고지", nav);
      for (const para of ms.paragraphs) {
        const where = `원고지 · ${para.id}`;
        text(ms.file, para.sub_id, "template", para.template, "원고 문장", where, nav);
        for (const chip of para.chips) {
          text(ms.file, chip.sub_id, "text", chip.text, "고를 수 있는 낱말", where, nav);
          if (Number(get(ms.file, chip.sub_id, "unlock", chip.unlock))) {
            text(ms.file, chip.sub_id, "unlock_target", chip.unlock_target, "낱말이 생기는 조건", where, nav);
          }
        }
      }
    }

    // 신문 1면
    const fp = d.front_page;
    if (fp && fp.exists) {
      const nav = at("front_page");
      text(fp.file, "__resource__", "no_draft_text", fp.no_draft_text, "초고가 없을 때 문구", "신문 1면", nav);
      text(fp.file, "__resource__", "blank_text", fp.blank_text, "빈칸 표기", "신문 1면", nav);
      for (const w of fp.words) text(fp.file, w.sub_id, "text", w.text, "헤드라인 낱말", `신문 1면 · ${w.id}`, nav);
      for (const pa of fp.paragraphs) text(fp.file, pa.sub_id, "paragraph_id", pa.paragraph_id, "문단 ID", "신문 1면 · 문단의 관점", nav);
      for (const af of [...fp.aftermaths, ...fp.default_aftermaths]) {
        text(fp.file, af.sub_id, "text", af.text, "파장 문구", `신문 1면 · ${axisLabel(af.axis)}`, nav);
      }
    }

    // 사진 핵심 부분 (영역은 저장할 때 화면의 초안을 통째로 씀. CSV는 초안이 아니라 불러온 값 기준)
    const pr = d.photo_regions;
    for (const [prop, name] of PHOTO_TUNING_REQUIRED) {
      text(pr.file, "__resource__", prop, pr.tuning[prop], name, "사진 핵심 부분 · 안내 문구", at("photo_regions"));
    }
    const photoIds = new Set(d.clues.filter((c) => c.kind === 2).map((c) => c.id));
    for (const ph of (saved ? pr.photos : state.photoRegionsDraft) || []) {
      if (!photoIds.has(ph.clue_id)) continue;
      ph.regions.forEach((reg, i) => {
        const where = `사진 핵심 부분 · ${ph.clue_id} · 영역 #${i + 1}`;
        const nav = at("photo_regions", { selectedPhotoClueId: ph.clue_id, selectedRegionIdx: i });
        for (const [prop, name] of [["region_id", "부분 id"], ["crop_name", "확대 사진 이름"], ["memo_text", "짚으면 남는 메모"]]) {
          const value = saved ? get(pr.file, reg.sub_id, prop, reg[prop]) : reg[prop];
          if (blank(value)) add(`region|${ph.clue_id}|${i}|${prop}`, name, where, nav);
        }
      });
    }

    // 기타 문구
    for (const entry of d.extra_texts || []) {
      for (const sec of entry.sections || []) {
        for (const f of sec.fields || []) {
          if (EXTRA_OPTIONAL_PROPS.has(f.prop) || isHiddenExtra(f, entry.file)) continue;
          const name = extraFieldName(f.prop);
          const where = `기타 문구 · ${extraFileName(entry.file)}`;
          const nav = at("extra_texts");
          if (f.kind === "string_array") lines(entry.file, sec.section, f.prop, f.value, name, where, nav);
          else text(entry.file, sec.section, f.prop, f.value, name, where, nav);
        }
      }
    }
    return problems;
  }

  // 칸 옆 경고: 저장 막기 목록과 같은 칸에 같은 문구를 붙임
  let warningFrame = 0;
  function scheduleRequiredWarnings() {
    if (warningFrame) return;
    warningFrame = requestAnimationFrame(() => {
      warningFrame = 0;
      refreshRequiredWarnings();
    });
  }

  function refreshRequiredWarnings() {
    const ws = $("#workspace");
    if (!ws || !state.data) return;
    const names = new Map(findRequiredTextProblems().map((p) => [p.key, p.name]));
    const kept = new Set();
    $$("[data-fkey]", ws).forEach((node) => {
      const name = names.get(node.dataset.fkey);
      if (name === undefined) return;
      // 여러 줄 묶음과 선택 목록은 안쪽 끝에, 글 칸은 바로 뒤에
      const inside = node.classList.contains("field-row");
      let warn = inside ? node.querySelector(":scope > .required-warning") : node.nextElementSibling;
      if (!warn || !warn.classList.contains("required-warning")) {
        warn = el("div", { class: "required-warning", role: "alert" });
        if (inside) node.appendChild(warn);
        else node.after(warn);
      }
      const msg = `⚠ ${requiredMessage(name)}`;
      if (warn.textContent !== msg) warn.textContent = msg;
      kept.add(warn);
    });
    $$(".required-warning", ws).forEach((warn) => {
      if (!kept.has(warn)) warn.remove();
    });
  }

  // 그 칸이 있는 화면·노드·접힌 칸을 열고 칸을 보여 줌
  function goToRequiredField(problem) {
    closeModal("modal-diff");
    closeModal("modal-csv");
    clearSearch();
    const { tab, ...nav } = problem.nav;
    Object.assign(state, nav);
    state.activeTab = tab;
    renderWorkspace();
    // 흐름 화면의 스크롤 복원이 끝난 뒤에 옮김
    requestAnimationFrame(() =>
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          const ws = $("#workspace");
          refreshRequiredWarnings();
          let target = ws.querySelector(`[data-fkey="${CSS.escape(problem.key)}"]`);
          if (!target && problem.fallback) target = ws.querySelector(`[data-fold-key="${CSS.escape(problem.fallback)}"]`);
          if (!target && problem.query) {
            target = $$("textarea, input", ws).find((n) => n.value === problem.query) || null;
          }
          if (!target) {
            showToast("그 칸을 화면에서 찾지 못했어요.", "err");
            return;
          }
          let fold = target.closest(".fold-section");
          while (fold) {
            fold.classList.add("is-open");
            fold.querySelector(".fold-head").setAttribute("aria-expanded", "true");
            state.uiOpen.set(fold.dataset.foldKey, true);
            fold = fold.parentElement.closest(".fold-section");
          }
          const card = target.closest(".card.is-collapsed");
          if (card) setCardOpen(card, true);
          fitTextareas(ws);
          target.scrollIntoView({ block: "center", inline: "nearest" });
          const input = target.matches("input, textarea, select") ? target : target.querySelector("textarea, input, button:not(.fold-head)");
          if (input) input.focus({ preventScroll: true });
          target.classList.add("field-flash");
          setTimeout(() => target.classList.remove("field-flash"), 1800);
        })
      )
    );
  }

  // 저장 전 검사: 해금 연결이 없는 숨김 진술, 없는 진술을 해금하는 연결
  function findInterviewLinkProblems() {
    const problems = [];
    const sessions = (state.data && state.data.interviews && state.data.interviews.sessions) || [];
    const validPoints = new Set();
    const rd = state.data && state.data.rediscovery;
    if (rd && rd.exists) {
      for (const pt of rd.points || []) {
        const pid = getFieldValue(rd.file, pt.sub_id, "point_id", pt.point_id || "");
        if (pid) validPoints.add(pid);
      }
    }
    for (const ph of state.photoRegionsDraft || []) {
      for (const reg of ph.regions || []) {
        const fullId = reg.region_id && reg.region_id.includes("__") ? reg.region_id : `${ph.clue_id}__${reg.region_id}`;
        if (fullId) validPoints.add(fullId);
      }
    }

    sessions.forEach((sess, sessionIdx) => {
      const ids = new Set(sess.statements.map((st) => st.id));
      const revealed = new Set();
      const checkReveal = (srcLabel, srcStmt, file, subId, orig, prop = "reveal_statement_id") => {
        const target = getFieldValue(file, subId, prop, orig || "");
        if (!target) return;
        if (ids.has(target)) revealed.add(target);
        else
          problems.push({
            sessionIdx,
            session: sess.title,
            stmt: srcStmt,
            text: `${srcLabel}이(가) 없는 진술 ${target}을(를) 열도록 되어 있어요. 열 진술을 고르거나 비워 주세요.`,
          });
      };
      for (const st of sess.statements) {
        for (const ch of st.challenges || []) {
          checkReveal(`진술 ${st.id}의 반박`, st, sess.file, ch.sub_id, ch.reveal_statement_id);
          checkReveal(`진술 ${st.id}의 반박`, st, sess.file, ch.sub_id, ch.also_reveal_statement_id, "also_reveal_statement_id");
          // Story 126: quiz must have exactly 1 correct answer
          if (ch.is_quiz || (ch.quiz_options && ch.quiz_options.length > 0)) {
            const correctCount = (ch.quiz_options || []).filter((o) =>
              Boolean(getFieldValue(sess.file, o.sub_id, "is_correct", o.is_correct))
            ).length;
            if (correctCount === 0) {
              problems.push({
                sessionIdx,
                session: sess.title,
                stmt: st,
                text: `진술 ${st.id}의 객관식 퀴즈에 정답 보기가 없어요. 정답을 하나 골라 주세요.`,
              });
            } else if (correctCount > 1) {
              problems.push({
                sessionIdx,
                session: sess.title,
                stmt: st,
                text: `진술 ${st.id}의 객관식 퀴즈에 정답 보기가 ${correctCount}개이에요. 정답은 하나여야 해요.`,
              });
            }
          }
          const quizLike = ch.is_quiz || (ch.quiz_options && ch.quiz_options.length > 0);
          if (!quizLike) {
            const clue = getFieldValue(sess.file, ch.sub_id, "clue_id", ch.clue_id || "");
            const report = (text) => problems.push({ sessionIdx, session: sess.title, stmt: st, text, fold: "resolve" });
            const picked = getFieldValue(sess.file, ch.sub_id, "correct_lines", ch.correct_lines || []);
            if (picked.length) {
              const known = new Set(recordingLineGroups(clue).flatMap((g) => g.lines.map((l) => l.id)));
              if (!picked.some((id) => known.has(id))) report(`진술 ${st.id}의 정답으로 골라 둔 녹음 대사가 지워졌어요. 정답 대사를 다시 골라 주세요.`);
            }
            if (!clue) report(`진술 ${st.id}의 정답 증거를 아직 고르지 않았어요.`);
            const point = getFieldValue(sess.file, ch.sub_id, "point_id", ch.point_id || "");
            const owner = point && clue ? evidencePoints().find((x) => x.id === point) : null;
            if (owner && owner.evidence !== basePhotoOf(clue)) report(`진술 ${st.id}의 정답 대목이 정답 증거에 없는 대목이에요. 대목을 다시 골라 주세요.`);
          }
          // Story 233: point_id integrity
          const pid = getFieldValue(sess.file, ch.sub_id, "point_id", ch.point_id || "");
          if (pid && !validPoints.has(pid)) {
            problems.push({
              sessionIdx,
              session: sess.title,
              stmt: st,
              text: `진술 ${st.id} 반박의 대목 id(${pid})가 다시 볼 기록의 대목이나 사진 핵심 부분에 없어요.`,
            });
          }
        }
      }
      for (const c of sess.choices || []) {
        const after = getFieldValue(sess.file, c.sub_id, "available_after_statement_id", c.available_after_statement_id || "");
        const owner = sess.statements.find((st) => st.id === after) || null;
        checkReveal(`기자 질문 ${c.id}`, owner, sess.file, c.sub_id, c.reveal_statement_id);
      }
      for (const st of sess.statements) {
        const hidden = Boolean(getFieldValue(sess.file, st.sub_id, "is_hidden", st.is_hidden));
        if (hidden && !revealed.has(st.id)) {
          problems.push({
            sessionIdx,
            session: sess.title,
            stmt: st,
            text: `숨김 진술 ${st.id}을(를) 여는 반박·기자 질문이 없어요. 게임에서 절대 나오지 않으니 여는 조건을 만들거나, 숨김을 끄거나, 진술을 지워 주세요.`,
          });
        }
      }
    });
    return problems;
  }

  function showSaveBlockedModal(problems, emptyFields = [], { fromCsv = false } = {}) {
    const backdrop = el("div", { class: "modal-backdrop ev-picker-backdrop" });
    const close = () => backdrop.remove();
    backdrop.addEventListener("mousedown", (e) => {
      if (e.target === backdrop) close();
    });
    const goTo = (pr) => {
      close();
      closeModal("modal-diff");
      state.activeTab = "interviews";
      state.interviewSubTab = pr.sessionIdx;
      state.dialogueViewMode = "node";
      if (pr.stmt) {
        state.selectedInterviewNode = { sessionIdx: pr.sessionIdx, type: "statement", subId: pr.stmt.sub_id };
        state.flashNodeSub = pr.stmt.sub_id;
        if (pr.fold) state.uiOpen.set(`iv:${state.data.interviews.sessions[pr.sessionIdx].file}:${pr.stmt.sub_id}:${pr.fold}`, true);
      }
      renderWorkspace();
    };
    backdrop.appendChild(
      el("div", { class: "modal save-blocked" }, [
        el("div", { class: "modal-header" }, [
          el("h2", { text: "⚠ 저장할 수 없어요" }),
          el("button", { class: "icon-btn", type: "button", text: "✕", onClick: close }),
        ]),
        el("div", { class: "modal-body" }, [
          el("p", {
            class: "save-blocked-lead",
            text: fromCsv
              ? `CSV에서 비어 있는 칸이 ${emptyFields.length}개 있어 반영하지 않았어요. CSV를 고쳐 다시 불러와 주세요.`
              : emptyFields.length
              ? `고칠 곳이 ${problems.length + emptyFields.length}개 있어요. 고친 뒤에 다시 저장해 주세요. (저장하지 않은 수정은 그대로 남아 있어요)`
              : problems.some((pr) => pr.timing)
              ? `고칠 곳이 ${problems.length}개 있어요. 고친 뒤에 다시 저장해 주세요. (저장하지 않은 수정은 그대로 남아 있어요)`
              : `면담 진술의 연결에 문제가 ${problems.length}개 있어요. 고친 뒤에 다시 저장해 주세요. (저장하지 않은 수정은 그대로 남아 있어요)`,
          }),
          ...emptyFields.map((pr) =>
            el("div", { class: "save-blocked-row is-empty-field" }, [
              el("div", { class: "save-blocked-text" }, [
                el("span", { class: "save-blocked-session", text: pr.where }),
                el("span", { text: requiredMessage(pr.name) }),
              ]),
              el("button", {
                type: "button",
                class: "btn btn-ghost btn-sm",
                text: "이 칸으로 가기",
                onClick: () => {
                  close();
                  goToRequiredField(pr);
                },
              }),
            ])
          ),
          ...problems.map((pr) =>
            el("div", { class: "save-blocked-row" }, [
              el("div", { class: "save-blocked-text" }, [
                el("span", { class: "save-blocked-session", text: pr.session }),
                el("span", { text: pr.text }),
              ]),
              pr.stmt
                ? el("button", { type: "button", class: "btn btn-ghost btn-sm", text: `진술 ${pr.stmt.id}로 가기`, onClick: () => goTo(pr) })
                : null,
            ])
          ),
        ]),
        el("div", { class: "modal-footer" }, [
          el("div", { class: "spacer" }),
          el("button", { type: "button", class: "btn btn-primary", text: "확인", onClick: close }),
        ]),
      ])
    );
    document.body.appendChild(backdrop);
  }

  async function saveChanges() {
    if (!state.backend || getDirtyCount() === 0) return;
    const linkProblems = [...findInterviewLinkProblems(), ...findTimingProblems()];
    const emptyFields = findRequiredTextProblems();
    if (linkProblems.length || emptyFields.length) {
      closeModal("modal-diff");
      showSaveBlockedModal(linkProblems, emptyFields);
      return;
    }
    const commitInput = $("#gh-commit-msg");
    const commitMsg = commitInput && !commitInput.classList.contains("hidden") ? commitInput.value.trim() : "";
    try {
      showToast(state.backend.mode === "github" ? "GitHub에 저장하는 중…" : "저장하는 중...", "ok");
      const json = await state.backend.saveEdits(buildSavePayload(), commitMsg);
      state.pendingEdits.clear();
      state.structuralOps = [];
      state.newClues = [];
      state.photoRegionsOriginalJson = JSON.stringify(state.photoRegionsDraft);
      updateDirtyUI();
      closeModal("modal-diff");
      const extra = json.backup_id ? ` (${json.backup_id})` : "";
      showToast(`저장 완료! ${json.saved_files.length}개 파일 반영${extra}`, "ok");
      await loadData();
    } catch (err) {
      showToast(err.message, "err");
    }
  }

  async function revertAll() {
    if (!confirm("저장하지 않은 모든 변경사항을 원래대로 되돌릴까요?")) return;
    const hadStructural = state.structuralOps.length > 0 || state.newClues.length > 0;
    state.pendingEdits.clear();
    state.structuralOps = [];
    state.newClues = [];
    state.photoRegionsDraft = JSON.parse(state.photoRegionsOriginalJson);
    updateDirtyUI();
    closeModal("modal-diff");
    if (hadStructural && state.backend) {
      await loadData();
    } else {
      renderWorkspace();
    }
    showToast("모든 변경사항을 되돌렸어요.", "ok");
  }

  async function openBackupsModal() {
    if (!state.backend) return;
    const body = $("#backups-body");
    const titleEl = $("#backups-modal-title");
    if (titleEl) {
      titleEl.textContent = state.backend.mode === "github" ? "GitHub 최근 저장 기록" : "자동 백업 복원";
    }
    body.innerHTML = '<div class="loading-state">목록을 불러오는 중...</div>';
    openModal("modal-backups");
    try {
      const backups = await state.backend.listBackups();
      body.innerHTML = "";
      if (!backups || backups.length === 0) {
        body.appendChild(el("div", { class: "empty-state", text: "아직 저장된 백업/기록이 없어요." }));
        return;
      }
      for (const bk of backups) {
        const actionBtn = bk.readonly
          ? el("a", {
              class: "btn btn-ghost btn-sm",
              href: bk.url,
              target: "_blank",
              rel: "noopener",
              text: "GitHub에서 보기",
            })
          : el("button", {
              class: "btn btn-ghost btn-sm",
              text: "이 시점으로 복원",
              onClick: async () => {
                if (!confirm(`${bk.id} 백업 시점으로 파일을 복원할까요?`)) return;
                try {
                  const restored = await state.backend.restoreBackup(bk.id);
                  closeModal("modal-backups");
                  showToast(`${restored.length}개 파일을 복원했어요.`, "ok");
                  await loadData();
                } catch (err) {
                  showToast(err.message, "err");
                }
              },
            });

        body.appendChild(
          el("div", { class: "backup-row" }, [
            el("div", {}, [
              el("strong", { text: bk.id }),
              el("div", {
                style: "font-size:12px; color:var(--ink-soft);",
                text: bk.readonly ? bk.files[0] : `${bk.files.length}개 파일: ${bk.files.join(", ")}`,
              }),
            ]),
            actionBtn,
          ])
        );
      }
    } catch (err) {
      body.innerHTML = `<div class="empty-state">${err.message}</div>`;
    }
  }

  async function handleCsvUpload(fileObj) {
    if (!fileObj || !state.backend || !state.data) return;
    const text = await fileObj.text();
    try {
      const json = await state.backend.parseCsvImport(state.data, text);
      state.pendingCsvImport = json;
      const body = $("#csv-body");
      body.innerHTML = "";
      if (json.changed_count === 0) {
        body.appendChild(el("div", { class: "empty-state", text: "현재 데이터와 다른 항목이 없어요." }));
        $("#btn-apply-csv").disabled = true;
      } else {
        $("#btn-apply-csv").disabled = false;
        body.appendChild(
          el("p", {
            text: `총 ${json.changed_count}개 항목이 변경돼요.${json.skipped_count ? ` (알 수 없는 키 ${json.skipped_count}건 건너뜀)` : ""}`,
          })
        );
        const table = el("table", { class: "csv-table" }, [
          el("thead", {}, [
            el("tr", {}, [
              el("th", { text: "항목" }),
              el("th", { text: "기존 내용" }),
              el("th", { text: "변경 내용" }),
            ]),
          ]),
          el(
            "tbody",
            {},
            json.changes.map((c) =>
              el("tr", {}, [
                el("td", { text: c.label }),
                el("td", { text: c.old, style: "color:var(--ink-soft);" }),
                el("td", { text: c.new, style: "font-weight:600; color:var(--accent-hover);" }),
              ])
            )
          ),
        ]);
        body.appendChild(table);
      }
      openModal("modal-csv");
    } catch (err) {
      showToast(err.message, "err");
    }
  }

  async function applyCsvImport() {
    if (!state.backend || !state.pendingCsvImport || state.pendingCsvImport.changed_count === 0) return;
    // CSV가 바꾸는 칸만 검사 (화면의 저장 전 수정은 이 저장에 들어가지 않음)
    const edits = state.pendingCsvImport.field_edits;
    const saved = new Map(edits.map((e) => [editKey(e.file, e.section, e.prop), e.value]));
    const touched = new Set(saved.keys());
    const emptyFields = findRequiredTextProblems(saved).filter((pr) => {
      const [a, b, c] = pr.key.split("|");
      if (a === "region") {
        const region = ((state.data.photo_regions.photos || []).find((p) => p.clue_id === b) || { regions: [] }).regions[Number(c)];
        return Boolean(region) && touched.has(editKey(state.data.photo_regions.file, region.sub_id, pr.key.split("|")[3]));
      }
      return touched.has(editKey(a, b, c));
    });
    if (emptyFields.length) {
      closeModal("modal-csv");
      showSaveBlockedModal([], emptyFields, { fromCsv: true });
      return;
    }
    try {
      const json = await state.backend.saveEdits(
        { field_edits: state.pendingCsvImport.field_edits },
        `content: CSV 일괄 반영 (${state.pendingCsvImport.changed_count}개 항목)`
      );
      closeModal("modal-csv");
      showToast(`CSV 반영 완료! (${json.saved_files.length}개 파일 저장)`, "ok");
      state.pendingCsvImport = null;
      await loadData();
    } catch (err) {
      showToast(err.message, "err");
    }
  }

  // -------------------------------------------------------------------------
  // Connection & Bootstrap
  // -------------------------------------------------------------------------
  const GH_STORAGE_KEY = "reporter_editor_gh_cfg_v1";

  function restoreSavedGhForm() {
    try {
      const raw = localStorage.getItem(GH_STORAGE_KEY);
      if (!raw) return;
      const cfg = JSON.parse(raw);
      if (cfg.repo) $("#gh-repo").value = cfg.repo;
      if (cfg.branch) $("#gh-branch").value = cfg.branch;
      if (cfg.token) $("#gh-token").value = cfg.token;
    } catch {
      // ignore
    }
  }

  function openConnectModal() {
    restoreSavedGhForm();
    if (!window.showDirectoryPicker) {
      $("#btn-pick-folder").disabled = true;
      $("#folder-api-note").textContent =
        "현재 브라우저는 로컬 폴더 직접 열기를 지원하지 않아요. Chrome/Edge를 사용하거나 오른쪽 GitHub 연결을 이용하세요.";
    }
    $("#btn-close-connect").style.display = state.backend ? "" : "none";
    openModal("modal-connect");
  }

  async function connectBackend(backend, opts = {}) {
    state.backend = backend;
    $("#connection-label").textContent = backend.label;
    $("#workspace").innerHTML = '<div class="loading-state">게임 데이터를 불러오는 중...</div>';
    closeModal("modal-connect");
    await loadData(opts);
  }

  // ---------------------------------------------------------------------------
  // 아이폰 등에서 앱을 전환하는 동안 브라우저가 탭을 비우고 다시 열어도 이어서 작업하도록,
  // 저장 전 수정과 화면 상태를 기기(IndexedDB)에 계속 보관했다가 다시 열 때 되살림.
  // ---------------------------------------------------------------------------
  const SNAPSHOT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
  const SNAPSHOT_VERSION = 2; // 2: 증거·면담 id 구조 변경(2026-12-16)
  let snapshotTimer = null;
  let snapshotReady = false; // 첫 로드(복구 포함)가 끝나기 전에는 보관하지 않음

  function snapshotKey() {
    return state.backend ? `snapshot:${state.backend.label}` : "";
  }

  function collectUiState() {
    const ws = $("#workspace");
    const insp = ws && ws.querySelector(".bottom-inspector-body");
    return {
      activeTab: state.activeTab,
      clueFilter: state.clueFilter,
      fieldSubTab: state.fieldSubTab,
      fieldKindFilter: state.fieldKindFilter,
      objectFilter: state.objectFilter,
      objectPlace: state.objectPlace,
      objectQuery: state.objectQuery,
      objectShowWalls: state.objectShowWalls,
      objectOpen: state.objectOpen,
      interviewSubTab: state.interviewSubTab,
      courtSubTab: state.courtSubTab,
      courtRound: state.courtRound,
      dialogueViewMode: state.dialogueViewMode,
      selectedOpeningSubId: state.selectedOpeningSubId,
      selectedInterviewNode: state.selectedInterviewNode,
      selectedCourtStageSubId: state.selectedCourtStageSubId,
      selectedPhotoClueId: state.selectedPhotoClueId,
      selectedRegionIdx: state.selectedRegionIdx,
      photoBgOpacity: state.photoBgOpacity,
      nodeCanvasScroll: Array.from(state.nodeCanvasScroll.entries()),
      uiOpen: Array.from(state.uiOpen.entries()),
      wsScroll: ws ? ws.scrollTop : 0,
      winScroll: window.scrollY || 0,
      inspKey: insp ? insp.dataset.scrollKey : null,
      inspScroll: insp ? insp.scrollTop : 0,
    };
  }

  function applyUiState(ui) {
    if (!ui) return;
    const keys = [
      "activeTab", "clueFilter", "fieldSubTab", "fieldKindFilter", "objectFilter", "objectPlace", "objectQuery", "objectShowWalls", "objectOpen", "interviewSubTab", "courtSubTab", "courtRound",
      "dialogueViewMode", "selectedOpeningSubId", "selectedInterviewNode", "selectedCourtStageSubId",
      "selectedPhotoClueId", "selectedRegionIdx", "photoBgOpacity",
    ];
    for (const k of keys) if (k in ui) state[k] = ui[k];
    if (Array.isArray(ui.nodeCanvasScroll)) state.nodeCanvasScroll = new Map(ui.nodeCanvasScroll);
    if (Array.isArray(ui.uiOpen)) state.uiOpen = new Map(ui.uiOpen);
  }

  function restoreScrollAfterRender(ui) {
    if (!ui) return;
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const ws = $("#workspace");
        if (ws) ws.scrollTop = ui.wsScroll || 0;
        if (ui.winScroll) window.scrollTo(0, ui.winScroll);
        const insp = ws && ws.querySelector(".bottom-inspector-body");
        if (insp && ui.inspKey !== null && insp.dataset.scrollKey === ui.inspKey) insp.scrollTop = ui.inspScroll || 0;
      })
    );
  }

  // 사진 미리보기 주소(blob:)는 다시 열면 바뀌므로 파일 경로 표시로 바꿔 보관
  function assetUrlEntries() {
    const m = state.backend && state.backend.assetUrls;
    return m instanceof Map ? Array.from(m.entries()).filter(([, url]) => String(url).startsWith("blob:")) : [];
  }

  async function saveSnapshotNow() {
    const kv = window.EditorStorage.kv;
    if (!snapshotReady || !state.backend || !state.data || !kv) return;
    const rec = {
      v: SNAPSHOT_VERSION,
      savedAt: Date.now(),
      base: state.backend.headCommitSha || null,
      ui: collectUiState(),
      dirty: null,
    };
    if (getDirtyCount() > 0) {
      let dataJson = JSON.stringify(state.data);
      for (const [rel, url] of assetUrlEntries()) dataJson = dataJson.split(url).join(`__RC_ASSET__${rel}__`);
      rec.dirty = {
        data: dataJson,
        pendingEdits: Array.from(state.pendingEdits.entries()),
        structuralOps: state.structuralOps,
        newClues: state.newClues,
        photoRegionsDraft: state.photoRegionsDraft,
        photoRegionsOriginalJson: state.photoRegionsOriginalJson,
      };
    }
    await kv.set(snapshotKey(), rec);
  }

  function scheduleSnapshot() {
    if (!snapshotReady) return;
    clearTimeout(snapshotTimer);
    snapshotTimer = setTimeout(() => saveSnapshotNow(), 1200);
  }

  // old에 없는 값만 fresh에서 채워요. 목록은 sub_id(층은 file)가 같은 것끼리 맞춰요.
  function fillMissingKeys(old, fresh) {
    if (!old || !fresh || typeof old !== "object") return;
    if (Array.isArray(old)) {
      for (const item of old) {
        if (item && typeof item === "object") fillMissingKeys(item, fresh.find((f) => (item.sub_id ? f.sub_id === item.sub_id && f.id === item.id : f.file === item.file)));
      }
      return;
    }
    for (const [k, v] of Object.entries(fresh)) {
      if (!(k in old)) old[k] = v;
      else fillMissingKeys(old[k], v);
    }
  }

  const CLAUSE_PROPS = new Set([
    "clause_id", "correct_pieces", "line_marked", "fallback_line_marked", "wrong_clause_line", "wrong_clause_line_shake",
  ]);
  const isClauseEdit = (edit) => CLAUSE_PROPS.has(edit.prop) || edit.section.startsWith("Clause_");

  async function restoreSnapshot(freshJson) {
    const kv = window.EditorStorage.kv;
    if (!kv || !state.backend) return null;
    const rec = await kv.get(snapshotKey());
    // 버전이 다른 보관본(예: 2026-12-16 id 변경 전)은 옛 id를 담고 있으니 되살리지 않음
    if (!rec || rec.v !== SNAPSHOT_VERSION || Date.now() - rec.savedAt > SNAPSHOT_MAX_AGE_MS) return null;
    let restoredCount = 0;
    if (rec.dirty) {
      try {
        let dataJson = rec.dirty.data;
        const urls = state.backend.assetUrls instanceof Map ? state.backend.assetUrls : new Map();
        dataJson = dataJson.replace(/__RC_ASSET__(.+?)__/g, (m, rel) => urls.get(rel) || "");
        const data = JSON.parse(dataJson);
        // 새로 받은 데이터의 부가 정보(사진 이름 등)는 최신 것을 씀
        if (freshJson && freshJson.meta) data.meta = freshJson.meta;
        // Story 257: 예전 보관본에는 필수 증거와 얻는 시간대 값이 없어서, 새로 읽은 값으로 채워요.
        if (freshJson && data.field.timeline.phases.some((ph) => !ph.required_clues)) fillMissingKeys(data.field, freshJson.field);
        state.data = data;
        // Story 128: 예전 보관본에 남은 구절 수정은 버려서 없앤 속성이 다시 저장되지 않게 해요.
        state.pendingEdits = new Map((rec.dirty.pendingEdits || []).filter(([, edit]) => !isClauseEdit(edit)));
        state.structuralOps = (rec.dirty.structuralOps || []).filter((op) => !op.op.endsWith("_interview_clause"));
        state.newClues = rec.dirty.newClues || [];
        state.photoRegionsDraft = rec.dirty.photoRegionsDraft || state.photoRegionsDraft;
        state.photoRegionsOriginalJson = rec.dirty.photoRegionsOriginalJson || state.photoRegionsOriginalJson;
        restoredCount = getDirtyCount();
      } catch (e) {
        restoredCount = 0;
      }
    }
    applyUiState(rec.ui);
    return { ui: rec.ui, restoredCount, baseMoved: Boolean(rec.dirty && rec.base && state.backend.headCommitSha && rec.base !== state.backend.headCommitSha) };
  }

  function bindSnapshotEvents() {
    // 앱 전환·탭 닫기 직전에 바로 보관 (아이폰은 이때 'hidden'이 옴)
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") saveSnapshotNow();
    });
    window.addEventListener("pagehide", () => saveSnapshotNow());
    const ws = $("#workspace");
    if (ws) ws.addEventListener("scroll", () => scheduleSnapshot(), { passive: true, capture: true });
  }

  async function loadData(opts = {}) {
    if (!state.backend) return;
    const json = await state.backend.loadAll();
    proceduralCanvasCache.clear();
    proceduralThumbCache.clear();
    if (window.PhotoPreview) {
      state.photoPreviewRenderer = window.PhotoPreview.createRenderer(
        json.meta && json.meta.clue_script_source,
        json.meta && json.meta.photo_print_source
      );
      const subjMap = (json.meta && json.meta.photo_subject_names) || {};
      for (const [k, v] of Object.entries(state.photoPreviewRenderer.subjectNames || {})) {
        if (!subjMap[k]) subjMap[k] = v;
      }
      if (json.meta) json.meta.photo_subject_names = subjMap;
    } else {
      state.photoPreviewRenderer = null;
    }
    state.data = json;
    state.pendingEdits.clear();
    state.structuralOps = [];
    state.newClues = [];
    state.photoRegionsDraft = JSON.parse(JSON.stringify(json.photo_regions.photos || []));
    state.photoRegionsOriginalJson = JSON.stringify(state.photoRegionsDraft);
    const restored = opts.restore ? await restoreSnapshot(json) : null;
    snapshotReady = true;
    updateDirtyUI();
    renderWorkspace();
    if (restored) {
      restoreScrollAfterRender(restored.ui);
      if (restored.restoredCount > 0) {
        showToast(
          `페이지가 다시 열려서 저장 전 수정 ${restored.restoredCount}건을 되살렸어요.` +
            (restored.baseMoved ? " 그사이 GitHub에 새로 저장된 내용이 있으니 저장 전에 '변경사항'을 눌러 보세요." : ""),
          "ok"
        );
      }
    }
    scheduleSnapshot();
  }

  function bindEvents() {
    $("#btn-nav-toggle").addEventListener("click", () => setNavOpen(!$(".sidebar").classList.contains("is-open")));
    $("#btn-nav-search").addEventListener("click", () => {
      setNavOpen(false);
      window.scrollTo(0, 0);
      const inp = $("#global-search");
      inp.removeAttribute("readonly");
      inp.focus({ preventScroll: true });
    });

    $("#global-search").addEventListener("input", (e) => {
      state.search = e.target.value;
      $("#search-count").textContent = "";
      renderWorkspace();
    });

    $("#btn-connect").addEventListener("click", openConnectModal);
    $("#btn-diff").addEventListener("click", openDiffModal);
    $("#btn-save").addEventListener("click", saveChanges);
    $("#btn-confirm-save").addEventListener("click", saveChanges);
    $("#btn-revert-all").addEventListener("click", revertAll);
    $("#btn-backups").addEventListener("click", openBackupsModal);

    $("#btn-export-csv").addEventListener("click", () => {
      if (state.backend && state.data) state.backend.exportCsv(state.data);
    });
    $("#btn-import-csv").addEventListener("click", () => {
      if (!state.backend) return;
      const inp = $("#csv-file-input");
      inp.value = "";
      inp.click();
    });
    $("#csv-file-input").addEventListener("change", (e) => handleCsvUpload(e.target.files[0]));
    $("#btn-apply-csv").addEventListener("click", applyCsvImport);

    // Local Folder Picker
    $("#btn-pick-folder").addEventListener("click", async () => {
      try {
        const handle = await window.showDirectoryPicker({ mode: "readwrite" });
        await connectBackend(new window.EditorStorage.LocalFolderBackend(handle));
        showToast("로컬 프로젝트 폴더에 연결됐어요.", "ok");
      } catch (err) {
        if (err && err.name !== "AbortError") {
          showToast(err.message || "폴더를 열지 못했어요.", "err");
        }
      }
    });

    // GitHub Connect
    $("#btn-connect-gh").addEventListener("click", async () => {
      const repoStr = ($("#gh-repo").value || "").trim();
      const branch = ($("#gh-branch").value || "main").trim();
      const token = ($("#gh-token").value || "").trim();
      const remember = $("#gh-remember").checked;
      const parts = repoStr.split("/");
      if (parts.length !== 2 || !parts[0] || !parts[1]) {
        showToast("저장소를 '소유자/저장소이름' 형식으로 입력해 주세요.", "err");
        return;
      }
      if (remember) {
        localStorage.setItem(GH_STORAGE_KEY, JSON.stringify({ repo: repoStr, branch, token }));
      } else {
        localStorage.removeItem(GH_STORAGE_KEY);
      }
      try {
        await connectBackend(
          new window.EditorStorage.GitHubBackend({ owner: parts[0], repo: parts[1], branch, token })
        );
        showToast("GitHub 저장소에서 데이터를 불러왔어요.", "ok");
      } catch (err) {
        state.backend = null;
        openConnectModal();
        showToast(err.message || "GitHub 연결 실패", "err");
      }
    });

    $$("[data-close-modal]").forEach((btn) => {
      btn.addEventListener("click", () => closeModal(btn.dataset.closeModal));
    });

    window.addEventListener("keydown", (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (getDirtyCount() > 0) saveChanges();
      }
    });

    window.addEventListener("beforeunload", (e) => {
      if (getDirtyCount() > 0) {
        e.preventDefault();
        e.returnValue = "";
      }
    });
  }

  // 맵 편집기를 이 페이지 안(iframe)에 띄워서 새로고침 없이 오가게 함.
  // 두 편집기 모두 살아 있으므로 불러온 데이터·저장 안 한 수정·화면 상태가 그대로 남음.
  function bindAppSwitch() {
    const link = document.getElementById("btn-open-map");
    let frame = null;
    const showMap = (pushHistory) => {
      if (!frame) {
        frame = document.createElement("iframe");
        frame.id = "map-frame";
        frame.src = "./map/?embedded=1";
        frame.title = "맵 편집기";
        document.body.appendChild(frame);
      }
      document.body.classList.add("map-open");
      if (pushHistory && location.hash !== "#map") history.pushState(null, "", "#map");
      try {
        frame.focus();
      } catch (e) {}
    };
    const showDialogue = (pushHistory) => {
      document.body.classList.remove("map-open");
      if (pushHistory && location.hash === "#map") history.pushState(null, "", location.pathname + location.search);
    };
    if (link) {
      link.addEventListener("click", (e) => {
        if (e.ctrlKey || e.metaKey || e.shiftKey || e.button === 1) return; // 새 탭으로 열기는 그대로
        e.preventDefault();
        showMap(true);
      });
    }
    window.addEventListener("message", (e) => {
      if (e.origin !== location.origin) return;
      if (e.data && e.data.type === "rc-editor:show-dialogue") showDialogue(true);
    });
    window.addEventListener("popstate", () => {
      if (location.hash === "#map") showMap(false);
      else showDialogue(false);
    });
    if (location.hash === "#map") showMap(false);
  }

  async function boot() {
    bindEvents();
    bindAppSwitch();
    bindSnapshotEvents();
    const hasLocalServer = await window.EditorStorage.detectLocalServer();
    if (hasLocalServer) {
      await connectBackend(new window.EditorStorage.LocalServerBackend(), { restore: true });
      return;
    }
    try {
      const raw = localStorage.getItem(GH_STORAGE_KEY);
      if (raw) {
        const cfg = JSON.parse(raw);
        const parts = (cfg.repo || "").trim().split("/");
        if (parts.length === 2 && parts[0] && parts[1] && cfg.token) {
          await connectBackend(
            new window.EditorStorage.GitHubBackend({
              owner: parts[0],
              repo: parts[1],
              branch: cfg.branch || "main",
              token: cfg.token,
            }),
            { restore: true }
          );
          return;
        }
      }
    } catch (err) {
      state.backend = null;
      showToast(err && err.message ? err.message : "자동 연결 실패", "err");
    }
    $("#workspace").innerHTML =
      '<div class="empty-state">상단의 <strong>연결 변경</strong> 버튼 또는 팝업에서 로컬 폴더나 GitHub 저장소를 연결해 주세요.</div>';
    openConnectModal();
  }

  boot().catch((err) => {
    $("#workspace").innerHTML = `<div class="empty-state">초기화 오류: ${err.message}</div>`;
  });
})();
