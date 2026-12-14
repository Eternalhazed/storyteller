# Android reader fonts

The Android font picker and native Readium registration share
`reading-font-catalog.json`. Bundled faces and their unmodified OFL notices are
under `reading-fonts/`. The existing OpenDyslexic faces are copied to APK
`assets/fonts/` by Expo's font plugin; their existing license is also included.

- Charis: SIL release 7.000, https://github.com/silnrsi/font-charis/releases/tag/v7.000.
- The other new faces: https://github.com/google/fonts/tree/97b86ff6f36da243cc5de16185f9e82eebec2970/ofl.
  Paths match the catalog subdirectories. Variable files were renamed on disk to
  simplify Android paths; the font bytes and internal names were not modified.
- Lexend supplies only upright, so the reader can synthesize italic. Other listed
  families contain real italic and bold faces or variable weight ranges.

For a device smoke test, open a reflowable EPUB with italic and bold text, go
to reading settings, select Source Serif 4, then scroll the picker to Public
Sans and select it. On return, confirm the page changes, benefits persist after
the next chapter and reopening, and the prior reading position is retained.
Repeat in airplane mode to confirm the fonts work offline. The Android release
workflow checks every declared face and license in the signed APK.
