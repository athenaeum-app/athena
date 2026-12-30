# Trying the Athena roadmap bundle

These checks work with a disposable Library. On a shared server, changing
the release channel affects everyone. Only the host operator can enable the
controller. Read [release channels and recovery](release-channels.md) before
enabling it and [the approval process](release-process.md) before publishing.

## Organize a Library

1. Create two Archives and a few Moments. Edit a Moment, choose the other
   Archive and save. Check the Archive on the Moment after a refresh. If the
   Feed is filtered to the original Archive, the moved Moment leaves that view.
2. Put the same Tag on Moments in different Archives. Right-click or long-press
   the Tag or use its edit control. Check the affected count, rename it and
   change its colour. Its existing associations follow the new name.
3. In the Feed, choose **Select**. Click several Moments or Shift-click a
   range on desktop. On a phone, tap the Moments in the selection list.
   Choose **Edit Tags** to add or remove Tags. Read-only Moments are skipped.
   **Undo** reverses the changed associations for the last operation.
4. In desktop grid view, drag a Tag onto a Moment. Dropping on a selected
   Moment applies the Tag to the editable selection. A single operation
   accepts up to 20,000 Moment and Tag pairs.
5. Search or filter by Tag, choose **Select all results**, then **Add to Canvas**.
   Pick a recent Canvas or name a new one. All results include matching
   Moments beyond the loaded Feed page.

## Follow relationships

Open a Moment in the Focused reader and use the Connections icon. **Referenced
in** links back to the sources, down to the node when the source is a Canvas.
**References** lists outgoing destinations. Connections are also available
from Projects, Documents, Cards, Todo lists, Tasks, the Agenda and Canvas.

Use **Explore in Canvas** to follow links in either direction. Select another
item and expand it, hide a branch, then save the visible items to a new or
existing Canvas. Chat sources open at the message. They stay out of saved
graphs because chat messages have no Embed kind.

## Work inside Canvas

- Use **Add reference** to search all eight Embed kinds. In a Text node,
  type `[[` to search or narrow it with a prefix such as `[[doc:`. Paste
  a complete Athena Embed on the surface to create a Reference node.
- Convert a Text node to a Moment or a sticky to a Task from its node menu.
  Check that the new Reference node retains the original connections.
- Click a connection and change its label, direction, colour or line style.
  Watch the preview as you edit. Save to keep the changes or close to discard.
- Choose **Frame** beside the mini-map button. Name the Frame, check the
  nodes to include and choose **Group**. Nodes already selected on the
  Canvas start checked. Click the arrow beside the Frame name to collapse
  or expand it in your current view. To separate the nodes, select the
  Frame name, open **Frame** again and choose **Ungroup**.
- Try the mini-map, search and Grid, Hierarchy or Radial layout. Layout
  changes update positions on the shared Canvas.
- Export SVG, PNG or PDF from Canvas tools. Exports include collapsed
  content, use titles for references and render PDF as a single image page.

A channel change keeps the same Library. Software rollback keeps current
data when compatible. Full recovery replaces it with the displayed recovery
point and preserves the displaced Library for manual salvage.
