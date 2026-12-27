#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { packageStaticHosting, runStaticHostingPackager } from './static-hosting.mjs';

export function packageCloudflarePages(exportDirectory, outputDirectory, env) {
  return packageStaticHosting('cloudflare-pages', exportDirectory, outputDirectory, env);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runStaticHostingPackager(packageCloudflarePages, 'package-cloudflare-pages.mjs', 'Cloudflare Pages');
}
