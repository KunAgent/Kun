import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'

// Offline interaction reference; deliberately not scored as model-generated output.
const fixture = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>
:root{color-scheme:light dark}body{font:16px system-ui;margin:12px}button,input,select{font:inherit;max-width:100%}section{max-width:34rem}label,p{display:block;margin:.5rem 0}input{box-sizing:border-box;width:100%}button:focus-visible,input:focus-visible,select:focus-visible{outline:2px solid currentColor} @media(max-width:400px){label,select{width:100%}} @media(prefers-reduced-motion:reduce){*{transition:none!important}}
</style><main><label>Draft <input id="draft"></label><button id="toggle" aria-expanded="false" aria-controls="picker">Model sources</button><section id="picker" aria-label="Sources" hidden><label>Source <select id="source"><option>Source A</option><option>Source B</option></select></label><p role="status" id="value"></p><button id="retry">Retry current source</button></section></main><script>
const toggle=document.querySelector('#toggle'),picker=document.querySelector('#picker'),source=document.querySelector('#source'),value=document.querySelector('#value');
function open(flag){picker.hidden=!flag;toggle.setAttribute('aria-expanded',String(flag));if(flag)source.focus();else toggle.focus()}
let balance='$12.50';
function render(){value.textContent=balance?balance+' — last known at 10:04; refresh failed':'Balance unknown — refresh failed'}
render();toggle.onclick=()=>open(picker.hidden);picker.onkeydown=e=>{if(e.key==='Escape'){e.preventDefault();open(false)}};
source.onchange=()=>{balance=undefined;render()};document.querySelector('#retry').onclick=()=>{value.textContent='Refreshing…';window.addEventListener('fixture:refresh-failed',render,{once:true})};
</script></html>`
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined })
try {
  for (const width of [320, 390, 768, 1280]) for (const colorScheme of ['light', 'dark']) {
    const page = await browser.newPage({ viewport: { width, height: 500 }, colorScheme, reducedMotion: width === 390 ? 'reduce' : 'no-preference', offline: true })
    await page.setContent(fixture)
    await page.getByRole('textbox', { name: 'Draft' }).fill('Keep my draft')
    const trigger = page.getByRole('button', { name: 'Model sources' })
    await trigger.focus()
    await page.keyboard.press('Enter')
    const source = page.getByRole('combobox', { name: 'Source' })
    const value = page.getByRole('status')
    const retry = page.getByRole('button', { name: 'Retry current source' })
    assert.equal(await source.evaluate(el => el === document.activeElement), true)
    assert.match(await value.textContent(), /\$12\.50.*last known at 10:04; refresh failed/)
    await retry.focus()
    await page.keyboard.press('Enter')
    await page.getByText('Refreshing…', { exact: true }).waitFor({ state: 'visible' })
    await page.evaluate(() => window.dispatchEvent(new Event('fixture:refresh-failed')))
    await page.getByText(/last known at 10:04/).waitFor({ state: 'visible' })
    assert.equal(await source.inputValue(), 'Source A')
    assert.equal(await trigger.getAttribute('aria-expanded'), 'true')
    assert.equal(await page.getByRole('textbox', { name: 'Draft' }).inputValue(), 'Keep my draft')
    await source.selectOption('Source B')
    assert.equal(await value.textContent(), 'Balance unknown — refresh failed')
    await page.keyboard.press('Escape')
    assert.equal(await trigger.evaluate(el => el === document.activeElement), true)
    assert.equal(await retry.count(), 0)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    await page.close()
  }
  console.log('Quota interaction reference passed: 4 widths × 2 color schemes, including keyboard and reduced motion.')
} finally {
  await browser.close()
}
