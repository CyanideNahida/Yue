import {createHash} from 'node:crypto'
import {createReadStream} from 'node:fs'
import {lstat,readFile,writeFile,rename} from 'node:fs/promises'
import {join,resolve} from 'node:path'

const {version}=JSON.parse(await readFile('package.json','utf8'))
const dir=resolve('release'),installer='Yue Setup '+version+'.exe'
const file=join(dir,installer),stat=await lstat(file)
if(!stat.isFile()||!stat.size) throw Error('找不到完整的安装包')
const portable=await lstat(join(dir,'Yue-Portable-'+version+'.exe'))
if(!portable.isFile()||!portable.size) throw Error('找不到完整的便携版')
const hash=createHash('sha256')
for await(const chunk of createReadStream(file)) hash.update(chunk)
import {changelog} from '../dist/src/desktop/changelog.js'
if(changelog[0]?.version!==version) throw Error('更新说明和安装包版本不一致')
const notes=changelog[0].notes
if(!notes.length||notes.length>4) throw Error('请检查本版更新说明')
const target=join(dir,'update-manifest.json')
await writeFile(target+'.tmp',JSON.stringify({version,installer,sha256:hash.digest('hex'),size:stat.size,releasedAt:new Date().toISOString(),notes},null,2))
await rename(target+'.tmp',target)
const latest=join(dir,'latest.json')
await writeFile(latest+'.tmp',await readFile(target))
await rename(latest+'.tmp',latest)
console.log(target,latest)
