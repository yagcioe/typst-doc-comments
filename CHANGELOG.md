# Changelog

## Unreleased

- The output channel "Typst Doc Comments" logs the Typst version, invalid settings, Tinymist and errors; with the log level Debug, also every rendered snippet and its time. The command "Show Output" opens it.
- If the Typst CLI is not found, a message offers to install it, to set its path or to show the output, once per window.
- If Tinymist is not installed, opening a file with a Typst fence offers to show its page in the Extensions view, until you choose "Don't Show Again".

## 0.7.0

- Live Share: while you host a session, images are embedded in hovers up to the size VS Code allows, since guests cannot load files on the host (#2). Larger images show their Typst source to guests. Formulas within a line are plain Markdown images while you host, since Live Share forwards hovers to guests without their HTML.
- Images are about half as large, with short ids and the common glyph color set once, so that more of them fit in a hover.
- Highlighting: text in content within math, such as `$#[word]$` or `$#text(red)[word]$`, has the normal text color instead of the color of math variables.
- Text within formulas, such as `$"if" x$` or `$#[word]$`, has the font of the text around it. Variables, numbers and operators such as `sin` keep the math font.
- `typst_render` blocks are cropped to what they draw, so they line up with the text around them, without the margin that kept descenders and accents from being cut.
- Formulas within a line of text sit on its baseline. Before, the lowest part of the image, such as a subscript, sat there, which raised the formula. Hovers now allow HTML for this; text that looks like a tag, such as `Vec<T>`, still shows as text. Needs Typst 0.11 or later.
- Rendered text uses VS Code's fonts instead of Typst's serif font: text the font of hovers (Segoe UI on Windows, SF Pro or Helvetica Neue on macOS, Ubuntu or Noto Sans on Linux), code `editor.fontFamily`. Math keeps Typst's math font. `typstDocComments.fontFamily` chooses another font for text.
- Plain text in `typst_render` blocks has the normal text color instead of the comment's or string's color. The comment prefix and the fence keep the comment's color.
- An open hover closes when the color theme changes, so that no images in the old colors stay on screen. The next hover is rendered in the new colors.
- Manual rendering: with `typstDocComments.rendering` set to `manual`, Typst and Tinymist run only when you click "Render Typst" in a hover or run "Render Typst at Cursor" (#9).
- The README describes Live Share (#1). Images are rendered in the host's theme, so guests should use a theme of the same kind (#3).
- Default strokes of lines, tables and unfilled shapes take the text color, so they are visible in dark themes (#4).
- At most a few Typst processes run at once, and compiles for cancelled hovers are dropped (#7).
- Small images are no longer written to disk. The command "Clear Image Cache" deletes rendered images (#8).
- Images have their Typst source as alt text, shown where an image cannot be loaded (#2).
- Settings of the wrong type are replaced by a safe value with a warning, instead of breaking hovers (#10).
- Typst examples inside other code blocks are no longer rendered when hovering over them (#5).
- If Tinymist rejects its initialization, the extension stops it and tries again later instead of sending further requests (#11).
- Inline math is shown on hover in block comments whose lines start without a marker (#6), such as `/* ... */` without stars, Haskell's `{- ... -}` and Lua's `--[[ ... ]]`.
- Fences after Doxygen prefixes such as Fortran's `!>` and C++'s `///<` are recognized when hovering over them.

## 0.6.1

- New icon.

## 0.6.0

First public release.

- Renders ```` ```typst_render ```` blocks and inline math (`` `$...$` ``) from doc comments in hovers.
- Shows the images within the hovers of rust-analyzer and Pylance, and in a section of their own for other languages.
- With Tinymist: completion, parameter hints, documentation and syntax highlighting in comments.
