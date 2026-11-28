// The only file that knows where the Credisim engine lives, so the API, the MCP server and the
// website all compute with the same code.
export * from '../../../src/lib/engine/index';
export { default as usuryData } from '../../../src/lib/data/fr/usury.json';
