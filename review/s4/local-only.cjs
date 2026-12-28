// Extra check for local Node fixtures, including child tests inheriting NODE_OPTIONS.
// The fake push transport may supply a custom resolver. Validate its selected addresses too.
const { appendFileSync } = require('node:fs');
const dns = require('node:dns');
const net = require('node:net');
const { syncBuiltinESMExports } = require('node:module');
const local = host => ['localhost','127.0.0.1','::1','::ffff:127.0.0.1'].includes(host);
function block() {
  appendFileSync(process.env.S4_BLOCK_LOG, 'Blocked non-loopback lookup or connection\n');
  throw Error('S4 local-only test boundary');
}
for (const provider of [dns, dns.promises]) {
  const lookup = provider.lookup;
  provider.lookup = function (host, ...rest) {
    if (!local(host)) block();
    return lookup.call(this, host, ...rest);
  };
}
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  const host = typeof first === 'object' ? first.host : args[1];
  if (typeof host === 'string' && !local(host)) {
    if (net.isIP(host) || typeof first.lookup !== 'function') block();
    const resolve = first.lookup;
    first.lookup = function (name, options, callback) {
      return resolve(name, options, (error, address, family) => {
        const addresses = Array.isArray(address) ? address.map(item => item.address) : [address];
        if (!error && !addresses.every(local)) block();
        callback(error, address, family);
      });
    };
  }
  return connect.apply(this, args);
};
syncBuiltinESMExports();
