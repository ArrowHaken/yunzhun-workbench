import { readFileSync } from 'node:fs';

const read = file => readFileSync(new URL(file, import.meta.url), 'utf8');
const common = read('common.css');
const embedded = read('embedded.css');
const icons = JSON.parse(read('icons.json'));
const license = read('LICENSE-lucide');
const groups = { contracts: 'staff', review: 'lab', photos: 'lab', grid: 'tables', ledger: 'tables', outsource: 'tables' };
const assets = new Map();

// Inline the small, page-specific icon set. No new asset routes or gateway paths.
function load(group) {
  const files = group === 'sales' ? ['orders', 'sales'] : [group];
  const css = [common, ...files.map(file => read(`${file}.css`)), embedded].join('\n');
  const js = files.map(file => `(() => {\n${read(`${file}.js`)}\n})();`).join('\n');
  const paths = Object.fromEntries(Object.entries(icons).filter(([name]) => js.includes(`'${name}'`)));
  const head = `<style data-yz-ui>${css}</style>` +
    `<script data-yz-ui>if (window !== window.top) document.documentElement.classList.add('yz-embedded');</script>`;
  const body = `<script data-yz-ui>/* Lucide icons: ${license} */
  (function () {
    const paths = ${JSON.stringify(paths)};
    function yzIcon(name) {
      if (!Object.hasOwn(paths, name)) return '';
      return '<svg class="yz-icon lucide lucide-' + name + '" aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round">' + paths[name] + '</svg>';
    }
    ${js}
  })();</script>`;
  return { head, body };
}

// Work only on completed HTML templates. Keep the original scripts, links and forms intact.
export function present(view, html) {
  const group = groups[view] || view;
  if (!assets.has(group)) assets.set(group, load(group));
  const { head, body } = assets.get(group);
  return html.replace(/<html\b/i, tag => `${tag} data-yz-view="${view}"`)
    .replace(/<\/head>/i, tag => head + tag)
    .replace(/<\/body>\s*<\/html>\s*$/i, end => body + end);
}
