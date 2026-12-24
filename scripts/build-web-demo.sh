#!/bin/sh
set -eu

# Export the offline demo even if the build environment or a dotenv file
# contains a configured Supabase project.
unset EXPO_PUBLIC_SUPABASE_URL EXPO_PUBLIC_SUPABASE_ANON_KEY
unset EAS_BUILD_PROFILE MINTEA_STORE_BUILD
export EXPO_NO_DOTENV=1 EXPO_NO_CLIENT_ENV_VARS=1
exec npm run build:web --workspace=@mintea/app
