import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { DefaultPackageManager, getAgentDir, SettingsManager, type PackageSource } from "@earendil-works/pi-coding-agent";
import { extensionUiThemeForSurface } from "@/lib/extension-ui-theme";
import { resolveSessionPath } from "@/lib/session-reader";

const noStore = { "Cache-Control": "no-store" };

function readSettingsFile(file: string) {
  return readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
}

async function installedManifest() {
  const root = getAgentDir();
  const rawSettings = await readSettingsFile(resolve(root, "settings.json"));
  const settings = JSON.parse(rawSettings?.replace(/^\uFEFF/, "").trim() || "{}") as { packages?: PackageSource[] };
  // Only an explicitly installed global local package can supply this adapter.
  for (const entry of settings.packages ?? []) {
    const source = typeof entry === "string" ? entry : entry?.source;
    if (typeof source !== "string" || !/^(?:\.{1,2}[\\/]|\/|[A-Za-z]:[\\/])/.test(source)) continue;
    if (typeof entry === "object" && (entry.extensions?.length === 0 || (entry.autoload === false && !entry.extensions))) continue;
    const manifest = resolve(root, source, "package.json");
    const raw = await readSettingsFile(manifest);
    if (!raw) continue;
    let name: unknown;
    try { name = JSON.parse(raw.replace(/^\uFEFF/, ""))?.name; } catch { continue; }
    if (name !== "pi-desktop-ccstyle") continue;
    if (typeof entry === "object" && entry.extensions) {
      const packageRoot = resolve(root, source);
      const manager = new DefaultPackageManager({ cwd: root, agentDir: root, settingsManager: SettingsManager.inMemory({ packages: [entry] }) });
      const paths = await manager.resolve(async () => "skip");
      if (!paths.extensions.some(resource => resource.enabled && resource.metadata.packageRoot === packageRoot)) continue;
    }
    return manifest;
  }
  return null;
}

function loadRenderer(manifest: string) {
  const renderer = process.getBuiltinModule("node:module").createRequire(manifest)("./desktop.cjs");
  if (typeof renderer?.render !== "function") throw new Error("ccstyle renderer is unavailable");
  return renderer;
}

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const manifest = await installedManifest();
    if (!manifest) return new Response(null, { status: 204, headers: noStore });
    const query = new URL(req.url).searchParams;
    if (query.get("enabled") === "1") {
      let rendererReady = true;
      let styleConfig: { mode?: string; enableAgentSummary?: boolean; enableWorkingMessage?: boolean } | undefined;
      try {
        styleConfig = loadRenderer(manifest).config?.();
      } catch {
        rendererReady = false;
      }
      if (styleConfig?.mode === "off") return new Response(null, { status: 204, headers: noStore });
      return Response.json({
        enabled: true,
        rendererReady,
        styleMode: styleConfig?.mode === "compact" ? "compact" : "on",
        enableAgentSummary: styleConfig?.enableAgentSummary !== false,
        enableWorkingMessage: styleConfig?.enableWorkingMessage !== false,
      }, { headers: noStore });
    }
    const renderer = loadRenderer(manifest);
    const { id: session } = await params;
    if (query.has("summary")) {
      const file = await resolveSessionPath(session);
      return Response.json(file ? await renderer.summary?.(file, query.get("summary"), query.get("anchor")) ?? null : null,
        { headers: noStore });
    }
    const options = { session, callId: query.get("call"), expanded: query.get("expanded") === "1",
      width: Math.max(24, Math.min(180, Number(query.get("width")) || 80)), theme: extensionUiThemeForSurface(query.get("bg"), query.get("fg")) };
    const live = renderer.renderLive?.(options);
    if (live) return Response.json(live, { headers: { ...noStore, "X-Pi-Call-Live": "1" } });
    const file = await resolveSessionPath(session);
    if (!file) return Response.json(null, { headers: noStore });
    const lines = await renderer.render({ ...options, file });
    return Response.json(lines, { headers: noStore });
  } catch {
    return Response.json(null, { status: 503, headers: noStore });
  }
}
