# Typst Doc Comments

Write math and markup in doc comments with [Typst](https://typst.app), and see it rendered on hover.

![Hover over a Rust function, showing its doc comment with rendered formulas](images/hover.png)

- **Rendered on hover**, over the snippet itself or any use of the documented symbol. In Rust and Python, the images appear right in the normal hover; in other languages, in a section below or above it.
- **Any programming language** with line comments, block comments or docstrings.
- **Completion, parameter hints and highlighting** inside comments, with the Tinymist extension.

![Suggestions for math symbols inside a doc comment](images/suggest.png)

## Getting started

1. Install the [Typst CLI](https://typst.app/open-source/) and restart VS Code. If `typst` is not on your PATH, set `typstDocComments.typstPath`.
2. Optionally, install [Tinymist](https://marketplace.visualstudio.com/items?itemName=myriad-dreamin.tinymist) for completion and highlighting.
3. Write `` `$x^2$` `` in a doc comment and hover over it.

## Syntax

````rust
/// Area of a circle, `$ A = pi r^2 $`.
///
/// ```typst_render
/// *Any* Typst markup, such as display math:
/// $ A = integral_0^r 2 pi rho dif rho $
/// ```
````

| Syntax | Content |
| --- | --- |
| ```` ```typst_render ```` | Any Typst markup |
| `` `$ ... $` `` | Inline math, always in backticks |

Other fences, including ```` ```typst ````, stay source code.

Every line of a fenced block must start with the same comment prefix as its opening line. Blank lines may omit trailing spaces.

Text, and strokes that Typst would draw in black, such as lines, tables and the outlines of unfilled shapes, take the color of the editor's text, so that they stay visible in dark themes. Colors you choose yourself are kept. A stroke given only as a thickness, such as `stroke: 2pt`, is black; write `stroke: 2pt + text.fill` inside `#context` to follow the theme.

## Suggestions and highlighting

With the [Tinymist](https://marketplace.visualstudio.com/items?itemName=myriad-dreamin.tinymist) extension installed, ```` ```typst_render ```` blocks get completion, parameter hints and documentation on hover. Definitions from the preamble are included. The code and inline math are also highlighted, using Tinymist's grammar and the colors of your theme. Text in blocks has the normal text color of themes that color embedded code, such as VS Code's own themes; the comment markers keep the comment's color.

Highlighting has to be registered for each language and covers about 60 common ones, see `injectTo` in `package.json`.

Language servers that color comments themselves hide this highlighting. For rust-analyzer, the extension therefore changes the default of `rust-analyzer.semanticHighlighting.comments.enable` to `false`; if you set it to `true` yourself, your value wins.

Suggestions open after characters such as `#`, `(` or `.` and at the second letter of a word; Ctrl+Space opens them anywhere. The block must already have its closing fence. Inline math has no suggestions.

This uses the server that comes with Tinymist, in a process of its own that starts when you open a file with such a block and is ready after a few seconds. Of Tinymist's settings, only `tinymist.serverPath` in the user settings applies.

## Language notes

- **Rust:** Always give fences a language. rustdoc treats unmarked fences as doctests.
- **Python:** Use raw docstrings (`r"""..."""`), because Typst uses `\`. Inline math in docstrings is shown when hovering over the symbol, not over the docstring itself.

## Settings

| Setting | Default | |
| --- | --- | --- |
| `typstDocComments.typstPath` | `typst` | Typst executable. Cannot be set by a workspace. |
| `typstDocComments.preamble` | empty | Code placed before every snippet, such as shared `#let` definitions |
| `typstDocComments.textSize` | `11` | Text size in points |
| `typstDocComments.excludeLanguages` | `["markdown", "typst"]` | Languages without Typst hovers |
| `typstDocComments.fontFamily` | empty | Font of text, as a list like `Arial, Noto Sans`. Empty for the font of VS Code's hovers. Code uses `editor.fontFamily`, math Typst's math font. A font set in the preamble wins |
| `typstDocComments.background` | `auto` | `opaque`: images have the background of your theme, so that they stay readable on other backgrounds. `auto` does so while you host a Live Share session. `transparent`: never |
| `typstDocComments.rendering` | `automatic` | `manual`: hovers show the documentation as written, with a link to render it. User settings only. |

## Manual rendering

By default, hovering renders snippets with the Typst CLI, which downloads packages from Typst Universe on first use, and Tinymist starts for files with `typst_render` blocks. To decide yourself when Typst runs, for example on a metered connection, set `typstDocComments.rendering` to `manual` in your user settings. Hovers then show the documentation as written and images rendered before, with a "Render Typst" link; the command "Render Typst at Cursor" does the same. Tinymist is not started, so there are no suggestions in Typst blocks. Workspace Trust applies as before.

## Live Share

In a Live Share session, install the extension and the Typst CLI on the host. Guests then see the host's hovers, including the images; their own copy of the extension stays inactive, because the shared files are not local to them.

- The images are rendered in the host's theme. While the host shares a session, every image brings the host's background, so that guests with another theme can read it. `typstDocComments.background` set to `transparent` turns this off.
- While the host shares a session, images are embedded in hovers up to the size VS Code allows, since guests cannot load files on the host. Guests see the Typst source in place of larger images, such as a 24 × 24 matrix.
- Live Share passes hovers to guests without HTML. While the host shares a session, formulas within a line are therefore plain images, whose lowest part sits on the baseline, as before Typst 0.11.

## Commands

| Command | |
| --- | --- |
| Typst Doc Comments: Render Typst at Cursor | Renders the snippet or the documentation under the cursor and shows the hover. Rendering may download packages. |
| Typst Doc Comments: Clear Image Cache | Deletes rendered images. Small images are kept in memory and written to disk only when a hover has no room for them; files older than a week are deleted at startup. |

## Limitations

- Snippets cannot read project files. They can import packages from Typst Universe, which the CLI downloads on first use.
- A snippet must fit on one page: `#pagebreak()` is an error.
- In Rust (rust-analyzer) and Python (Pylance), the images appear within the language server's own hover. VS Code offers no general way to do this, so in other languages the rendered comment is a separate section next to the original one. The same happens if an update of those extensions breaks the integration.
- `cargo doc`, Sphinx and JSDoc output show the Typst source.
- The rendered comment is treated as Markdown. Tags such as `@param` and reStructuredText are shown as written.
- Hovers are not available in untrusted or virtual workspaces.
- Rust's `#[doc = "..."]` is not supported when hovering over the attribute itself.

## Development

The extension is written in TypeScript and compiled to `out/` with `tsc`. It has no runtime dependencies.

```sh
npm install               # installs TypeScript and the type definitions
npm run watch             # compiles on every change; `npm run compile` once
npm test                  # unit tests; TYPST_PATH overrides the CLI, TINYMIST_PATH enables the server tests
npm run test:integration  # in a real VS Code; set VSCODE_PATH, see test/integration/run.ts
npm run package           # creates the .vsix
```

Tests that concern no particular language are in `test/core`. Each language has a folder in `test/languages` with its doc comment styles, and some with tests in VS Code (`integration.ts`) and the files they use (`fixture/`). To support another language, add a folder with a `<language>.test.ts` that calls `testSamples` from `test/languages/helpers.ts`.

### Releasing

1. Add a section such as `## 0.7.0` to `CHANGELOG.md` and commit it.
2. Run `npm version minor` (or `patch`), which raises the version, commits it and creates the tag.
3. Run `git push --follow-tags`.

GitHub Actions then runs the tests, publishes the extension to the Marketplace and creates a GitHub release. It signs in through a trusted publishing policy of the Marketplace publisher for `release.yml`, so there is no token to renew.

## License

[MIT](LICENSE). This project is not affiliated with Typst or Tinymist.
