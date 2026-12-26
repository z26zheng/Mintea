import type { NetworkState } from 'expo-network';

type Subscription = { remove(): void };
type NetworkSource = {
  getNetworkStateAsync(): Promise<NetworkState>;
  addNetworkStateListener(listener: (state: NetworkState) => void): Subscription;
};
type Lifecycle = {
  addEventListener(event: 'change', listener: (state: string) => void): Subscription;
};

// The OS can deliver updates while the initial query or a foreground read is
// still in flight. A slow answer must never overwrite a newer offline event.
export function observeDeviceNetwork(
  network: NetworkSource,
  lifecycle: Lifecycle,
  publish: (online: boolean) => void,
) {
  let live = true;
  let version = 0;
  function accept(state: NetworkState) {
    if (!live) return;
    // Unknown transport alone is not evidence of an outage (e.g. a VPN).
    if (state.type === 'NONE' || state.isInternetReachable === false || state.isConnected === false) {
      publish(false);
    } else if (state.isInternetReachable === true || state.isConnected === true) {
      publish(true);
    }
  }
  function refresh() {
    const request = ++version;
    void network.getNetworkStateAsync().then((state) => {
      if (request === version) accept(state);
    }).catch(() => {
      // Keep the last observation. Native events can still report a change.
    });
  }
  const changes = network.addNetworkStateListener((state) => {
    version++;
    accept(state);
  });
  const app = lifecycle.addEventListener('change', (state) => {
    if (state === 'active') refresh();
  });
  refresh();
  return () => {
    live = false;
    changes.remove();
    app.remove();
  };
}
