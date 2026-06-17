PDF Coordinate Alignment Fix
============================

This update fixes generated PDF map reports where pipeline lines appeared shifted away from the OpenStreetMap base layer.

Main change:
- During PDF generation, the map base tiles are captured first.
- Leaflet vector panes are hidden during capture to avoid html2canvas/Leaflet transform mismatch.
- Pipeline lines, markers, and labels are then redrawn directly onto the PDF canvas using Leaflet latLngToContainerPoint projection.

This keeps pipeline coordinates aligned with the visible base map in the generated PDF.

Preserved:
- Live map behavior remains unchanged.
- Current font sizes remain unchanged.
- Subline labels remain bold.
- No duplicate CSS was added.
