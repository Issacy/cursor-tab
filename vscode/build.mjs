import { build } from 'esbuild';
import { copyFile } from 'node:fs/promises';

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
for (const file of ['README.md', 'README.zh-CN.md', 'LICENSE', 'THIRD_PARTY_NOTICES.txt']) {
    await copyFile('../' + file, file);
}
