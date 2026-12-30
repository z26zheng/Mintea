// query-string 7 calls the result of require() directly. The current decoder
// exposes that function as its default export in both Node and Metro.
module.exports = require('decode-uri-component-esm').default;
