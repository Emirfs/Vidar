# How does the preview pane show a page like an emulator?

The pane beside a chat used to draw the page at the pane's own width. The pane is usually narrower than
860 px, so an app with a phone layout below that width (Vidar itself) showed its phone layout: one tab, a
folded sidebar, "not the real app".

Now the width choice names a device (`previewDevice` in `apps/desktop/src/previewPins.ts`): Desktop is the
desktop app's window, 1280 × 800; Tablet 768 × 1024; Phone 390 × 844. The page lays out at exactly that
viewport, so it picks the layout it would pick on that device. `fitDevice` adds the device's frame (a title
bar with Windows' caption buttons for Desktop, a bezel for Tablet and Phone, `DEVICE_CHROME`) and finds one
scale that fits the whole device on the stage, never above 100 %. `DeviceFrame` in `PreviewPane.tsx` draws it
with a CSS `transform: scale()`; the caption under it says the viewport and the scale. A pane opens on Desktop
unless the conversation chose another width; Full width still fills the pane without a frame.

Pins and pictures keep working because the frame is the same `iframe`: `scaleRef` holds the scale, and
`pictureOf` multiplies the page's coordinates by it before cropping the window's picture. A width the agent
tries (`ui_viewport`, `ui_responsive`) takes the nearest device's frame and height.

What still differs from the installed app: the page in the frame runs in a browser frame, not in the Tauri
shell, so the shell's own features (native window buttons, files dropped from Explorer, torn-off tabs) are
not there, and it starts with that origin's browser storage, not the installed app's.
