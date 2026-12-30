const assert = require('node:assert/strict')
const { join } = require('node:path')
const stock = require('./electron-builder.config.cjs')
const { verify, base } = require('./orcalive-stage.cjs')
const pin = verify(base)
assert.equal(stock.publish, null)
module.exports = {
  ...stock,
  appId: 'io.github.shiqianshengya.orca.superagent.preview',
  productName: 'Orca Super-Agent Preview',
  extraMetadata: {
    ...stock.extraMetadata,
    productName: 'Orca Super-Agent Preview',
    author: '浅笙',
    homepage: 'https://github.com/shiqianshengya/orca-super-agent',
    version: '1.4.291-superagent.20261230'
  },
  files: [
    ...stock.files,
    '!work{,/**/*}',
    '!pack-out{,/**/*}',
    '!out/OrcaLive{,/**/*}',
    '!out/OrcaLive-Node-LICENSE.txt'
  ],
  win: {
    ...stock.win,
    extraResources: [
      ...stock.win.extraResources,
      { from: 'out/OrcaLive', to: 'OrcaLive' },
      { from: 'out/OrcaLive-Node-LICENSE.txt', to: 'OrcaLive-Node-LICENSE.txt' }
    ]
  },
  nsis: {
    ...stock.nsis,
    artifactName: 'Orca-Super-Agent-1.4.291-Windows-x64-unsigned.exe',
    runAfterFinish: false
  },
  beforePack: async (ctx) => {
    assert.equal(ctx.electronPlatformName, 'win32')
    assert.equal(verify(base), pin)
    await stock.beforePack(ctx)
  },
  afterPack: async (ctx) => {
    await stock.afterPack(ctx)
    assert.equal(verify(join(ctx.appOutDir, 'resources', 'OrcaLive')), pin)
  }
}
