import { cleanTemp } from "../tempGc.mjs";
import { Router as Router4 } from "express";
import fs from "fs";
import path20 from "path";

function createProjectsRouter(ctx) {
  const router = Router4();
  router.get("/api/batch/state", (_req, res) => {
    try {
      const state = ctx.projectStore.loadBatchState();
      res.json({ ok: true, state });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post("/api/batch/state", (req, res) => {
    try {
      let body = req.body;
      if (typeof body === "string") {
        body = JSON.parse(body);
      }
      const saved = ctx.projectStore.saveBatchState(body || {});
      res.json({ ok: true, savedAt: saved.savedAt, count: saved.batchQueue.length });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.get("/api/batch/project/:projectId", (req, res) => {
    try {
      const projectId = String(req.params.projectId || "").trim();
      const project = ctx.projectStore.loadBatchProject(projectId);
      if (!project) {
        return res.status(404).json({ ok: false, error: "Kh\xF4ng t\xECm th\u1EA5y d\u1EF1 \xE1n batch." });
      }
      return res.json({ ok: true, project });
    } catch (err) {
      return res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post("/api/batch/project/:projectId", (req, res) => {
    try {
      const projectId = String(req.params.projectId || "").trim();
      let body = req.body;
      if (typeof body === "string") {
        body = JSON.parse(body);
      }
      const project = body?.project || body;
      if (!projectId || !project || typeof project !== "object") {
        return res.status(400).json({ ok: false, error: "Thi\u1EBFu d\u1EEF li\u1EC7u d\u1EF1 \xE1n batch." });
      }
      const saved = ctx.projectStore.saveBatchProject(projectId, project);
      return res.json({ ok: true, filePath: saved.filePath, savedAt: saved.savedAt });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.delete("/api/batch/project/:projectId", (req, res) => {
    try {
      const projectId = String(req.params.projectId || "").trim();
      const removed = ctx.projectStore.deleteBatchProject(projectId);
      return res.json({ ok: true, removed });
    } catch (err) {
      return res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post("/api/batch/cleanup-temp", (req, res) => {
    try {
      const projectIds = Array.isArray(req.body?.projectIds) ? req.body.projectIds : [];
      let removedProjects = 0;
      for (const pid of projectIds) {
        if (ctx.projectStore.deleteBatchProject(String(pid || "").trim())) {
          removedProjects += 1;
        }
      }
      const gcResult = cleanTemp({
        tempDir: ctx.tempDir,
        projectsDir: ctx.projectStore.projectsDir,
        includeRecentOrphans: true,
        activeSessionIds: ctx.collectActiveSessionIds(),
        activeRootFiles: ctx.collectActiveRootFiles()
      });
      return res.json({
        ok: gcResult.ok !== false,
        removedProjects,
        deletedSessions: gcResult.deletedSessions?.length || 0,
        deletedFiles: gcResult.deletedFiles || 0,
        freedBytes: gcResult.freedBytes || 0,
        abortedReason: gcResult.abortedReason || null
      });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.get("/api/projects/workspace", (_req, res) => {
    try {
      const workspace = ctx.projectStore.loadWorkspace();
      res.json({ ok: true, workspace });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post("/api/projects/workspace", (req, res) => {
    try {
      let body = req.body;
      if (typeof body === "string") {
        body = JSON.parse(body);
      }
      const saved = ctx.projectStore.saveWorkspace(body || {}, ctx.tempDir);
      res.json({ ok: true, savedAt: saved.savedAt, count: saved.projects.length });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.get("/api/projects/isolation-state", (_req, res) => {
    try {
      const state = ctx.projectStore.library.loadIsolationState();
      return res.json({ ok: true, ...state });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post("/api/projects/isolation-state", (req, res) => {
    try {
      let body = req.body;
      if (typeof body === "string") body = JSON.parse(body);
      const saved = ctx.projectStore.library.saveIsolationState(body?.byProject || {});
      return res.json({ ok: true, updatedAt: saved.updatedAt });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.get("/api/projects/library", (req, res) => {
    try {
      const ws = ctx.projectStore.loadWorkspace();
      const wsProjects = Array.isArray(ws?.projects) ? ws.projects : [];
      const rawOpen = String(req.query?.openIds || "").trim();
      const openProjectIds = rawOpen
        ? rawOpen.split(",").map((s) => s.trim()).filter(Boolean)
        : wsProjects.map((p) => p.id);
      const projects = ctx.projectStore.library.listProjects({
        tempDir: ctx.tempDir,
        workspaceProjects: wsProjects,
        openProjectIds
      });
      const totalTempBytes = projects.reduce((sum, p) => sum + (Number(p.tempBytes) || 0), 0);
      return res.json({ ok: true, count: projects.length, totalTempBytes, projects });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post("/api/projects/library/save", (req, res) => {
    try {
      let body = req.body;
      if (typeof body === "string") body = JSON.parse(body);
      const project = body?.project;
      const isolatedSettings = body?.isolatedSettings || null;
      if (!project || typeof project !== "object") {
        return res.status(400).json({ ok: false, error: "Thiếu dữ liệu dự án cần lưu." });
      }
      const saved = ctx.projectStore.library.saveProject(project, isolatedSettings, ctx.tempDir);
      return res.json({ ok: true, filePath: saved.filePath, entry: saved.entry });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.get("/api/projects/library/:projectId", (req, res) => {
    try {
      const projectId = String(req.params.projectId || "").trim();
      const loaded = ctx.projectStore.library.loadProject(projectId);
      if (!loaded?.project) {
        return res.status(404).json({ ok: false, error: "Không tìm thấy dự án trong thư viện." });
      }
      return res.json({ ok: true, project: loaded.project, isolatedSettings: loaded.isolatedSettings });
    } catch (err) {
      return res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post("/api/projects/library/:projectId/rename", (req, res) => {
    try {
      const projectId = String(req.params.projectId || "").trim();
      const name = String(req.body?.name || "").trim();
      const saved = ctx.projectStore.library.renameProject(projectId, name);
      return res.json({ ok: true, entry: saved.entry });
    } catch (err) {
      return res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post("/api/projects/library/:projectId/duplicate", (req, res) => {
    try {
      const projectId = String(req.params.projectId || "").trim();
      const name = String(req.body?.name || "").trim();
      const dup = ctx.projectStore.library.duplicateProject(projectId, name, ctx.tempDir);
      return res.json({ ok: true, project: dup.project, isolatedSettings: dup.isolatedSettings, entry: dup.entry });
    } catch (err) {
      return res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.delete("/api/projects/library/:projectId", (req, res) => {
    try {
      const projectId = String(req.params.projectId || "").trim();
      const purgeTemp = String(req.query?.purgeTemp || req.body?.purgeTemp || "") === "1" || req.body?.purgeTemp === true;
      const removeFromWorkspace = String(req.query?.removeFromWorkspace || req.body?.removeFromWorkspace || "1") !== "0";
      if (removeFromWorkspace) {
        ctx.projectStore.removeProjectFromWorkspaceFile(projectId);
      }
      const result = ctx.projectStore.library.deleteProject(projectId, {
        tempDir: ctx.tempDir,
        purgeTemp,
        activeSessionIds: ctx.collectActiveSessionIds(),
        activeRootFiles: ctx.collectActiveRootFiles()
      });
      return res.json(result);
    } catch (err) {
      return res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post("/api/projects/save-file", (req, res) => {
    try {
      const filePath = String(req.body?.filePath || "").trim();
      const project = req.body?.project;
      if (!filePath || !project) {
        return res.status(400).json({ ok: false, error: "Thi\u1EBFu \u0111\u01B0\u1EDDng d\u1EABn ho\u1EB7c d\u1EEF li\u1EC7u d\u1EF1 \xE1n." });
      }
      if (ctx.licenseGuard) {
        const gate = ctx.licenseGuard.evaluateOutputGate({
          action: "save_project",
          project,
          subtitleStyle: project?.subtitleStyle || null
        });
        if (!ctx.licenseGuard.enforceOutputGate(res, gate)) return;
      }
      ctx.projectStore.saveSingleProjectFile(filePath, project);
      return res.json({ ok: true, filePath });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post("/api/projects/load-file", (req, res) => {
    try {
      const filePath = String(req.body?.filePath || "").trim();
      const project = ctx.projectStore.loadSingleProjectFile(filePath);
      return res.json({ ok: true, project });
    } catch (err) {
      return res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  const introPresetsFile = path20.join(ctx.projectStore.projectsDir, "intro_card_presets.json");
  const readIntroPresetsSafe = () => {
    try {
      if (!fs.existsSync(introPresetsFile)) return [];
      const parsed = JSON.parse(fs.readFileSync(introPresetsFile, "utf8"));
      return Array.isArray(parsed) ? parsed : Array.isArray(parsed?.presets) ? parsed.presets : [];
    } catch {
      return [];
    }
  };
  const writeIntroPresetsSafe = (list) => {
    fs.mkdirSync(path20.dirname(introPresetsFile), { recursive: true });
    const tmpFile = `${introPresetsFile}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmpFile, JSON.stringify({ version: 1, updatedAt: Date.now(), presets: list }, null, 2), "utf8");
    fs.renameSync(tmpFile, introPresetsFile);
  };
  router.get("/api/intro-presets", (_req, res) => {
    try {
      return res.json({ ok: true, presets: readIntroPresetsSafe() });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post("/api/intro-presets", (req, res) => {
    try {
      const name = String(req.body?.name || "").trim();
      const config = req.body?.config && typeof req.body.config === "object" ? req.body.config : null;
      if (!name || !config) {
        return res.status(400).json({ ok: false, error: "Thiếu tên hoặc cấu hình mẫu tiêu đề." });
      }
      const id = String(req.body?.id || "").trim() || `intro_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const list = readIntroPresetsSafe();
      const entry = { id, name, savedAt: Date.now(), config };
      const idx = list.findIndex((p) => p && p.id === id);
      if (idx >= 0) list[idx] = entry;
      else list.unshift(entry);
      writeIntroPresetsSafe(list);
      return res.json({ ok: true, preset: entry, presets: list });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.delete("/api/intro-presets/:id", (req, res) => {
    try {
      const id = String(req.params.id || "").trim();
      const list = readIntroPresetsSafe().filter((p) => p && p.id !== id);
      writeIntroPresetsSafe(list);
      return res.json({ ok: true, presets: list });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.get("/api/templates/config", (_req, res) => {
    try {
      const config = ctx.templateStore.getConfig();
      const templates = ctx.templateStore.listTemplates(config.templatesDir);
      return res.json({ ok: true, config, templates });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.get("/api/templates/list", (req, res) => {
    try {
      const dir = typeof req.query.dir === "string" && req.query.dir.trim() ? req.query.dir.trim() : void 0;
      const templatesDir = dir || ctx.templateStore.getTemplatesDir();
      const templates = ctx.templateStore.listTemplates(templatesDir);
      return res.json({ ok: true, templatesDir, templates });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post("/api/templates/set-dir", (req, res) => {
    try {
      const dirPath = String(req.body?.dirPath || "").trim();
      const config = ctx.templateStore.setTemplatesDir(dirPath);
      const templates = ctx.templateStore.listTemplates(config.templatesDir);
      return res.json({ ok: true, config, templates });
    } catch (err) {
      return res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post("/api/templates/save-file", (req, res) => {
    try {
      const filePath = String(req.body?.filePath || "").trim();
      const templatePayload = req.body?.template;
      if (!filePath || !templatePayload) {
        return res.status(400).json({ ok: false, error: "Thi\u1EBFu \u0111\u01B0\u1EDDng d\u1EABn ho\u1EB7c d\u1EEF li\u1EC7u m\u1EABu." });
      }
      const saved = ctx.templateStore.saveTemplateFile(filePath, templatePayload);
      const config = ctx.templateStore.getConfig();
      const templates = ctx.templateStore.listTemplates(config.templatesDir);
      return res.json({ ok: true, filePath: saved.filePath, template: saved.template, config, templates });
    } catch (err) {
      return res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post("/api/templates/save-to-library", (req, res) => {
    try {
      const name = String(req.body?.name || "").trim();
      const templatePayload = req.body?.template;
      const targetDir = typeof req.body?.dirPath === "string" ? req.body.dirPath : void 0;
      if (!name || !templatePayload) {
        return res.status(400).json({ ok: false, error: "Thi\u1EBFu t\xEAn m\u1EABu ho\u1EB7c d\u1EEF li\u1EC7u c\u1EA5u h\xECnh." });
      }
      const saved = ctx.templateStore.saveTemplateToLibrary(name, templatePayload, targetDir);
      const config = ctx.templateStore.getConfig();
      const templates = ctx.templateStore.listTemplates(config.templatesDir);
      return res.json({ ok: true, filePath: saved.filePath, template: saved.template, config, templates });
    } catch (err) {
      return res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post("/api/templates/load-file", (req, res) => {
    try {
      const filePath = String(req.body?.filePath || "").trim();
      const loaded = ctx.templateStore.loadTemplateFile(filePath);
      const config = ctx.templateStore.getConfig();
      return res.json({ ok: true, filePath: loaded.filePath, template: loaded.template, config });
    } catch (err) {
      return res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post("/api/templates/delete-file", (req, res) => {
    try {
      const filePath = String(req.body?.filePath || "").trim();
      ctx.templateStore.deleteTemplateFile(filePath);
      const config = ctx.templateStore.getConfig();
      const templates = ctx.templateStore.listTemplates(config.templatesDir);
      return res.json({ ok: true, config, templates });
    } catch (err) {
      const status = Number.isInteger(err?.statusCode) ? err.statusCode : 400;
      return res.status(status).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post("/api/templates/default", (req, res) => {
    try {
      const templatePayload = req.body?.template;
      if (!templatePayload) {
        return res.status(400).json({ ok: false, error: "Thi\u1EBFu d\u1EEF li\u1EC7u m\u1EABu m\u1EB7c \u0111\u1ECBnh." });
      }
      const config = ctx.templateStore.saveDefaultTemplate(templatePayload);
      return res.json({ ok: true, config });
    } catch (err) {
      return res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.delete("/api/templates/default", (_req, res) => {
    try {
      const config = ctx.templateStore.resetDefaultTemplate();
      return res.json({ ok: true, config });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.delete("/api/templates/recent", (_req, res) => {
    try {
      const config = ctx.templateStore.clearRecentTemplates();
      return res.json({ ok: true, config });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  return router;
}

export {
  createProjectsRouter
};
