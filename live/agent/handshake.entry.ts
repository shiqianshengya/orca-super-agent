// Probe only. No command, script, window, or target parameter is accepted.
import { DesktopScriptRuntimeHost } from '../../native/src/main/computer/desktop-script/runtime-host/desktop-script-runtime-host'
import { spawnProcess } from '../../native/src/packages/process-host/src/spawn-process'
import { windowsPowerShellPath } from '../../native/src/packages/process-host/src/windows-system-binary'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'

async function probe() {
  const path = resolve(__dirname, '../../../native/native/computer-use-windows/runtime.ps1')
  const hash = createHash('sha256').update(readFileSync(path)).digest('hex')
  if (process.platform !== 'win32' || hash !== '250ca5c6912b215f4afd2222027390f482cfb2b692f8e4677e5a151b62a681ec')
    throw Error('Unexpected adapter')
  let starts = 0
  const host = new DesktopScriptRuntimeHost(path, {
    spawn(spec) {
      if (starts++ !== 0 || spec.program !== windowsPowerShellPath({SystemRoot:'C:\\Windows'}) ||
        JSON.stringify(spec.args) !== JSON.stringify(['-NoLogo','-NoProfile','-NonInteractive',
          '-ExecutionPolicy','RemoteSigned','-File',path,'-Serve'])) throw Error('Unexpected host or fallback')
      console.error(JSON.stringify({program:spec.program,args:spec.args,hash}))
      return spawnProcess({ ...spec, env: {
        SystemRoot:'C:\\Windows', WINDIR:'C:\\Windows', TEMP:process.env.TEMP, TMP:process.env.TMP,
        ORCA_BACKGROUND_LAUNCH:'1'
      } })
    }
  })
  try {
    const response = await host.request({ tool: 'handshake', noScreenshot: true })
    if (!response.ok || response.capabilities?.provider !== 'orca-computer-use-windows')
      throw Error('Windows adapter unavailable')
    console.log(JSON.stringify(response))
  } finally { host.dispose() }
}
probe().catch(error => { console.error(error); process.exitCode = 1 })
