import { pathToFileURL } from 'node:url'
import { join } from 'node:path'
const { chromium } = await import(pathToFileURL(join(process.cwd(), 'node_modules/@playwright/test/index.mjs')).href)
import { spawn } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
const root=process.cwd()
const evidence=process.env.OPS_EVIDENCE_DIR ?? '/tmp/entregado-ops-evidence'
const browser=await chromium.launch()
try {
for (const [app,port] of [['web',4340],['business',4341]]) {
  let logs=''
  const server=spawn('pnpm',['--filter',app,'exec','astro','dev','--ignore-lock','--host','127.0.0.1','--port',String(port)],{cwd:root,detached:true,env:{...process.env,CI:'true',ASTRO_TELEMETRY_DISABLED:'1',PUBLIC_CONVEX_URL:'http://127.0.0.1:9',PUBLIC_CONVEX_SITE_URL:'http://127.0.0.1:9',PUBLIC_BUSINESS_URL:'http://localhost:4341',PUBLIC_WEB_URL:'http://localhost:4340',PUBLIC_PRIVACY_TEXT:'Texto sintético de privacidad. <script>window.injected=true</script>',PUBLIC_TERMS_TEXT:'Texto sintético de términos para comprobar la configuración.',PUBLIC_SUPPORT_URL:'https://support.example.test/help'}})
  server.stdout.on('data',d=>logs+=d);server.stderr.on('data',d=>logs+=d)
  try {
    const base=`http://127.0.0.1:${port}`
    let ready=false
    for(let i=0;i<100;i++) {try { if((await fetch(base+'/api/health')).ok) {ready=true;break} }catch{} await new Promise(r=>setTimeout(r,200))}
    assert.ok(ready,'servidor listo')
    const page=await browser.newPage()
    await page.addInitScript(() => document.addEventListener('DOMContentLoaded', () => { const style=document.createElement('style'); style.textContent='astro-dev-toolbar{display:none !important;}'; document.head.append(style) }))
    for(const [path,text] of [['privacidad','Texto sintético de privacidad.'],['terminos','Texto sintético de términos']]) {
      await page.goto(base+'/'+path)
      assert.ok((await page.locator('main').innerText()).includes(text))
      assert.equal(await page.evaluate(()=>window.injected),undefined)
    }
    await page.goto(base+'/soporte')
    assert.equal(await page.getByRole('link',{name:'Contactar con soporte'}).getAttribute('href'),'https://support.example.test/help')
    for(const [width,height] of [[1280,720],[390,844]]) {
      await page.setViewportSize({width,height})
      await page.goto(base+'/privacidad')
      await page.screenshot({path:`${evidence}/${app}-configured-${width}.png`,fullPage:true})
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth))
    }
    console.log(`${app}: contenido configurable escapado, enlace HTTPS y navegación móvil/escritorio OK`)
    if(app==='web') {
      const response=await fetch(base+'/api/businesses?synthetic-private=must-not-log')
      assert.equal(response.status,500)
      assert.equal(await response.text(),'Servicio temporalmente no disponible')
      await new Promise(r=>setTimeout(r,200))
      const entry=logs.split('\n').find(l=>l.includes('"event":"request_failed"'))
      assert.ok(entry)
      assert.deepEqual(JSON.parse(entry),{event:'request_failed',app:'web',status:500})
      // Astro access logs may print URLs in dev; export only the application event.
      console.log(`fallo inducido: HTTP ${response.status}; evento de aplicación ${entry}`)
    }
    await page.close()
  } finally {process.kill(-server.pid,'SIGTERM');await new Promise(r=>server.once('exit',r))}
}
} finally {await browser.close()}
