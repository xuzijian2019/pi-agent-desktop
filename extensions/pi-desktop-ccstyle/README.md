# Pi Desktop ccstyle

One Pi package offers two ways to read a tool call. Both call the renderer shipped by `pi-cc-extensions@1.0.27` and are tested against Desktop's Pi SDK 1.10.0. The integration uses the CLI's internal renderer factory, so check collapsed and expanded output before changing that dependency.

## Install

From the standalone checkout or the fork’s `extensions/pi-desktop-ccstyle` directory, run `npm ci`, then `pi install "$PWD"` using the same agent directory as Desktop. Restart Desktop. To remove the package, run `pi remove "$PWD"` and restart. The current inline adapter recognizes a globally installed local path, so clone `github.com/xuzijian2019/pi-desktop-ccstyle` (private) and install that checkout. The package is not on npm.

- **Stock Desktop**. Send `/cc-calls` in a project session. The panel starts at the latest tool call in the current branch. Left and Right move between calls, Enter toggles details, and Escape closes the panel.
- **Desktop with the inline adapter**. Running and completed text calls appear in the main chat using the same renderer. Live cards refresh twice a second and can show shell output or the status of nested Code Mode calls. Click a call to expand it. Desktop keeps its built-in view while arguments are being prepared and for image results, subagent navigation and saved-file actions. Removing the package restores the host view after a page reload.

In inline mode, adjacent ordinary tools share a “Multiple Tools” tree. A single call, an edit, a write or a patch has its own row. The end of a completed turn shows the CLI's count wording, duration and local completion time. Native sessions use the saved agent-summary when available; other sessions reconstruct counts from the same branch, including recorded nested calls. Running turns have no completion footer.

The inline adapter lives on `personal/ccstyle-inline` in the Desktop fork, which bundles this repository under `extensions/pi-desktop-ccstyle` with `git subtree`. It resolves the session file through Desktop and asks this package for rendered lines at the current width. The package indexes only the most recently requested file in memory and invalidates that index when the file changes. It never writes display data into sessions. For large histories the first render still reads the entire file. The panel reads the branch directly from the running Pi session. A Code Mode result includes the child call records and a combined script output.

Run `npm test` to check rendering, isolation from unrelated entries and cache refresh after a new result.
