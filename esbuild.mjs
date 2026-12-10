import * as path from 'node:path';
import * as esbuild from 'esbuild';

const watch = process.argv.includes('--watch');
const common = { bundle: true, platform: 'node', format: 'cjs', target: 'node18', sourcemap: true, logLevel: 'info' };

// The Monaco icon font's CSS, imported by monacoAdapter.ts as 'monaco-codicon.css'. monaco-editor's exports map
// does not expose CSS files, so this finds it next to the Monaco copy the page bundles (the same resolution as its
// 'monaco-editor/editor/editor.api' import), wherever npm put the package.
const monacoCodicon = {
  name: 'monaco-codicon',
  setup(build) {
    build.onResolve({ filter: /^monaco-codicon\.css$/ }, async (args) => {
      const api = await build.resolve('monaco-editor/editor/editor.api', { kind: 'import-statement', resolveDir: args.resolveDir });
      if (api.errors.length) return { errors: api.errors };
      return { path: path.join(path.dirname(api.path), '../base/browser/ui/codicons/codicon/codicon.css') };
    });
  },
};

const configs = [
  { ...common, entryPoints: ['src/extension.ts'], outfile: 'dist/extension.js', external: ['vscode'] },
  { ...common, entryPoints: ['src/hook/hook.ts'], outfile: 'dist/hook.js' },
  // Syntax highlighting (shiki, ~9 MB) is loaded lazily by the review tab, so activation stays fast.
  { ...common, entryPoints: ['src/ui/highlight.ts'], outfile: 'dist/highlight.js', sourcemap: false },
  // The Review tab page (Monaco + shiki in the webview; dist/review.js + dist/review.css) and Monaco's editor worker,
  // built for the browser.
  {
    bundle: true, platform: 'browser', format: 'iife', target: 'es2022', minify: true, logLevel: 'info',
    entryPoints: ['src/webview/review/page.ts'], outfile: 'dist/review.js', loader: { '.ttf': 'dataurl' },
    plugins: [monacoCodicon],
  },
  {
    bundle: true, platform: 'browser', format: 'iife', target: 'es2022', minify: true, logLevel: 'info',
    entryPoints: ['node_modules/monaco-editor/esm/vs/editor/editor.worker.js'], outfile: 'dist/editWorker.js',
  },
];

if (watch) {
  for (const c of configs) await (await esbuild.context(c)).watch();
} else {
  for (const c of configs) await esbuild.build(c);
}
