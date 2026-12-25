import { fileURLToPath } from 'node:url';

// The handoff includes a self-contained, read-only copy of the UI baseline.
process.env.YZ_UI_ROOT ||= fileURLToPath(new URL('../reference-ui', import.meta.url));
