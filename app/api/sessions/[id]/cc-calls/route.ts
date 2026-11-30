import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { extensionUiTheme } from "@/lib/extension-ui-theme";
import { resolveSessionPath } from "@/lib/session-reader";

async function installedManifest() {
  const root = getAgentDir();
  const settings = JSON.parse(await readFile(resolve(root, "settings.json"), "utf8").catch(() => "{}"));
  // Only an explicitly installed global local package can supply this adapter.
  for (const source of settings.packages ?? []) {
    if (typeof source !== "string" || !/^(?:\.{1,2}[\\/]|\/|[A-Za-z]:[\\/])/.test(source)) continue;
    const manifest = resolve(root, source, "package.json");
    const raw = await readFile(manifest, "utf8").catch(() => null);
    if (raw && JSON.parse(raw).name === "pi-desktop-ccstyle") {
      return manifest;
    }
  }
  return null;
}

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const manifest = await installedManifest();
    if (!manifest) return new Response(null, { status: 204 });
    const query = new URL(req.url).searchParams;
    if (query.get("enabled") === "1") return Response.json(true, { headers: { "Cache-Control": "no-store" } });
    const renderer = process.getBuiltinModule("node:module").createRequire(manifest)("./desktop.cjs");
    const { id: session } = await params;
    if (query.has("summary")) {
      const file = await resolveSessionPath(session);
      return Response.json(file ? await renderer.summary?.(file, query.get("summary"), query.get("anchor")) ?? null : null,
        { headers: { "Cache-Control": "no-store" } });
    }
    const options = { session, callId: query.get("call"), expanded: query.get("expanded") === "1",
      width: Math.max(24, Math.min(180, Number(query.get("width")) || 80)), theme: extensionUiTheme() };
    const live = renderer.renderLive?.(options);
    if (live) return Response.json(live, { headers: { "Cache-Control": "no-store", "X-Pi-Call-Live": "1" } });
    const file = await resolveSessionPath(session);
    if (!file) return Response.json(null);
    const lines = await renderer.render({ ...options, file });
    return Response.json(lines, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json(null, { status: 503 });
  }
}
