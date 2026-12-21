import { build } from 'esbuild';
import { copyFile, readFile, writeFile } from 'node:fs/promises';

const options = { bundle: true, platform: 'node', target: 'node20', external: ['vscode'] };
await build({
    ...options, stdin: {
        contents: "export * from './src/product'; export * from './src/suggestions'; export * from './src/auth'; export * from './src/transport';",
        resolveDir: process.cwd()
    }, outfile: 'build/client.cjs'
});
if (process.argv.includes('--client-only')) process.exit(0);
await build({ ...options, entryPoints: ['src/extension.ts'], outfile: 'dist/extension.js' });
await build({
    ...options, stdin: {
        contents: "import { runWorker } from '../core/build/dist/js/productionLibrary/cursor-tab-core.js'; runWorker();",
        resolveDir: process.cwd()
    }, outfile: 'dist/worker.js'
});
await copyFile('../LICENSE', 'LICENSE.txt');
await copyFile('../THIRD_PARTY_NOTICES.txt', 'THIRD_PARTY_NOTICES.txt');
await copyFile('../README.md', 'README.md');
// vsce rewrites links only in the primary README.
const zh = await readFile('../README.zh-CN.md', 'utf8');
await writeFile('README.zh-CN.md', zh.replaceAll('](LICENSE)', '](LICENSE.txt)'));
