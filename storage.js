/**
 * Storage backends for the content editor:
 * 1. LocalServerBackend — talks to local Python server.py (/api/*)
 * 2. LocalFolderBackend — Browser File System Access API (direct local folder read/write)
 * 3. GitHubBackend      — GitHub REST & Git Data API (read & atomic commit directly from browser)
 */
window.EditorStorage = (() => {
  "use strict";

  // 기기 안 보관함(IndexedDB). 아이폰이 탭을 비웠다 다시 열 때 GitHub에서 전부 다시 받지 않도록
  // 내용 주소(sha)로 받은 파일을 보관하고, 저장 전 수정·화면 상태도 여기에 둠. 실패해도 동작은 계속됨.
  const kv = (() => {
    const DB = "rc-editor-cache";
    const STORE = "kv";
    let dbp = null;
    const open = () => {
      if (!dbp) {
        dbp = new Promise((resolve, reject) => {
          if (!window.indexedDB) return reject(new Error("no indexedDB"));
          const req = indexedDB.open(DB, 1);
          req.onupgradeneeded = () => req.result.createObjectStore(STORE);
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        }).catch((e) => {
          dbp = null;
          throw e;
        });
      }
      return dbp;
    };
    const run = async (mode, fn) => {
      try {
        const db = await open();
        return await new Promise((resolve) => {
          const tx = db.transaction(STORE, mode);
          const req = fn(tx.objectStore(STORE));
          tx.oncomplete = () => resolve(req ? req.result : undefined);
          tx.onerror = () => resolve(undefined);
          tx.onabort = () => resolve(undefined);
        });
      } catch {
        return undefined;
      }
    };
    return {
      get: (k) => run("readonly", (s) => s.get(k)),
      set: (k, v) => run("readwrite", (s) => s.put(v, k)),
      del: (k) => run("readwrite", (s) => s.delete(k)),
      // 지금 쓰는 것(keep) 말고 prefix로 시작하는 오래된 항목을 지움
      prune: (prefixes, keep) =>
        run("readwrite", (s) => {
          const req = s.openCursor();
          req.onsuccess = () => {
            const cur = req.result;
            if (!cur) return;
            const k = String(cur.key);
            if (prefixes.some((p) => k.startsWith(p)) && !keep.has(k)) cur.delete();
            cur.continue();
          };
          return null;
        }),
    };
  })();

  function timestampId() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    return (
      `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-` +
      `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
    );
  }

  function arrayBufferToBase64(buffer) {
    const bytes = new Uint8Array(buffer);
    let binary = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }

  function utf8ToBase64(str) {
    return arrayBufferToBase64(new TextEncoder().encode(str).buffer);
  }

  function base64ToUint8Array(b64) {
    const bin = atob(b64.replace(/\s/g, ""));
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return arr;
  }

  function guessMime(path) {
    const ext = path.split(".").pop().toLowerCase();
    if (ext === "png") return "image/png";
    if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
    if (ext === "webp") return "image/webp";
    return "application/octet-stream";
  }

  function downloadCsv(data) {
    const blob = new Blob([window.TresCore.exportCsv(data)], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "game-texts.csv";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  // -------------------------------------------------------------------------
  // 1. Local Python Server Backend
  // -------------------------------------------------------------------------
  class LocalServerBackend {
    constructor() {
      this.mode = "local-server";
      this.label = "내 컴퓨터";
      this.fileMap = new Map(); // relPath -> text
      this.images = new Set(); // relPath
    }

    async _readFiles() {
      const res = await fetch("/api/files");
      if (!res.ok) throw new Error("게임 데이터를 불러오지 못했어요.");
      const json = await res.json();
      this.fileMap = new Map(Object.entries(json.files));
      this.images = new Set(json.images);
    }

    // 폴더·GitHub 연결과 같은 해석기(tres-core.js)를 써서 어디로 열어도 같은 내용이 보이게 한다
    async loadAll() {
      await this._readFiles();
      return window.TresCore.buildDomainData(this.fileMap, (rel) => (this.images.has(rel) ? `/project-file/${rel}` : ""));
    }

    async previewDiff(payload) {
      const changed = window.TresCore.computeUpdatedFiles(this.fileMap, payload);
      return Array.from(changed.entries(), ([rel, { oldText, newText }]) => ({
        file: rel,
        diff: window.TresCore.createUnifiedDiff(oldText, newText, rel),
      })).sort((a, b) => a.file.localeCompare(b.file));
    }

    async saveEdits(payload) {
      const changed = window.TresCore.computeUpdatedFiles(this.fileMap, payload);
      const files = Array.from(changed.entries(), ([path, { oldText, newText }]) => ({
        path,
        old_text: oldText,
        new_text: newText,
      }));
      const res = await fetch("/api/write-files", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ files }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "저장 실패");
      for (const f of files) this.fileMap.set(f.path, f.new_text);
      return json;
    }

    async uploadPhoto(clueFile, fileObj) {
      const buf = await fileObj.arrayBuffer();
      const res = await fetch("/api/upload-photo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          clue_file: clueFile,
          filename: fileObj.name,
          data_base64: arrayBufferToBase64(buf),
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "업로드 실패");
      await this._readFiles();
      return { photo_path: json.photo_path, photo_url: json.photo_url + "?t=" + Date.now() };
    }

    async clearPhoto(clueFile) {
      const res = await fetch("/api/clear-photo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clue_file: clueFile }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "초기화 실패");
      await this._readFiles();
      return { photo_path: "", photo_url: "" };
    }

    async listBackups() {
      const res = await fetch("/api/backups");
      const json = await res.json();
      return json.backups || [];
    }

    async restoreBackup(backupId) {
      const res = await fetch("/api/restore-backup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ backup_id: backupId }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "복원 실패");
      return json.restored || [];
    }

    exportCsv(data) {
      downloadCsv(data);
    }

    async parseCsvImport(data, csvText) {
      return window.TresCore.parseCsvImport(data, csvText);
    }
  }

  // -------------------------------------------------------------------------
  // 2. Local Folder Backend (File System Access API)
  // -------------------------------------------------------------------------
  class LocalFolderBackend {
    constructor(dirHandle) {
      this.mode = "local-folder";
      this.dirHandle = dirHandle;
      this.label = `내 폴더 (${dirHandle.name})`;
      this.fileMap = new Map(); // relPath -> text
      this.assetUrls = new Map(); // relPath -> objectURL
    }

    async _getHandle(relPath, create = false) {
      const parts = relPath.split("/").filter(Boolean);
      let dir = this.dirHandle;
      for (let i = 0; i < parts.length - 1; i++) {
        dir = await dir.getDirectoryHandle(parts[i], { create });
      }
      return dir.getFileHandle(parts[parts.length - 1], { create });
    }

    async _getDir(relPath, create = false) {
      const parts = relPath.split("/").filter(Boolean);
      let dir = this.dirHandle;
      for (const part of parts) {
        dir = await dir.getDirectoryHandle(part, { create });
      }
      return dir;
    }

    async _walkDir(dirHandle, prefix, onFile) {
      for await (const [name, handle] of dirHandle.entries()) {
        const rel = prefix ? `${prefix}/${name}` : name;
        if (handle.kind === "directory") {
          await this._walkDir(handle, rel, onFile);
        } else if (handle.kind === "file") {
          await onFile(rel, handle);
        }
      }
    }

    async _writeText(relPath, text) {
      const fh = await this._getHandle(relPath, true);
      const w = await fh.createWritable();
      await w.write(text);
      await w.close();
    }

    async loadAll() {
      this.fileMap.clear();
      for (const u of this.assetUrls.values()) URL.revokeObjectURL(u);
      this.assetUrls.clear();

      let dataDir;
      try {
        dataDir = await this._getDir("assets/data", false);
      } catch {
        throw new Error("선택한 폴더 안에 'assets/data' 폴더가 없어요. 게임 프로젝트 최상위 폴더를 선택해 주세요.");
      }

      await this._walkDir(dataDir, "assets/data", async (rel, handle) => {
        if (rel.endsWith(".tres")) {
          const f = await handle.getFile();
          this.fileMap.set(rel, await f.text());
        }
      });

      try {
        const artDir = await this._getDir("assets/art", false);
        await this._walkDir(artDir, "assets/art", async (rel, handle) => {
          if (/\.(png|jpg|jpeg|webp)$/i.test(rel)) {
            const f = await handle.getFile();
            this.assetUrls.set(rel, URL.createObjectURL(f));
          }
        });
      } catch {
        // assets/art optional
      }

      try {
        // 맵에 놓인 사물의 아이디 (사물 대사 화면). 읽기만 한다.
        const mapDir = await this._getDir("assets/maps", false);
        await this._walkDir(mapDir, "assets/maps", async (rel, handle) => {
          if (rel.endsWith(".tscn")) this.fileMap.set(rel, await (await handle.getFile()).text());
        });
      } catch {
        // assets/maps optional
      }

      for (const rel of ["src/clues/clue.gd", "src/photo/photo_print.gd"]) {
        try {
          const fh = await this._getHandle(rel, false);
          const f = await fh.getFile();
          this.fileMap.set(rel, await f.text());
        } catch {
          // optional preview scripts
        }
      }

      return window.TresCore.buildDomainData(this.fileMap, (rel) => this.assetUrls.get(rel) || "");
    }

    async previewDiff(payload) {
      const changed = window.TresCore.computeUpdatedFiles(this.fileMap, payload);
      const diffs = [];
      for (const [rel, { oldText, newText }] of changed.entries()) {
        diffs.push({ file: rel, diff: window.TresCore.createUnifiedDiff(oldText, newText, rel) });
      }
      return diffs.sort((a, b) => a.file.localeCompare(b.file));
    }

    async saveEdits(payload) {
      const changed = window.TresCore.computeUpdatedFiles(this.fileMap, payload);
      if (changed.size === 0) return { saved_files: [], backup_id: null };

      const backupId = timestampId();
      const saved = [];
      for (const [rel, { oldText, newText }] of changed.entries()) {
        try {
          await this._writeText(`tools/content-editor/.backups/${backupId}/${rel}`, oldText);
        } catch {
          // backup best-effort
        }
        await this._writeText(rel, newText);
        this.fileMap.set(rel, newText);
        saved.push(rel);
      }
      try {
        await this._writeText(
          `tools/content-editor/.backups/${backupId}/manifest.json`,
          JSON.stringify({ id: backupId, files: saved }, null, 2)
        );
      } catch {
        // ignore
      }
      return { saved_files: saved.sort(), backup_id: backupId };
    }

    async uploadPhoto(clueFile, fileObj) {
      const extMatch = /\.([A-Za-z0-9]+)$/.exec(fileObj.name);
      const ext = extMatch ? `.${extMatch[1].toLowerCase()}` : ".png";
      if (![".png", ".jpg", ".jpeg", ".webp"].includes(ext)) {
        throw new Error("PNG, JPG, WEBP 이미지만 올릴 수 있어요.");
      }
      const tresText = this.fileMap.get(clueFile);
      if (!tresText) throw new Error("증거 파일을 찾을 수 없어요.");
      const doc = new window.TresCore.TresDocument(tresText);
      const clueId = doc.getResource().getStringName("id", clueFile.split("/").pop().replace(/\.tres$/, ""));
      const safeId = clueId.replace(/[^A-Za-z0-9_-]/g, "_");
      const imgRel = `assets/art/photos/${safeId}${ext}`;
      const resPath = `res://${imgRel}`;

      const fh = await this._getHandle(imgRel, true);
      const w = await fh.createWritable();
      await w.write(await fileObj.arrayBuffer());
      await w.close();

      const updatedTres = window.TresCore.applyPhotoToClueTres(tresText, resPath);
      await this._writeText(clueFile, updatedTres);
      this.fileMap.set(clueFile, updatedTres);

      const url = URL.createObjectURL(fileObj);
      this.assetUrls.set(imgRel, url);
      return { photo_path: resPath, photo_url: url };
    }

    async clearPhoto(clueFile) {
      const tresText = this.fileMap.get(clueFile);
      if (!tresText) return { photo_path: "", photo_url: "" };
      const updatedTres = window.TresCore.clearPhotoFromClueTres(tresText);
      await this._writeText(clueFile, updatedTres);
      this.fileMap.set(clueFile, updatedTres);
      return { photo_path: "", photo_url: "" };
    }

    async listBackups() {
      const backups = [];
      try {
        const bkDir = await this._getDir("tools/content-editor/.backups", false);
        for await (const [name, handle] of bkDir.entries()) {
          if (handle.kind !== "directory") continue;
          try {
            const mf = await handle.getFileHandle("manifest.json");
            const info = JSON.parse(await (await mf.getFile()).text());
            backups.push(info);
          } catch {
            // ignore
          }
        }
      } catch {
        return [];
      }
      return backups.sort((a, b) => b.id.localeCompare(a.id)).slice(0, 20);
    }

    async restoreBackup(backupId) {
      const mf = await this._getHandle(`tools/content-editor/.backups/${backupId}/manifest.json`, false);
      const info = JSON.parse(await (await mf.getFile()).text());
      const restored = [];
      for (const rel of info.files || []) {
        const src = await this._getHandle(`tools/content-editor/.backups/${backupId}/${rel}`, false);
        const text = await (await src.getFile()).text();
        await this._writeText(rel, text);
        this.fileMap.set(rel, text);
        restored.push(rel);
      }
      return restored;
    }

    exportCsv(data) {
      const csvStr = window.TresCore.exportCsv(data);
      const blob = new Blob([csvStr], { type: "text/csv;charset=utf-8" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "game-texts.csv";
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    }

    async parseCsvImport(data, csvText) {
      return window.TresCore.parseCsvImport(data, csvText);
    }
  }

  // -------------------------------------------------------------------------
  // 3. GitHub Direct Backend (GitHub REST + Git Data API)
  // -------------------------------------------------------------------------
  class GitHubBackend {
    constructor({ owner, repo, branch, token }) {
      this.mode = "github";
      this.owner = owner.trim();
      this.repo = repo.trim();
      this.branch = (branch || "main").trim();
      this.token = (token || "").trim();
      this.label = `GitHub (${this.owner}/${this.repo}@${this.branch})`;
      this.fileMap = new Map();
      this.assetUrls = new Map();
      this.headCommitSha = null;
      this.baseTreeSha = null;
    }

    async _api(path, options = {}) {
      const headers = {
        Accept: "application/vnd.github+json",
        ...(options.headers || {}),
      };
      if (this.token) headers.Authorization = `Bearer ${this.token}`;
      const res = await fetch(`https://api.github.com/repos/${this.owner}/${this.repo}${path}`, {
        cache: "no-store",
        ...options,
        headers,
      });
      if (!res.ok) {
        let msg = `GitHub API 오류 (${res.status})`;
        try {
          const j = await res.json();
          if (j.message) msg += `: ${j.message}`;
        } catch {
          // ignore
        }
        const err = new Error(msg);
        err.status = res.status;
        throw err;
      }
      return res.json();
    }

    async _fetchFreshRef() {
      return this._api(`/git/ref/heads/${encodeURIComponent(this.branch)}?t=${Date.now()}`);
    }

    // git 객체는 sha가 같으면 내용도 같으므로 기기에 보관해 두고 다시 쓰면 안전함
    async _fetchBlobBytes(sha) {
      const cached = await kv.get(`blob:${sha}`);
      if (cached instanceof ArrayBuffer) return new Uint8Array(cached);
      const blob = await this._api(`/git/blobs/${sha}`);
      const bytes = base64ToUint8Array(blob.content || "");
      kv.set(`blob:${sha}`, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
      return bytes;
    }

    async _cachedApi(cacheKey, path) {
      const cached = await kv.get(cacheKey);
      if (cached) return cached;
      const json = await this._api(path);
      kv.set(cacheKey, json);
      return json;
    }

    async _fetchBlobText(sha) {
      const bytes = await this._fetchBlobBytes(sha);
      return new TextDecoder("utf-8").decode(bytes);
    }

    async _fetchBlobObjectUrl(sha, path) {
      const bytes = await this._fetchBlobBytes(sha);
      return URL.createObjectURL(new Blob([bytes], { type: guessMime(path) }));
    }

    async loadAll() {
      this.fileMap.clear();
      for (const u of this.assetUrls.values()) URL.revokeObjectURL(u);
      this.assetUrls.clear();

      const ref = await this._fetchFreshRef();
      this.headCommitSha = ref.object.sha;
      const commit = await this._cachedApi(`commit:${this.headCommitSha}`, `/git/commits/${this.headCommitSha}`);
      this.baseTreeSha = commit.tree.sha;

      const treeData = await this._cachedApi(`tree:${this.baseTreeSha}`, `/git/trees/${this.baseTreeSha}?recursive=1`);
      const tresEntries = (treeData.tree || []).filter(
        (item) =>
          item.type === "blob" &&
          ((item.path.startsWith("assets/data/") && item.path.endsWith(".tres")) ||
            (item.path.startsWith("assets/maps/") && item.path.endsWith(".tscn")) || // 사물 대사 화면의 아이디. 읽기만
            item.path === "src/clues/clue.gd" ||
            item.path === "src/photo/photo_print.gd")
      );
      const artEntries = (treeData.tree || []).filter(
        (item) =>
          item.type === "blob" &&
          (item.path.startsWith("assets/art/opening/") || item.path.startsWith("assets/art/photos/")) &&
          /\.(png|jpg|jpeg|webp)$/i.test(item.path)
      );

      // Fetch in small parallel batches
      const batchRun = async (items, fn, size = 6) => {
        for (let i = 0; i < items.length; i += size) {
          await Promise.all(items.slice(i, i + size).map(fn));
        }
      };

      await batchRun(tresEntries, async (item) => {
        const text = await this._fetchBlobText(item.sha);
        this.fileMap.set(item.path, text);
      });

      await batchRun(artEntries, async (item) => {
        try {
          const url = await this._fetchBlobObjectUrl(item.sha, item.path);
          this.assetUrls.set(item.path, url);
        } catch {
          // Non-fatal: keep dialogues loaded even if a preview image fails
        }
      });

      const keep = new Set([`commit:${this.headCommitSha}`, `tree:${this.baseTreeSha}`]);
      for (const item of [...tresEntries, ...artEntries]) keep.add(`blob:${item.sha}`);
      kv.prune(["blob:", "commit:", "tree:"], keep);

      return window.TresCore.buildDomainData(this.fileMap, (rel) => this.assetUrls.get(rel) || "");
    }

    async previewDiff(payload) {
      const changed = window.TresCore.computeUpdatedFiles(this.fileMap, payload);
      const diffs = [];
      for (const [rel, { oldText, newText }] of changed.entries()) {
        diffs.push({ file: rel, diff: window.TresCore.createUnifiedDiff(oldText, newText, rel) });
      }
      return diffs.sort((a, b) => a.file.localeCompare(b.file));
    }

    async _commitFiles(fileUpdates, message) {
      if (!this.token) {
        throw new Error("GitHub에 저장하려면 쓰기 권한이 있는 Personal Access Token이 필요합니다.");
      }

      // Create blobs once (content-addressed, safe across retries)
      const treeItems = [];
      for (const item of fileUpdates) {
        const blob = await this._api("/git/blobs", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            content: item.base64,
            encoding: "base64",
          }),
        });
        treeItems.push({
          path: item.path,
          mode: "100644",
          type: "blob",
          sha: blob.sha,
        });
      }

      for (let attempt = 0; attempt < 2; attempt++) {
        // Always fetch uncached HEAD ref to prevent 422 non-fast-forward
        const ref = await this._fetchFreshRef();
        const parentSha = ref.object.sha;
        const parentCommit = await this._api(`/git/commits/${parentSha}`);
        const baseTree = parentCommit.tree.sha;

        const newTree = await this._api("/git/trees", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ base_tree: baseTree, tree: treeItems }),
        });

        const newCommit = await this._api("/git/commits", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            message,
            tree: newTree.sha,
            parents: [parentSha],
          }),
        });

        try {
          await this._api(`/git/refs/heads/${encodeURIComponent(this.branch)}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ sha: newCommit.sha }),
          });
          this.headCommitSha = newCommit.sha;
          this.baseTreeSha = newTree.sha;
          return newCommit.sha;
        } catch (err) {
          if (err && err.status === 422 && attempt === 0) {
            continue;
          }
          throw err;
        }
      }
      throw new Error("GitHub에 저장하지 못했어요. 새로고침 후 다시 시도해 주세요.");
    }

    // 창을 연 뒤 다른 곳에서 바뀐 데이터 파일을 받아, 이번 수정만 최신 내용 위에 얹게 한다.
    // 같은 항목을 양쪽에서 고쳤으면 덮어쓰지 않고 멈춘다.
    async _pullChangedFiles(rels, payload) {
      const ref = await this._fetchFreshRef();
      if (ref.object.sha === this.headCommitSha) return;
      const commit = await this._api(`/git/commits/${ref.object.sha}`);
      const tree = await this._api(`/git/trees/${commit.tree.sha}?recursive=1`);
      const latest = new Map();
      for (const item of tree.tree || []) {
        if (item.type !== "blob" || !rels.has(item.path)) continue;
        const text = await this._fetchBlobText(item.sha);
        if (text !== this.fileMap.get(item.path)) latest.set(item.path, text);
      }
      const rawOf = (text, edit) => {
        const doc = new window.TresCore.TresDocument(text || "");
        const sec = edit.section === "__resource__" ? doc.getResource() : doc.getSubResource(edit.section);
        return sec ? sec.getRaw(edit.prop.split(":")[0]) : undefined;
      };
      for (const edit of payload.field_edits || []) {
        if (!latest.has(edit.file)) continue;
        if (rawOf(this.fileMap.get(edit.file), edit) !== rawOf(latest.get(edit.file), edit)) {
          throw new Error("그사이 다른 곳에서 같은 항목을 먼저 고쳐서 저장을 멈췄어요. 새로고침하면 수정은 그대로 남아요. '변경사항'을 확인한 뒤 다시 저장해 주세요.");
        }
      }
      for (const [rel, text] of latest) this.fileMap.set(rel, text);
    }

    async saveEdits(payload, commitMessage) {
      let changed = window.TresCore.computeUpdatedFiles(this.fileMap, payload);
      if (changed.size === 0) return { saved_files: [], backup_id: null };
      await this._pullChangedFiles(new Set(changed.keys()), payload);
      changed = window.TresCore.computeUpdatedFiles(this.fileMap, payload);
      if (changed.size === 0) return { saved_files: [], backup_id: null };

      const updates = [];
      const saved = [];
      for (const [rel, { newText }] of changed.entries()) {
        updates.push({ path: rel, base64: utf8ToBase64(newText) });
        saved.push(rel);
      }

      const msg = commitMessage || `content: 대사·증거 수정 (${saved.length}개 파일)`;
      const sha = await this._commitFiles(updates, msg);
      for (const [rel, { newText }] of changed.entries()) {
        this.fileMap.set(rel, newText);
      }
      return { saved_files: saved.sort(), backup_id: `commit ${sha.slice(0, 7)}` };
    }

    async uploadPhoto(clueFile, fileObj) {
      const extMatch = /\.([A-Za-z0-9]+)$/.exec(fileObj.name);
      const ext = extMatch ? `.${extMatch[1].toLowerCase()}` : ".png";
      if (![".png", ".jpg", ".jpeg", ".webp"].includes(ext)) {
        throw new Error("PNG, JPG, WEBP 이미지만 올릴 수 있어요.");
      }
      const tresText = this.fileMap.get(clueFile);
      if (!tresText) throw new Error("증거 파일을 찾을 수 없어요.");
      const doc = new window.TresCore.TresDocument(tresText);
      const clueId = doc.getResource().getStringName("id", clueFile.split("/").pop().replace(/\.tres$/, ""));
      const safeId = clueId.replace(/[^A-Za-z0-9_-]/g, "_");
      const imgRel = `assets/art/photos/${safeId}${ext}`;
      const resPath = `res://${imgRel}`;

      const updatedTres = window.TresCore.applyPhotoToClueTres(tresText, resPath);
      const imgBase64 = arrayBufferToBase64(await fileObj.arrayBuffer());

      await this._commitFiles(
        [
          { path: imgRel, base64: imgBase64 },
          { path: clueFile, base64: utf8ToBase64(updatedTres) },
        ],
        `content: 증거 사진 교체 (${safeId})`
      );

      this.fileMap.set(clueFile, updatedTres);
      const url = URL.createObjectURL(fileObj);
      this.assetUrls.set(imgRel, url);
      return { photo_path: resPath, photo_url: url };
    }

    async clearPhoto(clueFile) {
      const tresText = this.fileMap.get(clueFile);
      if (!tresText) return { photo_path: "", photo_url: "" };
      const updatedTres = window.TresCore.clearPhotoFromClueTres(tresText);
      await this._commitFiles(
        [{ path: clueFile, base64: utf8ToBase64(updatedTres) }],
        `content: 증거 사진 기본 도형으로 복원 (${clueFile.split("/").pop()})`
      );
      this.fileMap.set(clueFile, updatedTres);
      return { photo_path: "", photo_url: "" };
    }

    async listBackups() {
      const commits = await this._api(`/commits?sha=${encodeURIComponent(this.branch)}&path=assets/data&per_page=15`);
      return commits.map((c) => ({
        id: c.sha.slice(0, 7),
        full_sha: c.sha,
        files: [c.commit.message.split("\n")[0]],
        readonly: true,
        url: c.html_url,
      }));
    }

    async restoreBackup() {
      throw new Error("GitHub에서는 각 기록의 링크를 열어 확인해 주세요.");
    }

    exportCsv(data) {
      const csvStr = window.TresCore.exportCsv(data);
      const blob = new Blob([csvStr], { type: "text/csv;charset=utf-8" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "game-texts.csv";
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    }

    async parseCsvImport(data, csvText) {
      return window.TresCore.parseCsvImport(data, csvText);
    }
  }

  async function detectLocalServer() {
    if (window.location.protocol === "file:") return false;
    try {
      const res = await fetch("/api/backups", { cache: "no-store" });
      return res.ok && (res.headers.get("content-type") || "").includes("application/json");
    } catch {
      return false;
    }
  }

  return {
    LocalServerBackend,
    LocalFolderBackend,
    GitHubBackend,
    detectLocalServer,
    kv,
  };
})();
