// Metro puts dependencies shared by async chunks in an eager common bundle.
// Keep the renderer, environment, and model loader behind one import.
export * as THREE from 'three';
export { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
export { loadMintLeafModel } from './mintLeafModel.web';
