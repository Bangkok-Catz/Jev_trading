import { archiveState } from './store.js';

const moved = archiveState(process.env.DATA_DIR?.trim() || 'data');
console.log(moved ? `Started over. The old run is kept in ${moved}` : 'Nothing to reset.');
