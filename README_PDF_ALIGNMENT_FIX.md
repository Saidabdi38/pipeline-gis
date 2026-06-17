PDF map export alignment fix

Changes made:
- Disabled Leaflet zoom/fade animations for stable PDF capture.
- PDF export now waits for map sizing, tile loading, line rendering, and label rendering before html2canvas capture.
- PDF map uses non-animated fitBounds/setView and invalidates Leaflet size before capture.
- Existing label sizes and bold styling are preserved.
- No duplicate CSS was added.
