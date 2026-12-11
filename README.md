<p align="center">
  <img src="public/assets/brand/codecraft-logo.svg" alt="CodeCraft" width="400">
</p>

<h1 align="center">CodeCraft · Guarnição</h1>

<p align="center"><strong>A strategy-game map for managing your T3 Code agents.</strong></p>

<p align="center"><strong>English</strong> · <a href="README.pt-BR.md">Português (Brasil)</a></p>

Each project becomes a building. Each conversation becomes a hero. The map shows who's working, who's done, and who needs your attention. Open a conversation, reply to an agent, or start a mission without leaving CodeCraft.

CodeCraft runs on your computer. It's a companion interface: **T3 Code is still the server that runs the agents**. The app interface is currently in Brazilian Portuguese.

<p align="center">
  <img src="docs/screenshots/map.png" alt="CodeCraft strategy map in demo mode" width="100%">
</p>

- [Install on Windows](#install-on-windows)
- [Try the demo](#demo-without-t3-code)
- [Run without the T3 Code window](#run-without-the-t3-code-window)
- [Development](#development)

## What you can do

| Feature | What it does |
| --- | --- |
| **Map and Board** | See projects as buildings and group missions by status. On the map, `!` means attention is needed, fire means a failure, and gold marks a completed mission. |
| **Missions and conversations** | Start tasks, send messages and attachments, answer questions, and read conversation history. Use a Git worktree to isolate changes. |
| **A/B Arena** | Give two or three models the same task on separate branches and compare their results before picking a winner. |
| **Squads and Sentinels** | Organize missions into stages and schedule recurring project checks. |
| **Forge and code review** | Run scripts defined by the project, follow their logs, and review changed files, pull requests, and CI status. |
| **Docs, tasks, and Obsidian** | Browse project documentation and optionally connect a local Obsidian vault. |

| Board (Kanban) | A/B Arena |
| :---: | :---: |
| ![CodeCraft Kanban board](docs/screenshots/board.png) | ![CodeCraft A/B Arena](docs/screenshots/arena.png) |

## Install on Windows

**Requirements:** [Git](https://git-scm.com/downloads), [Node.js 24](https://nodejs.org/) with npm, and **Tiny Swords (Free Pack)**. To work with agents, also install [T3 Code for Windows](https://github.com/pingdotgg/t3code/blob/main/docs/user/install.md#desktop-app). Launch it once to set up the `t3` CLI and enable the provider you want to use. Headless operation was tested with T3 Code **0.1.15**.

1. Clone CodeCraft in PowerShell:

   ```powershell
   git clone https://github.com/lordaeternus/CodeCraft.git
   cd CodeCraft
   npm ci
   ```

2. Download **Tiny Swords (Free Pack)** from the [Tiny Swords page](https://pixelfrog-assets.itch.io/tiny-swords). Extract the ZIP so that `Buildings`, `Terrain`, and `Units` are inside this folder in your CodeCraft checkout:

   ```text
   assets-src/tiny-swords-free-pack/Tiny Swords (Free Pack)/
   ```

   The art isn't bundled because its license doesn't allow redistribution. The launcher prepares the assets on first run. You can also generate them manually with `npm run assets`.

3. With the T3 Code server running, double-click `Guarnicao.cmd`. The launcher builds the interface when needed and opens CodeCraft at `http://127.0.0.1:4317`. To stop CodeCraft, close the terminal window opened by the launcher.

### Run without the T3 Code window

Close the T3 Code desktop app before switching modes, then choose **one** option:

| Option | PowerShell command | What it does |
| --- | --- | --- |
| Quick test | `t3 serve --host 127.0.0.1` | Starts the server without opening the app or a browser. Keep this terminal open. |
| Daily use | `t3 service install` | Installs and starts the server as a background service. No terminal window is required. |

Then open `Guarnicao.cmd` as usual. On Windows, the service runs while you're signed in and accepts only local connections by default. Use `t3 service status` to check it, or `t3 service uninstall` to remove the service without deleting projects or conversations. See the [T3 Code background service docs](https://github.com/pingdotgg/t3code/blob/main/docs/user/background-service.md).

## Demo without T3 Code

Install the dependencies and prepare the art as described above. Start `Guarnicao.cmd` locally, then open one of these local URLs in your browser (they only work while CodeCraft is running on your computer). Demo actions use sample data: they don't send messages to agents or change your projects.

| Screen | Local URL |
| --- | --- |
| **Map** | `http://127.0.0.1:4317/?demo=1` |
| **Board** | `http://127.0.0.1:4317/?demo=1&view=board` |
| **Arena** | `http://127.0.0.1:4317/?demo=1&arena=1` |
| **Hero role animations** | `http://127.0.0.1:4317/?demo=1&heroMotion=1` |
| **Map with 156 heroes** | `http://127.0.0.1:4317/?demo=1&stress=1` |
| **Parchment theme** | `http://127.0.0.1:4317/?demo=1&theme=parchment` |

**Shortcuts:** `Ctrl+K` opens search and quick actions, `Ctrl+D` opens the decision queue, `Alt+V` switches views, and `Esc` closes the current panel. Type `/` in a conversation to see available commands.

## Local data and limitations

- CodeCraft listens only on `127.0.0.1`. Don't expose it to the internet or your network through a proxy or tunnel.
- Settings, local state, and the token that CodeCraft uses to talk to T3 Code are stored in `data/`, outside Git. CodeCraft doesn't ask for provider API keys: configure credentials in T3 Code or with the provider directly.
- The Obsidian connector is optional. Some features in the GitHub panel require an authenticated `gh` CLI on your computer.
- Approve tool permission requests in the T3 Code interface. The **Abrir no T3 Code** (Open in T3 Code) button opens the installed desktop app.

## Development

Phaser renders the map, React and TypeScript power the panels, and Node.js runs the local server. CodeCraft talks to T3 Code through its local API, official CLI, and WebSocket.

```powershell
npm run assets     # Required before running the full test suite
npm run dev        # Starts the server and UI with live reload
npm run typecheck  # Checks TypeScript types
npm test           # Runs the Vitest suite
npm run build      # Builds the UI into dist/
npm start          # Serves the built UI at 127.0.0.1:4317
```

With `npm run dev`, open the UI at `http://127.0.0.1:5173`. When reporting an issue, use demo data or synthetic fixtures. Don't attach tokens, private logs, or real conversations to a public issue.

## Credits and licenses

- **Map art:** [Tiny Swords](https://pixelfrog-assets.itch.io/tiny-swords) by Pixel Frog. Download it from the official page; the pack isn't redistributed with CodeCraft.
- **Characters:** [Universal LPC Spritesheet Character Generator](https://github.com/LiberatedPixelCup/Universal-LPC-Spritesheet-Character-Generator). See the [authors and licenses for each layer](public/assets/races/CREDITS.md).
- **Props and branding:** [hero prop credits](public/assets/hero-props/CREDITS.md) and [logo credits](public/assets/brand/CREDITS.md).

The CodeCraft source code is released under the [MIT License](LICENSE). The art credited above keeps its own licenses and is not covered by the MIT License.
