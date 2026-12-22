import * as Network from 'expo-network';
import { AppState } from 'react-native';
import { onlineManager } from '@tanstack/react-query';

import { observeDeviceNetwork } from './networkState';

export function watchClientNetwork() {
  return observeDeviceNetwork(Network, AppState, (online) => onlineManager.setOnline(online));
}
