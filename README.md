# Margio

English | [简体中文](README.zh-CN.md)

Read local books in the Codex sidebar while your tasks run.

## Features

- Import PDF, EPUB, TXT, and Markdown files; search, sort, and remove books. Your library, reading settings, and progress are saved locally.
- Read PDFs in single-page or continuous-scroll mode, turn pages with the left and right arrow keys, zoom, and use a night color scheme. Adjust font size and reading width for text.
- Use tables of contents, in-book search, bookmarks, highlights, notes, focus mode, and ask Codex about selected text. Task notifications depend on host support and hook trust and may not be available in every environment.
- Follow the theme and language provided by Codex. The interface supports English and Chinese; if the host does not provide a language, Margio uses the runtime language. Other languages fall back to English.

Unencrypted EPUB 2 and EPUB 3 are supported. DRM-protected books are not supported. Some scanned PDFs or unusual layouts may not display as expected. The PDF night color scheme may change image colors.

## Requirements

- Codex desktop with local plugin and sidebar MCP App support.
- Node.js 22.13 or later, available on the `PATH` used by Codex when it starts the plugin.
- pnpm 10.33.0 to build from source. The repository includes a built `dist`, so project dependencies are not required at runtime.

The `PATH` used by Codex when launched from the graphical interface may differ from your terminal's `PATH`. If the plugin does not start, check that Codex can find Node, then quit and restart Codex.

## Install and start reading

### 1. Check your environment

Open Terminal on macOS and run:

```sh
node --version
codex --version
```

Install or upgrade Node.js if the first command is missing or reports a version below 22.13. If the second command is missing, install the Codex CLI. Reopen Terminal and check again after installation.

### 2. Install the plugin

Download and extract this repository. In Terminal, type `cd ` (including the space), drag the extracted Margio folder into the window, and press Enter. From the project folder, run:

```sh
codex plugin marketplace add .
codex plugin add codex-reader@margio
```

Quit Codex completely and reopen it after installation.

### 3. Open your library

1. Open a conversation in Codex and click the sidebar button in the upper-right corner.
2. In the sidebar's new tab, click **···** next to **New**, then select **Margio**. The entry point may vary between Codex versions.
3. Click **Add books** and select local PDF, EPUB, TXT, or Markdown files. Once the import finishes, select a book from your library to start reading.
4. Reopen the book from your library to continue from your saved position. Whether the sidebar tab stays open across conversations is controlled by Codex.

### 4. Adjust your reading experience

Click **Settings** while reading to change the background, reading mode, or reading width. For text, you can also adjust the font size. PDF controls at the bottom let you turn pages and zoom; the left and right arrow keys also turn pages. Use your mouse wheel or trackpad for continuous scrolling.

### Troubleshooting

- **Margio is missing from the sidebar menu:** Check that both installation commands completed successfully, quit and reopen Codex, and check the sidebar's new tab menu again.
- **The plugin does not open:** Check your Node version and the `PATH` available to Codex. A working `node` command in Terminal does not necessarily mean the graphical application can find it.
- **A book fails to import:** Check that the file uses a supported format and is not damaged. Password-protected PDFs are not currently supported.
- **Your library is missing on another computer:** Reading data stays on your device and does not sync automatically. See the backup information below.

## Local data

Margio stores imported book copies, the library index, preferences, and PDF reading positions in `~/.codex/reader-progress/`. Removing a book deletes Margio's local copy, but not your original file; the PDF's saved page position, bookmarks, highlights, and notes are retained for a matching reimport. Back up this directory as needed. Uninstalling the plugin should not be treated as deleting this data.

The app's UI resource declares no additional network domains. Book selection and storage use the local plugin process; refer to the host's documentation for Codex's own network behavior and privacy settings.

## Development and checks

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm check
node scripts/collect-notices.mjs
```

`pnpm check` uses a temporary data directory to check MCP startup, book import and removal, settings, and reading progress restoration without touching an existing library. It does not cover every Codex desktop interaction. Regenerate and review the third-party notices when dependencies or bundles change.

## License

Project code is licensed under the [MIT License](LICENSE). Bundled third-party components and PDF.js resources are subject to their own licenses; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and the [PDF.js resource notices](plugins/codex-reader/dist/licenses/).
