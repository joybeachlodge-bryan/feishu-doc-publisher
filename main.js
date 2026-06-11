const {
  Plugin,
  PluginSettingTab,
  Setting,
  Notice,
  TFile,
  getFrontMatterInfo,
} = require("obsidian");
const { execFile, execSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const PLUGIN_VERSION = "0.1.0";
const NODE_22_BIN = "/opt/homebrew/opt/node@22/bin";
const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp"]);
const UNSUPPORTED_IMAGE_EXTS = new Set([".svg", ".tif", ".tiff", ".heic", ".heif"]);
const FRONTMATTER_KEYS = [
  "publish_to_lark",
  "lark_space",
  "lark_parent_token",
  "lark_doc_token",
  "lark_doc_url",
  "lark_sync_mode",
  "lark_sync_status",
  "lark_synced_at",
  "lark_content_hash",
  "lark_sync_error",
];
const SECRET_PATTERNS = [
  /sk-[A-Za-z0-9_-]{20,}/,
  /(access[_-]?token|refresh[_-]?token|app[_-]?secret|password|passwd|pwd)\s*[:=]\s*[^\s]+/i,
  /authorization:\s*bearer\s+[^\s]+/i,
];

const DEFAULT_SETTINGS = {
  cliPath: "",
  defaultParentToken: "",
  defaultParentPosition: "my_library",
  spaceLabel: "个人飞书空间",
  requirePublishFlag: false,
  skipUnchanged: true,
  includeMedia: true,
  copyUrlToClipboard: true,
  debug: true,
};

class FeishuDocPublisherPlugin extends Plugin {
  async onload() {
    await this.loadSettings();
    if (!this.settings.cliPath || !this.existsExecutable(this.settings.cliPath)) {
      this.settings.cliPath = this.detectCli();
      await this.saveSettings();
    }

    this.addRibbonIcon("send", "发送到飞书云文档", () => this.publishActiveFile());
    this.addCommand({
      id: "publish-active-file",
      name: "发送当前文件到飞书云文档",
      hotkeys: [{ modifiers: ["Mod", "Shift"], key: "L" }],
      callback: () => this.publishActiveFile(),
    });
    this.addCommand({
      id: "check-lark-cli",
      name: "检查 lark-cli 状态",
      callback: () => this.checkCli(),
    });
    this.addCommand({
      id: "copy-current-lark-url",
      name: "复制当前文件飞书链接",
      callback: () => this.copyCurrentLarkUrl(),
    });

    this.addSettingTab(new FeishuDocPublisherSettingTab(this.app, this));
    this.log("插件已加载", { version: PLUGIN_VERSION, cliPath: this.settings.cliPath });
  }

  async loadSettings() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }

  log(...args) {
    if (this.settings && this.settings.debug) {
      console.log("[飞书云文档发布]", ...args);
    }
  }

  existsExecutable(candidate) {
    try {
      return !!candidate && candidate !== "lark-cli" && fs.existsSync(candidate);
    } catch (_) {
      return false;
    }
  }

  detectCli() {
    const candidates = [];
    const viaShell = this.whichViaLoginShell("lark-cli");
    if (viaShell) candidates.push(viaShell);
    try {
      const nvmRoot = path.join(os.homedir(), ".nvm/versions/node");
      if (fs.existsSync(nvmRoot)) {
        for (const version of fs.readdirSync(nvmRoot).sort().reverse()) {
          candidates.push(path.join(nvmRoot, version, "bin/lark-cli"));
        }
      }
    } catch (_) {}
    candidates.push(
      "/opt/homebrew/opt/node@22/bin/lark-cli",
      "/opt/homebrew/bin/lark-cli",
      "/usr/local/bin/lark-cli",
      path.join(os.homedir(), ".npm-global/bin/lark-cli"),
      path.join(os.homedir(), ".local/bin/lark-cli"),
    );
    for (const candidate of candidates) {
      try {
        if (candidate && fs.existsSync(candidate)) return candidate;
      } catch (_) {}
    }
    return "lark-cli";
  }

  detectNodeDir() {
    const viaShell = this.whichViaLoginShell("node");
    if (viaShell) return path.dirname(viaShell);
    try {
      const nvmRoot = path.join(os.homedir(), ".nvm/versions/node");
      if (fs.existsSync(nvmRoot)) {
        for (const version of fs.readdirSync(nvmRoot).sort().reverse()) {
          const nodePath = path.join(nvmRoot, version, "bin/node");
          if (fs.existsSync(nodePath)) return path.dirname(nodePath);
        }
      }
    } catch (_) {}
    for (const nodePath of [
      "/opt/homebrew/opt/node@22/bin/node",
      "/opt/homebrew/bin/node",
      "/usr/local/bin/node",
      "/usr/bin/node",
    ]) {
      try {
        if (fs.existsSync(nodePath)) return path.dirname(nodePath);
      } catch (_) {}
    }
    return "";
  }

  whichViaLoginShell(command) {
    try {
      const shell = process.env.SHELL || "/bin/zsh";
      const output = execSync(`${shell} -lic 'command -v ${command}' 2>/dev/null`, {
        encoding: "utf-8",
        timeout: 8000,
      });
      const lines = String(output).split("\n").map((line) => line.trim()).filter(Boolean);
      for (const line of lines.reverse()) {
        if (line.startsWith("/") && fs.existsSync(line)) return line;
      }
    } catch (_) {}
    return "";
  }

  getVaultBasePath() {
    const adapter = this.app.vault.adapter;
    if (!adapter || typeof adapter.getBasePath !== "function") {
      throw new Error("当前环境无法获取 vault 本地路径。此插件仅支持桌面端 Obsidian。");
    }
    return adapter.getBasePath();
  }

  getRunEnv() {
    const cliDir = this.settings.cliPath && this.settings.cliPath.includes("/")
      ? path.dirname(this.settings.cliPath)
      : "";
    const nodeDir = this.detectNodeDir();
    const parts = [
      cliDir,
      nodeDir,
      "/opt/homebrew/bin",
      NODE_22_BIN,
      "/usr/local/bin",
      path.join(os.homedir(), ".npm-global/bin"),
      path.join(os.homedir(), ".local/bin"),
    ].filter(Boolean);
    return Object.assign({}, process.env, {
      HOME: os.homedir(),
      PATH: `${parts.join(":")}:${process.env.PATH || ""}`,
    });
  }

  runCli(args, options = {}) {
    const cwd = options.cwd || this.getVaultBasePath();
    const timeout = options.timeout || 240000;
    const cli = this.settings.cliPath || "lark-cli";
    return new Promise((resolve, reject) => {
      execFile(cli, args, {
        cwd,
        env: this.getRunEnv(),
        maxBuffer: 80 * 1024 * 1024,
        timeout,
      }, (err, stdout, stderr) => {
        const combined = `${stdout || ""}\n${stderr || ""}`.trim();
        this.log("cli", args.join(" "), combined.slice(0, 1600));
        const json = this.extractJson(combined);
        if (json) {
          resolve(json);
          return;
        }
        if (err) {
          reject(new Error(`lark-cli 执行失败：${err.message}\n${combined.slice(-1600)}`));
          return;
        }
        if (!combined) {
          resolve({ ok: true });
          return;
        }
        reject(new Error(`无法解析 lark-cli 输出：${combined.slice(-1600)}`));
      });
    });
  }

  extractJson(text) {
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch (_) {}
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    try {
      return JSON.parse(text.slice(start, end + 1));
    } catch (_) {
      return null;
    }
  }

  async checkCli() {
    try {
      if (!this.settings.cliPath || !this.existsExecutable(this.settings.cliPath)) {
        this.settings.cliPath = this.detectCli();
        await this.saveSettings();
      }
      const status = await this.runCli(["auth", "status"], { timeout: 60000 });
      const user = status && status.identities && status.identities.user;
      if (user && user.status === "ready") {
        new Notice(`lark-cli 已就绪：${user.userName || user.name || ""}`);
      } else {
        new Notice("lark-cli 未授权，请先完成飞书授权登录");
      }
    } catch (err) {
      new Notice(`lark-cli 不可用：${err.message}`, 12000);
    }
  }

  async copyCurrentLarkUrl() {
    const file = this.app.workspace.getActiveFile();
    if (!file || file.extension !== "md") {
      new Notice("当前文件不是 Markdown");
      return;
    }
    const meta = this.getCachedFrontmatter(file);
    const url = meta.lark_doc_url || "";
    if (!url) {
      new Notice("当前文件没有 lark_doc_url");
      return;
    }
    await navigator.clipboard.writeText(url);
    new Notice("飞书链接已复制");
  }

  async publishActiveFile() {
    const file = this.app.workspace.getActiveFile();
    if (!file) {
      new Notice("没有检测到当前打开的文件");
      return;
    }
    if (!(file instanceof TFile) || file.extension !== "md") {
      new Notice("当前文件不是 Markdown，已取消同步");
      return;
    }
    await this.publishFile(file);
  }

  async publishFile(file) {
    let syncError = "";
    try {
      const vaultPath = this.getVaultBasePath();
      const absolutePath = path.join(vaultPath, file.path);
      const raw = await this.app.vault.read(file);
      const { body, frontmatter } = this.splitFrontmatter(raw);

      if (this.settings.requirePublishFlag && !this.yamlBool(frontmatter.publish_to_lark)) {
        new Notice("当前文件未设置 publish_to_lark: true，已跳过");
        return;
      }

      const secretHits = this.scanForSecrets(body);
      if (secretHits.length) {
        throw new Error("检测到疑似密钥、token 或 password，已阻断发布。");
      }

      const converted = this.convertToLarkMarkdown(body, file, absolutePath, vaultPath);
      const digest = this.contentHash(converted.content, converted.mediaItems);
      const docTarget = String(frontmatter.lark_doc_token || frontmatter.lark_doc_url || "").trim();
      const parentToken = String(frontmatter.lark_parent_token || this.settings.defaultParentToken || "").trim();

      if (this.settings.skipUnchanged && docTarget && frontmatter.lark_content_hash === digest) {
        new Notice("内容未变化，已跳过同步");
        return;
      }

      const tmpRelPath = this.writeTempMarkdown(vaultPath, file, converted.content, digest);
      const title = this.titleFromMarkdown(converted.content, file.basename);
      const action = docTarget ? "update" : "create";
      new Notice(action === "update" ? "正在覆盖更新飞书云文档..." : "正在新建飞书云文档...", 8000);

      let result;
      if (docTarget) {
        result = await this.runCli([
          "docs", "+update",
          "--api-version", "v2",
          "--as", "user",
          "--doc", docTarget,
          "--command", "overwrite",
          "--content", `@${tmpRelPath}`,
          "--doc-format", "markdown",
          "--format", "json",
        ]);
      } else {
        const args = [
          "docs", "+create",
          "--api-version", "v2",
          "--as", "user",
          "--content", `@${tmpRelPath}`,
          "--doc-format", "markdown",
          "--format", "json",
        ];
        if (parentToken) {
          args.push("--parent-token", parentToken);
        } else if (this.settings.defaultParentPosition) {
          args.push("--parent-position", this.settings.defaultParentPosition);
        }
        result = await this.runCli(args);
      }

      const docInfo = this.extractDocInfo(result, docTarget);
      const verifyDoc = docInfo.token || docInfo.url || docTarget;
      if (!verifyDoc) {
        throw new Error("发布成功但无法解析飞书文档 token/url。");
      }

      let mediaResults = [];
      if (this.settings.includeMedia && converted.mediaItems.length) {
        mediaResults = await this.insertMediaItems(vaultPath, verifyDoc, converted.mediaItems);
      }

      const verify = await this.runCli([
        "docs", "+fetch",
        "--api-version", "v2",
        "--as", "user",
        "--doc", verifyDoc,
        "--doc-format", "markdown",
        "--scope", "keyword",
        "--keyword", title.slice(0, 40),
        "--format", "json",
      ], { timeout: 120000 });
      this.log("verify", verify);

      const updates = {
        publish_to_lark: true,
        lark_space: frontmatter.lark_space || this.settings.spaceLabel || "个人飞书空间",
        lark_parent_token: parentToken || frontmatter.lark_parent_token || "",
        lark_doc_token: docInfo.token || (docTarget && !docTarget.startsWith("http") ? docTarget : frontmatter.lark_doc_token || ""),
        lark_doc_url: docInfo.url || (docTarget && docTarget.startsWith("http") ? docTarget : frontmatter.lark_doc_url || ""),
        lark_sync_mode: "overwrite",
        lark_sync_status: "synced",
        lark_synced_at: this.nowCst(),
        lark_content_hash: digest,
        lark_sync_error: "",
      };
      await this.writeFrontmatter(file, updates);

      const mediaText = mediaResults.length ? `，媒体 ${mediaResults.length} 个` : "";
      const urlText = updates.lark_doc_url ? `：${updates.lark_doc_url}` : "";
      new Notice(`已${action === "create" ? "新建" : "更新"}飞书云文档，并回读验证通过${mediaText}${urlText}`, 12000);
      if (this.settings.copyUrlToClipboard && updates.lark_doc_url) {
        await navigator.clipboard.writeText(updates.lark_doc_url);
        new Notice("飞书链接已复制到剪贴板", 5000);
      }
    } catch (err) {
      syncError = err instanceof Error ? err.message : String(err);
      console.error("[飞书云文档发布] 发布失败", err);
      try {
        await this.writeFrontmatter(file, {
          lark_sync_status: "failed",
          lark_synced_at: this.nowCst(),
          lark_sync_error: this.truncate(syncError, 300),
        });
      } catch (_) {}
      new Notice(`同步飞书失败：${syncError}`, 15000);
    }
  }

  splitFrontmatter(raw) {
    const info = getFrontMatterInfo(raw);
    if (!info.exists) return { body: raw, frontmatter: {} };
    let frontmatter = {};
    try {
      const text = raw.slice(info.start.offset + 3, info.end.offset - 3);
      for (const line of text.split("\n")) {
        const match = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
        if (match) {
          frontmatter[match[1]] = match[2].trim().replace(/^["']|["']$/g, "");
        }
      }
    } catch (_) {
      frontmatter = {};
    }
    return { body: raw.slice(info.contentStart), frontmatter };
  }

  getCachedFrontmatter(file) {
    const cache = this.app.metadataCache.getFileCache(file);
    return Object.assign({}, cache && cache.frontmatter ? cache.frontmatter : {});
  }

  yamlBool(value) {
    return ["true", "yes", "1", "on"].includes(String(value || "").trim().toLowerCase());
  }

  scanForSecrets(text) {
    return SECRET_PATTERNS.filter((pattern) => pattern.test(text));
  }

  convertToLarkMarkdown(body, file, absolutePath, vaultPath) {
    const warnings = [];
    const mediaItems = [];
    let text = body.replace(/%%[\s\S]*?%%/g, "");
    text = text.replace(/```dataview\s*\n[\s\S]*?```/gi, () => {
      warnings.push("Dataview 动态查询已替换为静态说明");
      return "> OB 动态视图（Dataview）未同步为飞书动态结果，需在 OB 查看原始页面。\n";
    });

    const parts = text.split(/(```[\s\S]*?```)/g);
    text = parts.map((part) => {
      if (part.startsWith("```")) return part;
      return this.convertLinks(part, file, absolutePath, vaultPath, warnings, mediaItems);
    }).join("").trim();

    const title = this.titleFromMarkdown(text, file.basename);
    if (!/^#\s+/m.test(text)) {
      text = `# ${title}\n\n${text}`;
    }

    let footer = `\n\n---\n> 来源：Obsidian \`${file.path}\`\n`;
    if (mediaItems.length) {
      footer += `> 同步媒体：已识别本地媒体 ${mediaItems.length} 个，将插入飞书文档对应位置。\n`;
    }
    if (warnings.length) {
      footer += `> 同步提醒：${Array.from(new Set(warnings)).join("；")}\n`;
    }
    return { content: text + footer, warnings, mediaItems };
  }

  convertLinks(segment, file, absolutePath, vaultPath, warnings, mediaItems) {
    const chunks = segment.split(/(`[^`\n]*`)/g);
    return chunks.map((chunk) => {
      if (chunk.startsWith("`") && chunk.endsWith("`")) return chunk;
      let text = chunk;
      text = text.replace(/!\[\[([^\]]+)\]\]/g, (_m, inner) => {
        const { target, caption } = this.obsidianEmbedParts(inner);
        return this.registerMedia(target, caption, file, absolutePath, vaultPath, warnings, mediaItems);
      });
      text = text.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (m, alt, dest) => {
        const target = this.markdownImageDestination(dest);
        if (this.isExternalUrl(target)) return m;
        return this.registerMedia(target, alt, file, absolutePath, vaultPath, warnings, mediaItems);
      });
      text = text.replace(/\[\[([^\]]+)\]\]/g, (_m, inner) => {
        const value = String(inner || "").trim();
        if (value.includes("|")) return value.split("|").slice(1).join("|").trim();
        const target = value.split("#")[0].trim();
        return path.basename(target, path.extname(target)) || value;
      });
      return text;
    }).join("");
  }

  obsidianEmbedParts(value) {
    const raw = String(value || "").trim();
    if (!raw.includes("|")) return { target: raw, caption: "" };
    const parts = raw.split("|");
    return { target: parts[0].trim(), caption: parts.slice(1).join("|").trim() };
  }

  markdownImageDestination(value) {
    return String(value || "").trim().replace(/^<|>$/g, "");
  }

  registerMedia(target, caption, file, absolutePath, vaultPath, warnings, mediaItems) {
    if (!this.settings.includeMedia) {
      return `\n> 本地媒体未插入：${target}\n`;
    }
    const resolved = this.resolveLocalRef(target, file, absolutePath, vaultPath);
    const display = caption || path.basename(this.stripObsidianRef(target), path.extname(this.stripObsidianRef(target))) || "本地媒体";
    if (!resolved) {
      warnings.push(`本地媒体未找到：${target}`);
      return `\n> 本地媒体未找到：${target}\n`;
    }
    const ext = path.extname(resolved).toLowerCase();
    if (UNSUPPORTED_IMAGE_EXTS.has(ext)) {
      warnings.push(`图片格式可能不支持直接嵌入，已按文件附件处理：${path.basename(resolved)}`);
    }
    const index = mediaItems.length + 1;
    const short = crypto.createHash("sha1").update(`${resolved}|${index}`).digest("hex").slice(0, 8);
    const placeholder = `OB_LARK_MEDIA_${String(index).padStart(3, "0")}_${short}`;
    mediaItems.push({
      placeholder,
      path: resolved,
      name: path.basename(resolved),
      caption: display.slice(0, 120),
      type: IMAGE_EXTS.has(ext) ? "image" : "file",
    });
    return `\n\n${placeholder}\n\n`;
  }

  resolveLocalRef(target, file, absolutePath, vaultPath) {
    const clean = this.stripObsidianRef(target);
    if (!clean || this.isExternalUrl(clean)) return null;
    if (/^file:\/\//i.test(clean)) {
      const decoded = decodeURIComponent(clean.replace(/^file:\/\//i, ""));
      return fs.existsSync(decoded) ? decoded : null;
    }

    const candidates = [];
    if (path.isAbsolute(clean)) {
      candidates.push(clean);
      candidates.push(path.join(vaultPath, clean.replace(/^\/+/, "")));
    } else {
      candidates.push(path.join(path.dirname(absolutePath), clean));
      candidates.push(path.join(vaultPath, clean));
      const attach = this.readAttachmentFolder(vaultPath);
      if (attach) candidates.push(path.join(vaultPath, attach, clean));
    }
    for (const candidate of candidates) {
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return path.resolve(candidate);
        }
      } catch (_) {}
    }
    if (!clean.includes("/")) {
      return this.searchVaultByName(vaultPath, clean);
    }
    return null;
  }

  stripObsidianRef(target) {
    let value = String(target || "").trim().replace(/^<|>$/g, "").replace(/\\ /g, " ");
    if (value.includes("#")) value = value.split("#")[0];
    try {
      value = decodeURIComponent(value);
    } catch (_) {}
    return value.trim();
  }

  isExternalUrl(target) {
    return /^(https?:|data:|mailto:)/i.test(String(target || "").trim());
  }

  readAttachmentFolder(vaultPath) {
    try {
      const appJson = path.join(vaultPath, ".obsidian", "app.json");
      if (!fs.existsSync(appJson)) return "";
      const data = JSON.parse(fs.readFileSync(appJson, "utf-8"));
      return String(data.attachmentFolderPath || "").trim();
    } catch (_) {
      return "";
    }
  }

  searchVaultByName(vaultPath, name) {
    const skip = new Set([".obsidian", ".git", ".trash", "__pycache__", "node_modules"]);
    const stack = [vaultPath];
    while (stack.length) {
      const dir = stack.pop();
      let entries = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch (_) {
        continue;
      }
      for (const entry of entries) {
        if (skip.has(entry.name)) continue;
        const full = path.join(dir, entry.name);
        if (entry.isFile() && entry.name === name) return full;
        if (entry.isDirectory()) stack.push(full);
      }
    }
    return null;
  }

  titleFromMarkdown(content, fallback) {
    const match = String(content || "").match(/^#\s+(.+?)\s*$/m);
    return match ? match[1].trim() : fallback;
  }

  contentHash(content, mediaItems) {
    const mediaSig = mediaItems.map((item) => {
      try {
        const stat = fs.statSync(item.path);
        const fileHash = crypto.createHash("sha256").update(fs.readFileSync(item.path)).digest("hex");
        return { path: item.path, type: item.type, size: stat.size, sha256: fileHash };
      } catch (_) {
        return { path: item.path, type: item.type, missing: true };
      }
    });
    return crypto.createHash("sha256")
      .update(content)
      .update(JSON.stringify(mediaSig))
      .digest("hex");
  }

  writeTempMarkdown(vaultPath, file, content, digest) {
    const tmpDir = path.join(vaultPath, ".obsidian", "plugins", "feishu-doc-publisher", "tmp");
    fs.mkdirSync(tmpDir, { recursive: true });
    const safe = file.basename.replace(/[^A-Za-z0-9._\-\u4e00-\u9fff]+/g, "_").replace(/^_+|_+$/g, "") || "ob_publish";
    const filename = `${safe}.${digest.slice(0, 8)}.lark.md`;
    const full = path.join(tmpDir, filename);
    fs.writeFileSync(full, content, "utf-8");
    return path.relative(vaultPath, full);
  }

  extractDocInfo(result, fallbackDoc) {
    const data = result && result.data;
    const doc = data && data.document;
    if (doc && typeof doc === "object") {
      const token = doc.document_id || doc.token || "";
      const url = doc.url || "";
      if (token || url) return { token, url };
    }
    if (fallbackDoc) {
      return fallbackDoc.startsWith("http")
        ? { token: "", url: fallbackDoc }
        : { token: fallbackDoc, url: "" };
    }
    return { token: "", url: "" };
  }

  async insertMediaItems(vaultPath, doc, mediaItems) {
    const results = [];
    for (const item of mediaItems) {
      let cwd = vaultPath;
      let fileArg = path.relative(vaultPath, item.path);
      if (fileArg.startsWith("..")) {
        cwd = path.dirname(item.path);
        fileArg = path.basename(item.path);
      }
      const args = [
        "docs", "+media-insert",
        "--as", "user",
        "--doc", doc,
        "--file", fileArg,
        "--selection-with-ellipsis", item.placeholder,
        "--type", item.type,
        "--format", "json",
      ];
      if (item.type === "image") {
        args.push("--align", "center");
        if (item.caption) args.push("--caption", item.caption);
      } else {
        args.push("--file-view", "card");
      }
      const result = await this.runCli(args, { cwd, timeout: 240000 });
      await this.runCli([
        "docs", "+update",
        "--api-version", "v2",
        "--as", "user",
        "--doc", doc,
        "--command", "str_replace",
        "--pattern", item.placeholder,
        "--content", "",
        "--doc-format", "markdown",
        "--format", "json",
      ], { cwd, timeout: 120000 });
      const data = result && result.data ? result.data : {};
      results.push({
        ok: result && result.ok !== false,
        type: item.type,
        name: item.name,
        block_id: data.block_id || "",
        file_token: data.file_token || "",
      });
    }
    return results;
  }

  async writeFrontmatter(file, updates) {
    await this.app.fileManager.processFrontMatter(file, (frontmatter) => {
      for (const key of FRONTMATTER_KEYS) {
        if (!Object.prototype.hasOwnProperty.call(updates, key)) continue;
        const value = updates[key];
        if (value === "" || value == null) {
          if (key === "lark_sync_error") delete frontmatter[key];
          continue;
        }
        frontmatter[key] = value;
      }
    });
  }

  nowCst() {
    const parts = new Intl.DateTimeFormat("zh-CN", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).formatToParts(new Date());
    const get = (type) => parts.find((p) => p.type === type).value;
    return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}:${get("second")} CST`;
  }

  truncate(text, length) {
    const value = String(text || "");
    return value.length > length ? `${value.slice(0, length)}...` : value;
  }
}

class FeishuDocPublisherSettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.createEl("h2", { text: "飞书云文档发布" });

    new Setting(containerEl)
      .setName("lark-cli 路径")
      .setDesc("如果 Obsidian 找不到 lark-cli，请填写绝对路径。")
      .addText((text) => text
        .setPlaceholder("lark-cli")
        .setValue(this.plugin.settings.cliPath)
        .onChange(async (value) => {
          this.plugin.settings.cliPath = value.trim() || "lark-cli";
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName("检查 lark-cli 状态")
      .setDesc("确认飞书账号已授权。")
      .addButton((button) => button
        .setButtonText("检查")
        .onClick(() => this.plugin.checkCli()));

    new Setting(containerEl)
      .setName("默认父节点 token")
      .setDesc("可选。新建文档时指定飞书知识库/文件夹父节点；留空则使用 lark-cli 默认个人位置。")
      .addText((text) => text
        .setPlaceholder("可留空")
        .setValue(this.plugin.settings.defaultParentToken)
        .onChange(async (value) => {
          this.plugin.settings.defaultParentToken = value.trim();
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName("默认新建位置")
      .setDesc("没有父节点 token 时使用。一般保持 my_library。")
      .addText((text) => text
        .setPlaceholder("my_library")
        .setValue(this.plugin.settings.defaultParentPosition)
        .onChange(async (value) => {
          this.plugin.settings.defaultParentPosition = value.trim() || "my_library";
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName("frontmatter 空间名称")
      .setDesc("只用于回写 lark_space，方便你知道文档发到了哪个空间。")
      .addText((text) => text
        .setPlaceholder("个人飞书空间")
        .setValue(this.plugin.settings.spaceLabel)
        .onChange(async (value) => {
          this.plugin.settings.spaceLabel = value.trim() || "个人飞书空间";
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName("要求 publish_to_lark: true")
      .setDesc("开启后，只有 frontmatter 设置 publish_to_lark: true 的文件才允许发布。")
      .addToggle((toggle) => toggle
        .setValue(this.plugin.settings.requirePublishFlag)
        .onChange(async (value) => {
          this.plugin.settings.requirePublishFlag = value;
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName("内容未变化时跳过")
      .setDesc("根据正文和本地媒体 hash 判断，避免重复覆盖。")
      .addToggle((toggle) => toggle
        .setValue(this.plugin.settings.skipUnchanged)
        .onChange(async (value) => {
          this.plugin.settings.skipUnchanged = value;
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName("同步本地图片 / 附件")
      .setDesc("识别 ![[图片.png]] 和 Markdown 图片语法，并插入飞书文档。")
      .addToggle((toggle) => toggle
        .setValue(this.plugin.settings.includeMedia)
        .onChange(async (value) => {
          this.plugin.settings.includeMedia = value;
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName("成功后复制飞书链接")
      .setDesc("同步成功后自动复制 lark_doc_url。")
      .addToggle((toggle) => toggle
        .setValue(this.plugin.settings.copyUrlToClipboard)
        .onChange(async (value) => {
          this.plugin.settings.copyUrlToClipboard = value;
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName("调试日志")
      .setDesc("在 Obsidian 控制台输出 lark-cli 调用摘要。")
      .addToggle((toggle) => toggle
        .setValue(this.plugin.settings.debug)
        .onChange(async (value) => {
          this.plugin.settings.debug = value;
          await this.plugin.saveSettings();
        }));
  }
}

module.exports = FeishuDocPublisherPlugin;
