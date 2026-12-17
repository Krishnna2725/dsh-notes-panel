import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = path.dirname(fileURLToPath(import.meta.url))
const src = path.join(root, 'src')
const lib = path.join(root, 'lib')
const pkg = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'))

await fs.mkdir(lib, { recursive: true })

// Host half: plain ESM, copied as-is. `index.js` imports `./service.js`.
const hostFiles = (await fs.readdir(src)).filter((name) => /^[a-z0-9-]+\.js$/i.test(name))
for (const file of hostFiles) {
  await fs.copyFile(path.join(src, file), path.join(lib, file))
}

// Client half: bundle React/JSX/TipTap/Fabric/Mermaid into one classic script
// evaluated by DSH's `__ModuleLoader__`. The DSH platform modules stay external
// and come from the `require` handed to the factory.
const jsxRuntimeShim = {
  name: 'dsh-jsx-runtime-shim',
  setup(b) {
    b.onResolve({ filter: /^react\/jsx-runtime$/ }, () => ({ path: 'react/jsx-runtime', namespace: 'dsh-jsx-shim' }))
    b.onLoad({ filter: /.*/, namespace: 'dsh-jsx-shim' }, () => ({
      loader: 'js',
      contents: `
        const React = require('react');
        export const Fragment = React.Fragment;
        export function jsx(type, props, key) {
          return key === undefined ? React.createElement(type, props) : React.createElement(type, Object.assign({}, props, { key }));
        }
        export const jsxs = jsx;
        export const jsxDEV = jsx;
      `,
    }))
  },
}

const result = await build({
  entryPoints: [path.join(src, 'client', 'index.jsx')],
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'browser',
  target: ['chrome110'],
  jsx: 'automatic',
  loader: { '.css': 'text' },
  external: [
    'react',
    'react-dom',
    'react-dom/client',
    '@deepseek-ai/dsh-client-ui-primitives',
    '@deepseek-ai/dsh-client-ui-slots',
    '@deepseek-ai/dsh-client-ui-sidebar-right',
    '@deepseek-ai/dsh-client-ui-input-trigger',
  ],
  define: {
    'process.env.NODE_ENV': '"production"',
  },
  plugins: [jsxRuntimeShim],
  logLevel: 'warning',
  legalComments: 'none',
  treeShaking: true,
  minify: false,
})

const code = result.outputFiles[0].text
if (/^\s*export\s/m.test(code)) {
  throw new Error('client bundle still contains top-level export syntax')
}
const wrapped = `window.__ModuleLoader__.load({
  id: ${JSON.stringify(pkg.name)},
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
${code
  .split('\n')
  .map((line) => `    ${line}`)
  .join('\n')}
    return module.exports;
  }
});
`
await fs.writeFile(path.join(lib, 'client.js'), wrapped, 'utf8')
const kb = Math.round(Buffer.byteLength(wrapped) / 1024)
console.log(`built ${pkg.name} -> lib/index.js, lib/service.js, lib/client.js (${kb} KB, ${hostFiles.length} host file(s))`)
