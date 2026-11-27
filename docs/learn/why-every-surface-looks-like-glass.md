# Why does every surface look like glass?

cockpit's look comes from layers that sit on top of each other. Behind everything is a soft colour field:
three blurred lights tinted by the palette's signal colour (`body, .shell` in
`apps/desktop/src/styles.css`). Panes, the message box, tabs and menus are frosted glass on top of it.
They are translucent and blurred (`backdrop-filter`), with a light edge along the top.

That only works if no page paints a solid block of its own. A dark board column or notebook list on a
glass pane looks like a hole. So the stylesheet decides once what each surface is made of, in
**Materials** (right after the palettes):

- The palettes define opaque **paper** colours: `--paper`, `--paper-ground`, `--paper-raised`,
  `--paper-active`, `--paper-rule`, and the paper colours of the status pills.
- Every rule paints with the **material tokens** made from them. Nothing outside the Materials block uses a
  paper colour or a raw colour as a surface:
  - `--surface` is a sheet of glass.
  - `--raised` and `--active` are a tint of the text colour, for hover and selection. They never turn into
    a dark block.
  - `--ground` is an inset well.
  - `--rule` and the pill backgrounds are translucent too.
- What floats over content uses `--float` together with `--float-blur`: menus, pickers, popovers, dialogs,
  the command palette, sticky bars. Text underneath never shows through. They are listed in one rule, so a
  new floating element is added there and nowhere else.
- Printing swaps the material tokens back to paper (`#print-root`).

Changing a material therefore changes every page at once: board, notebook, Git, settings and dialogs.
Windows' "reduce transparency" setting (`prefers-reduced-transparency`) turns the glass back into plain
surfaces.
