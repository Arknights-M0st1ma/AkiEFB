# AkiEFB interface

- Avoid unnecessary secondary labels and descriptions. Let the layout do the explaining.
- New and revised pages must follow the theme resolved by AkiEFB. Use the shared `--bg`, `--panel`, `--line`, `--text` and `--muted` tokens for the page and its controls. Use the active theme's accent and raised-surface tokens where appropriate.
- Support Original mode, including flights with no airline theme attributes. Keep operating states such as playback, queues and errors on the shared semantic colors.
- For changes affecting the UI or themes, verify the affected pages in Original mode and in airline day and night modes. Use the production theme binding for visual previews.
- Every release that changes how users interact with AkiEFB must include a What’s new tour. Update `highlights` in `public/update-tour.js` with the changed controls and short action-oriented instructions. Verify the highlight positions, direct actions, dismissal and replay in all three themes. For releases with no interaction changes, clear the list to avoid repeating old tips.
