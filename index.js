import scanner from './scanner.js';
import './server.js';

export { scanner };
export const run = (subnet) => scanner.runScan(subnet);
