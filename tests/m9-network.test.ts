import {test,type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {createServer,get,type RequestListener} from 'node:http'
import {createReader,publicAddress,publicUrl,type Reader} from '../src/net/safe-fetch.js'
import {readLink,webSearch} from '../src/net/pages.js'
import {clip,safeJson,wellFormed} from '../src/domain/safe-text.js'
import {redact,sensitive} from '../src/domain/sensitive.js'
import {safeText} from '../src/delivery/gate.js'
import {recorder,type Round} from '../src/adapters/snowluma/live.js'

async function local(t:TestContext,handle:RequestListener){
    const server=createServer(handle)
    await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
    t.after(()=>{server.closeAllConnections();server.close()})
    const port=(server.address() as {port:number}).port
    const pins:string[]=[],hosts:string[]=[]
    const read=createReader({
        async resolve(host){
            hosts.push(host)
            if(host==='mixed.example') return ['1.1.1.1','127.0.0.1']
            if(host==='wait.example') return new Promise(()=>{})
            if(host==='rebind.example'&&hosts.filter(h=>h===host).length>1) return ['192.168.1.1']
            return ['2606:4700:4700::1111','1.1.1.1']
        },
        connect(url,ip,signal){
            pins.push(ip)
            return new Promise((resolve,reject)=>{
                get({host:'127.0.0.1',port,path:url.pathname+url.search,headers:{host:url.host},signal},resolve).on('error',reject)
            })
        }
    })
    return {read,pins,hosts}
}

test('M9 公网读取拒绝特殊网段、混合 DNS 和非 HTTP 地址',async t=>{
    for(const ip of ['::1','::','::ffff:127.0.0.1','64:ff9b::a9fe:a9fe','fe80::1','fc00::1','ff02::1','2001:db8::1',
        '2002:7f00:1::','2001::42','192.0.0.1','100.64.2.3','169.254.169.254','100.100.100.200','168.63.129.16',
        '192.168.1.1','172.31.2.4','127.0.0.1','0.0.0.0','10.0.0.1','198.18.0.1','224.1.1.1','255.255.255.255','not-ip'])
        assert.equal(publicAddress(ip),false,ip)
    assert.ok(publicAddress('8.8.8.8')&&publicAddress('2606:4700:4700::1111'))
    for(const raw of ['file:///local','data:image/png;base64,a','http://localhost/','http://intranet','https://a.local',
        'http://metadata.google.internal/','http://0177.0.0.1/','http://2130706433/','http://[::ffff:7f00:1]/',
        'https://x:y@safe.example/','http://0xa9fea9fe','https://public.example:9000/']) assert.throws(()=>publicUrl(raw),/公网/)
    const {read,pins}=await local(t,()=>assert.fail('must not connect'))
    await assert.rejects(read('http://mixed.example/'),/公网/)
    await assert.rejects(read('http://wait.example/',{timeoutMs:40}),/超时/)
    assert.deepEqual(pins,[])
})
test('M9 逐跳复查、DNS 固定、跳数、正文大小与总时限（全部走环回替身）',async t=>{
    const {read,pins,hosts}=await local(t,(req,res)=>{
        if(req.url==='/drop') return res.writeHead(302,{Location:'http://169.254.169.254/'}).end()
        if(req.url==='/same') return res.writeHead(307,{Location:'/next'}).end()
        if(req.url==='/a') return res.writeHead(301,{Location:'https://static.example/ok'}).end()
        if(req.url==='/mixed') return res.writeHead(303,{Location:'//mixed.example/'}).end()
        if(req.url==='/loop') return res.writeHead(308,{Location:'/loop'}).end()
        if(req.url?.startsWith('/jump')) return res.writeHead(302,{Location:req.url+'1'}).end()
        if(req.url==='/slow'){res.writeHead(200);res.write('a');return}
        if(req.url==='/bad') return res.writeHead(403).end('login')
        if(req.url==='/huge'){res.write('123');res.end('456');return}
        res.end('数据')
    })
    const base='https://demo.example/'
    assert.equal((await read(base+'a')).body.toString(),'数据')
    assert.deepEqual(hosts,['demo.example','static.example'])
    assert.deepEqual(pins,['1.1.1.1','1.1.1.1'])
    for(const path of ['drop','mixed']) await assert.rejects(read(base+path),/公网/)
    await assert.rejects(read('http://rebind.example/same'),/公网/)
    await assert.rejects(read(base+'loop'),/循环/)
    await assert.rejects(read(base+'jump'),/次数/)
    await assert.rejects(read(base+'bad'),/403/)
    for(const path of ['huge','ok']) await assert.rejects(read(base+path,{maxBytes:5}),/大小/)
    await assert.rejects(read(base+'slow',{timeoutMs:80}),/超时/)
    const cancel=new AbortController()
    const p=read(base+'slow',{signal:cancel.signal})
    setTimeout(()=>cancel.abort(),20)
    await assert.rejects(p,/取消/)
})
test('M9 link_read 解析文章、B 站视频及动态、短视频和失败原因',async t=>{
    const {read}=await local(t,(req,res)=>{
        if(req.headers.host==='b23.tv') return res.writeHead(302,{location:'https://www.bilibili.com/video/BV1abcdef/'}).end()
        if(req.url?.startsWith('/x/web-interface')) return res.end(JSON.stringify({code:0,data:{title:'夜航',desc:'海上月色',owner:{name:'灯塔'},duration:61,stat:{view:22}}}))
        if(req.url?.startsWith('/x/polymer')) return res.end(JSON.stringify({code:0,data:{item:{modules:{module_author:{name:'小鱼'},module_dynamic:{desc:{text:'海风停了'}}}}}}))
        if(req.url==='/video') return res.end('<script type="application/ld+json">{"name":"散步","description":"日落","author":{"name":"纸船"}}</script>')
        if(req.url==='/share') return res.end('<script>var x={"desc":"好天气","nickname":"橙子"}</script>')
        if(req.url==='/denied') return res.end('<title>需要安全验证</title>')
        if(req.url==='/null') return res.end('<script>fake</script>')
        if(req.url==='/wrong') return res.writeHead(200,{'content-type':'image/png'}).end('no')
        res.end('<title> A &amp; B </title><meta content="笔者" name="author"><script>throw "bad"</script><article>风 <b>浪</b> &#x1f30a;</article>')
    })
    const link=(url:string)=>readLink('https://'+url,undefined,read)
    assert.match(JSON.stringify(await link('page.example/')),/A & B.*笔者.*风 浪 🌊/)
    assert.match(JSON.stringify(await link('b23.tv/abc')),/夜航.*灯塔.*海上月色.*61.*22/)
    assert.match(JSON.stringify(await link('t.bilibili.com/123456789')),/动态.*小鱼.*海风停了/)
    assert.match(JSON.stringify(await link('v.douyin.com/video')),/抖音.*散步.*纸船.*日落/)
    assert.match(JSON.stringify(await link('v.kuaishou.com/share')),/快手.*好天气.*橙子/)
    for(const path of ['denied','null','wrong']) await assert.rejects(link('page.example/'+path),/未读到|文本类型/)
})
test('M9 web_search 清洗与限制关键词、RSS 去重、HTML 回退、拒绝跨域重定向',async t=>{
    const {read}=await local(t,(req,res)=>{
        const u=new URL(req.url!,'https://cn.bing.com/')
        assert.equal(req.headers.host,'cn.bing.com')
        if(u.searchParams.get('q')==='跳转') return res.writeHead(302,{Location:'https://elsewhere.example/'}).end()
        if(u.searchParams.get('q')==='空') return res.end('unavailable')
        if(u.searchParams.get('q')==='海风'){
            const item='<item><title>今日海风</title><link>https://news.example/a</link><description>微风 &amp; 白浪</description></item>'
            return res.end(item+item+'<item><title>内网</title><link>http://127.0.0.1</link></item>')
        }
        if(u.searchParams.get('format')==='rss') return res.end('<rss/>')
        res.end('<li class="b_algo"><h2><a href="https://news.example/b">今日潮汐</a></h2><p>潮水</p></li>')
    })
    const search=(q:string)=>webSearch(q,undefined,read)
    assert.deepEqual((await search('[CQ:face,id=1]海风')).results,[{title:'今日海风',url:'https://news.example/a',summary:'微风 & 白浪'}])
    assert.equal((await search('潮汐')).results[0]!.title,'今日潮汐')
    await assert.rejects(search('跳转'),/公网/)
    await assert.rejects(search('空'),/没有返回/)
    for(const query of ['','token=MYSECRET','私人日记','D:\\temp\\私密.txt','13812345678']){
        const never:Reader=async()=>assert.fail('sensitive query left device')
        await assert.rejects(webSearch(query,undefined,never),/公开关键词|为空/)
    }
})
test('M9 safe-text 与 sensitive 覆盖 Windows、UNC、畸形 Unicode 和日志',()=>{
    const round:Round={start:1,reason:'demo',steps:[]}
    for(const path of ['C:\\Users\\demo\\private.txt','D:/My Documents/private.txt','\\\\server\\共享\\private.txt','\\\\?\\C:\\private.txt','file:///D:/private.txt']){
        assert.ok(sensitive(path),path)
        assert.equal(safeText(path,[]),false)
        assert.doesNotMatch(redact('打开 '+path),/private|server|Documents/)
        recorder(round,[])(path,[{name:'link_read',arguments:JSON.stringify({url:path})}],path)
    }
    assert.doesNotMatch(JSON.stringify(round),/private\.txt|server|Documents/)
    assert.ok(!sensitive('https://example.org/news/abc')&&!sensitive('海风 🌊'))
    assert.equal(clip('a🌊b',2),'a')
    assert.equal(clip('a🌊b',3),'a🌊')
    assert.equal(wellFormed('\ud800岸\udc00'),'�岸�')
    assert.equal(JSON.parse(safeJson({a:['\ud800']})).a[0],'�')
    assert.equal(safeText('\udc00',[]),false)
})
