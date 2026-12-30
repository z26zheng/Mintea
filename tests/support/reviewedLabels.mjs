import { registerHooks } from 'node:module';

const core = new URL('../../packages/core/src/', import.meta.url);
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  if (context.parentURL?.startsWith(core.href) && specifier.startsWith('.') && !/\.[^/]+$/.test(specifier)) {
    return nextResolve(specifier + '.ts', context);
  }
  return nextResolve(specifier, context);
} });

export const { updateTag, deleteTag } = await import(new URL('db/tags.ts', core));
export const { updateCategoryGroup } = await import(new URL('db/categories.ts', core));
export const { captureManualTransaction } = await import(new URL('db/manualCapture.ts', core));
export const { fetchTransactionsPage } = await import(new URL('db/transactions.ts', core));
hooks.deregister();
