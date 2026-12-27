// Run Mintea's actual delete-account entrypoint on an ephemeral loopback port.
const serve = Deno.serve;
Object.defineProperty(Deno, 'serve', { value: (handler) => serve({
  hostname: '127.0.0.1', port: 0, onListen: ({ port }) => console.log(`Fixture worker port ${port}`),
}, handler) });
await import('../supabase/functions/delete-account/index.ts');
