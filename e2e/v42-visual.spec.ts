// Place in the host Playwright testDir. Use an authorized, local demo account only.
// REFERENCE_BASE points to a local v42 mirror or authorized test URL.
// CANDIDATE_HOME ... CANDIDATE_ASSETS must be actual mobile beta demo routes.
// Run once with REFERENCE_BASE and --update-snapshots, then unset it and run the candidate.
import {test,expect} from "@playwright/test"
const views=['home','lab','past','future','records','assets']
const ref=process.env.REFERENCE_BASE
for(const [width,height] of [[320,568],[320,640],[351,680],[390,844],[402,864],[430,932]]) {
  test.describe('mobile '+width+'x'+height,()=>{
    test.use({viewport:{width,height},deviceScaleFactor:1,hasTouch:true,isMobile:true,locale:'ko-KR',timezoneId:'Asia/Seoul',colorScheme:'light'})
    for(const view of views) for(const dark of [false,true]){
      test(view+(dark?' dark':' light'),async({page})=>{
        const url=ref ? new URL('/tension-app?view='+view,ref).href : process.env['CANDIDATE_'+view.toUpperCase()]
        test.skip(!url,'Requires local beta demo and reference snapshots')
        if(!url) return
        if(!['127.0.0.1','localhost'].includes(new URL(url).hostname) || new URL(url).searchParams.has('mode')) throw Error('Use a local demo only')
        await page.goto(url)
        const shell=page.locator('[data-mobile-v38][data-home-theme]:visible').first()
        await expect(shell).toBeVisible()
        if (!ref) await expect(shell).toHaveAttribute('data-cairn-v42','')
        await expect(shell).toContainText('예시 공간')
        if(dark) await shell.getByRole('button',{name:'다크 모드로 전환'}).click()
        await expect(shell).toHaveAttribute('data-home-theme',dark?'dark':'light')
        await page.evaluate(()=>document.fonts.ready)
        expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
        const compare=async (state:string)=>{
          await expect.soft(page).toHaveScreenshot([width+"x"+height,view+'-'+(dark?'dark':'light')+'-'+state+'.png'],{
            animations:'disabled',threshold:0.1,maxDiffPixelRatio:0.005,timeout:ref ? 10000 : 2500
          })
        }
        await compare('initial')
        if(view==='home'){
          const trigger=shell.locator('[data-mobile-movement]')
          await trigger.click()
          const d=page.locator('dialog[data-v38-movement][open]')
          await expect(d).toBeVisible()
          await expect(d.locator('.inFlight')).toHaveAttribute('hidden',/.*/)
          await compare('movement')
          await d.locator('.outsideX').click()
          await expect(trigger).toBeFocused()
          await page.evaluate(()=>scrollTo(0,document.documentElement.scrollHeight))
          await compare('positions')
        }
      })
    }
  })
}


test.describe('small mobile path controls', () => {
  test.use({ viewport:{width:320,height:568}, hasTouch:true, isMobile:true, locale:'ko-KR' })
  test('keeps the selected path, sticky bar hit areas and scroll position through expansion', async ({page}) => {
    const url = process.env.CANDIDATE_FUTURE
    test.skip(!!ref || !url,'Candidate example only')
    if (!url) return
    const parsed = new URL(url)
    if (!['127.0.0.1','localhost'].includes(parsed.hostname) || parsed.searchParams.has('mode')) throw Error('Use a local demo only')
    await page.emulateMedia({reducedMotion:'reduce'})
    await page.goto(url)
    const shell = page.locator('[data-cairn-v42]').first()
    await expect(shell).toContainText('예시 공간')
    await page.evaluate(() => document.fonts.ready)
    await shell.locator('[data-fan-path-controls] button').last().tap()
    const bar = shell.locator('.futureInline .scrub46')
    await expect(bar).toBeVisible()
    const path = await bar.locator('strong').first().textContent()
    const range = bar.locator('input[type=range]')
    await range.press('Home')
    await expect(range).toHaveValue('0')
    await range.press('End')
    await expect(range).toHaveValue(await range.getAttribute('max') ?? '')
    await range.fill('9')
    await expect(range).toHaveValue('9')
    await expect(bar.locator('strong')).toHaveText(path ?? '')
    await range.press('End')
    const distribution = shell.locator('details.futureDistribution')
    await distribution.locator('summary').tap()
    await page.evaluate(() => scrollTo({top:document.body.scrollHeight,behavior:'instant'}))
    await expect.poll(() => bar.evaluate(el => el.getBoundingClientRect().top -
      document.querySelector('[data-workspace-bar]')!.getBoundingClientRect().bottom)).toBeGreaterThanOrEqual(-1)
    const back = bar.locator('.futureBack')
    const rect = await back.boundingBox()
    if (!rect) throw Error('Graph button is outside the viewport')
    await page.touchscreen.tap(rect.x + rect.width / 2, rect.y + rect.height - 3)
    await expect(shell.locator('[data-fan-plot] svg').first()).toBeFocused()
    const expand = shell.locator('[data-fan-expand] button').first()
    // SVG focus is synchronous, scrolling to the chart may finish later.
    await expect(expand).toBeInViewport({ratio:1})
    await expect.poll(() => page.evaluate(() => {
      const plot = document.querySelector('[data-fan-plot]')!.getBoundingClientRect()
      const tabs = document.querySelector('[data-workspace-bar]')!.getBoundingClientRect()
      return plot.top >= tabs.bottom && plot.bottom <= innerHeight
    })).toBe(true)
    const before = await page.evaluate(async () => {
      // Record the resting position, not an intermediate smooth-scroll frame.
      let last = scrollY, stable = 0
      while (stable < 3) {
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
        stable = last === scrollY ? stable + 1 : 0
        last = scrollY
      }
      return scrollY
    })
    await expand.tap()
    await page.getByRole('button',{name:'확대 그래프 닫기'}).tap()
    await expect(expand).toBeFocused()
    await expect(distribution).toHaveJSProperty('open', true)
    await expect(bar.locator('strong').first()).toHaveText(path ?? '')
    await expect(range).toHaveValue(await range.getAttribute('max') ?? '')
    await expect.poll(() => page.evaluate(() => scrollY)).toBeCloseTo(before,0)
  })
})
