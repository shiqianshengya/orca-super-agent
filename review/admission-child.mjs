import {Store} from '../outputs/orca-super-agent/controller.mjs'
const [, ,root,ticket]=process.argv
process.send('waiting')
process.once('message',()=>{
  const db=new Store(root)
  try{
    db.acquire('test-child',ticket)
    db.release('test-child')
    let replay=false
    try{db.acquire('same-child',ticket);replay=true}catch(error){
      if(!error.message.includes('Stale or invalid'))throw error
    }
    process.send({acquired:true,replay})
  }catch(error){process.send({acquired:false,message:error.message})}
  finally{db.close();process.disconnect()}
})
