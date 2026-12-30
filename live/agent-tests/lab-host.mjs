import { join } from 'node:path'
import { workspace,grant,Owner,LiveAgent } from './environment.mjs'
import { serve } from '../work/agent/presentation.mjs'

// Standalone review composition, no production registration. Only the generated fixture documents are readable.
const root=workspace('wpf-lab')
const owner=new Owner()
const scope=grant(root,'WPF')
scope.actions=['read','memory']
const agent=new LiveAgent(join(root,'presentation.sqlite'),owner)
const link=agent.register(owner.add(scope).binding,'user')
serve(agent,()=>link,'隔离验证')
