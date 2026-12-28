import {connectQueue} from '../mobile/queue.mjs'
const timeout=setTimeout(()=>process.exit(90),10000)
const q=await connectQueue(process.argv[2])
process.send('ready')
process.once('message',()=>{
  const notices=q.syncNotifications().inserted.map(n=>[n.taskId,n.kind])
  q.close(); clearTimeout(timeout)
  process.send({notices})
  process.disconnect()
})
