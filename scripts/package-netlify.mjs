#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { packageStaticHosting, runStaticHostingPackager } from './static-hosting.mjs';

export function packageNetlify(exportDirectory, outputDirectory, env) {
  return packageStaticHosting('netlify', exportDirectory, outputDirectory, env);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runStaticHostingPackager(packageNetlify, 'package-netlify.mjs', 'Netlify');
}
