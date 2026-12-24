import {cpSync} from 'node:fs'
for(const path of ['src/db/migrations','src/desktop/renderer/index.html','src/desktop/renderer/styles.css'])
    cpSync(path,'dist/'+path,{recursive:true})
