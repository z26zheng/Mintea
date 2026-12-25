import { canStartAfterPlaidReturn } from './lib/plaidWebStartup';

if (canStartAfterPlaidReturn) {
  require('@expo/metro-runtime');
  require('./lib/webAuthStartup');
  require('expo-router/entry');
}
