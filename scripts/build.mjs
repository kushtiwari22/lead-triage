import { build } from 'esbuild';
import { mkdir, copyFile, cp, readFile } from 'node:fs/promises';
await mkdir('dist/server', { recursive: true });
await mkdir('dist/.openai', { recursive: true });
await build({ entryPoints: ['worker/index.js'], outfile: 'dist/server/index.js', bundle: true,
  format: 'esm', platform: 'browser', target: 'es2022', loader: { '.html': 'text', '.css': 'text', '.csv': 'text' },
  plugins: [{name: 'embed-client', setup(builder) { builder.onLoad({filter: /web[\\/]app\.js$/}, async args => ({contents: await readFile(args.path, 'utf8'), loader: 'text'})); }}] });
await copyFile('.openai/hosting.json', 'dist/.openai/hosting.json');
await cp('drizzle', 'dist/.openai/drizzle', { recursive: true });
console.log('Built the dashboard and Worker backend.');
