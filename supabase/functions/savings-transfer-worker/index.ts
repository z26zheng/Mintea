import { serviceClient } from '../_shared/supabase.ts';
import { createSavingsWorkerHandler } from './handler.ts';

Deno.serve(createSavingsWorkerHandler({
  env: (name) => Deno.env.get(name),
  createRpc() {
    const admin = serviceClient();
    return async (name, args) => {
      const { data, error } = await admin.rpc(name, args);
      if (error) throw new Error('Savings worker database operation failed.');
      return data;
    };
  },
}));
