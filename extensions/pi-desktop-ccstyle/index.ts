import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { matchesKey, truncateToWidth } from "@earendil-works/pi-tui";
import { observeCalls } from "./live.ts";
import { collectCalls, draw } from "./renderer.ts";

export default function (pi: ExtensionAPI) {
  observeCalls(pi);
  pi.registerCommand("cc-calls", {
    description: "Browse the current branch's tool calls in ccstyle",
    handler: async (_args, ctx) => {
      const calls = [...collectCalls(ctx.sessionManager.getBranch()).values()];
      if (!calls.length) return ctx.ui.notify("This branch has no tool calls.", "info");
      await ctx.ui.custom<void>((tui, theme, _keys, done) => {
        let index = calls.length - 1;
        let expanded = false;
        return {
          render(width: number) {
            const hint = `Tool calls  ${index + 1}/${calls.length}   ← → browse   Enter details   Esc close`;
            return [truncateToWidth(hint, width), "", ...draw(calls[index], theme, ctx.cwd, width, expanded).map(line => line.replace("click to show more", "Enter for details"))];
          },
          invalidate() {},
          handleInput(key: string) {
            if (matchesKey(key, "escape") || matchesKey(key, "ctrl+c")) return done();
            if (matchesKey(key, "enter") || key === " ") expanded = !expanded;
            else if (matchesKey(key, "left") || matchesKey(key, "right")) {
              index = Math.max(0, Math.min(calls.length - 1, index + (matchesKey(key, "right") ? 1 : -1)));
              expanded = false;
            } else return;
            tui.requestRender();
          },
        };
      });
    },
  });
}
