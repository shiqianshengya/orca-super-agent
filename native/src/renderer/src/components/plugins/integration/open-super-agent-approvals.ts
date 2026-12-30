import { useAppStore } from '@/store/index'
import { usePluginPanelsStore } from '@/store/plugins/catalog/plugin-contribution-catalog'
import { openPluginsFromShortcut } from '../../app-rail/open-plugins-shortcut'
import { inspectSuperAgentApprovalAccess } from './super-agent-approval-target'

// This shortcut opens only a real, currently registered local approval panel,
// or the existing Plugin Manager. It intentionally does not configure, install,
// enable, approve, bind or execute the trusted worker.
export async function openSuperAgentApprovals(): Promise<void> {
  const first = useAppStore.getState()
  if (first.settings?.pluginSystemEnabled === true && first.activeView === 'terminal') {
    const originalWorkspace = first.activeWorktreeId
    try {
      await usePluginPanelsStore.getState().fetchPlugins()
      const ui = useAppStore.getState()
      // A pending click must not navigate a newly selected workspace or view.
      if (ui.activeView !== first.activeView || ui.activeWorktreeId !== originalWorkspace) {
        return
      }
      const plugins = usePluginPanelsStore.getState()
      const selection = inspectSuperAgentApprovalAccess(plugins.plugins, {
        pluginSystemEnabled: ui.settings?.pluginSystemEnabled === true,
        fresh: plugins.fetchStatus === 'ready',
        hasWorkspace:
          ui.activeView === 'terminal' &&
          !!originalWorkspace &&
          ui.activeWorktreeId === originalWorkspace,
        panelErrors: plugins.panelErrors
      })
      if (selection.state === 'open') {
        // The normal right-sidebar host checks its own active registration.
        ui.setRightSidebarTab(selection.tabKey)
        ui.setRightSidebarOpen(true)
        return
      }
      if (selection.state === 'needs-consent') {
        // First-time authorization is explicit: open Plugin Manager so the user
        // can review capabilities and grant consent for the bundled approval worker.
        openPluginsFromShortcut()
        return
      }
    } catch {
      // An unavailable/stale list does not grant access to a worker.
      const ui = useAppStore.getState()
      if (ui.activeView !== first.activeView || ui.activeWorktreeId !== originalWorkspace) {
        return
      }
    }
  }
  openPluginsFromShortcut()
}
