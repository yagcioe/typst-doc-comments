# Changelog

## Unreleased

- Inline math is shown on hover in block comments whose lines start without a marker, such as `/* ... */` without stars, Haskell's `{- ... -}` and Lua's `--[[ ... ]]`.
- Fences after Doxygen prefixes such as Fortran's `!>` and C++'s `///<` are recognized when hovering over them.

## 0.6.1

- New icon.

## 0.6.0

First public release.

- Renders ```` ```typst_render ```` blocks and inline math (`` `$...$` ``) from doc comments in hovers.
- Shows the images within the hovers of rust-analyzer and Pylance, and in a section of their own for other languages.
- With Tinymist: completion, parameter hints, documentation and syntax highlighting in comments.
