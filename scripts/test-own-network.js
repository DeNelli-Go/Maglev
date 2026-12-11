#!/usr/bin/env node
// One rule for "a host on the user's own network", and the three callers that decide with it.
// Plain node imports every module here.

process.removeAllListeners('warning');

let failed = 0;
function check(name, cond, extra) {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failed++;
    console.error(`  FAIL ${name}${extra ? ` (${extra})` : ''}`);
  }
}

async function main() {
  const net = await import('../utils/ownNetwork.ts');
  const { isPrivateHost } = await import('../utils/prefs/assistant.ts');
  const { siteHost } = await import('../utils/stats/site.ts');

  const local = [
    '127.0.0.1', '127.1', '127.9.9.9', '0177.0.0.1', '0x7f.0.0.1', '0x7f000001', '2130706433', '0',
    '10.0.0.2', '172.16.0.1', '172.31.255.255', '192.168.1.4', '169.254.169.254', '100.64.0.1', '224.0.0.1',
    'localhost', 'localhost.', 'app.localhost', 'nas', 'nas.', 'nas.local', 'box.lan', 'x.home.arpa', 'svc.localdomain',
    '[::1]', '::1', '::', 'fd12:3456::1', '[fe80::1]', '[::ffff:192.168.1.4]',
  ];
  for (const h of local) check(`own network: ${h}`, net.isOwnNetworkHost(h) === true);

  const outside = ['8.8.8.8', '1.1.1.1', '172.15.0.1', '172.32.0.1', '192.169.0.1', '11.0.0.1', '999.1.1.1', 'example.com', 'cdn.example.co.uk', '2001:db8::1', 'fe::1'];
  for (const h of outside) check(`not own network: ${h}`, net.isOwnNetworkHost(h) === false);

  for (const h of ['10.0.0.1', '127.0.0.1', '127.1', '0177.0.0.1', '0x7f.1', '172.16.0.1', '192.168.1.20', '::1', 'fd12:3456::1', 'localhost']) {
    check(`private for the assistant: ${h}`, net.isPrivateHostName(h) === true);
  }
  for (const h of ['8.8.8.8', '11.0.0.1', '169.254.1.1', '100.64.0.1', 'fe80::1', '::', 'nas.local', 'example.com']) {
    check(`not private for the assistant: ${h}`, net.isPrivateHostName(h) === false);
  }

  check('isIpAddressHost reads the shorthand forms', net.isIpAddressHost('1.2.3.4') && net.isIpAddressHost('127.1') && net.isIpAddressHost('::1') && !net.isIpAddressHost('example.com'));

  for (const h of ['127.1', '0177.0.0.1', '0x7f.1']) {
    check(`assistant allows http to ${h}`, isPrivateHost(h) === true);
  }
  check('assistant still refuses http to a public host', isPrivateHost('8.8.8.8') === false);

  for (const url of ['http://127.1/x', 'http://0177.0.0.1/x', 'http://0x7f000001/x', 'http://192.168.1.5:8080/f', 'http://[::ffff:192.168.1.4]/x']) {
    check(`stats drops ${url}`, siteHost(url) === null);
  }
  check('stats keeps a public host', siteHost('https://cdn.example.com/a/b') === 'cdn.example.com');

  if (failed) {
    console.error(`\n${failed} check(s) failed`);
    process.exit(1);
  }
  console.log('\nall own-network checks passed');
}

main();
