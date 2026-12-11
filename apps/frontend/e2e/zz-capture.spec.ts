// TEMPORARY: responsive audit capture. Not part of the suite.
import { expect, openChart, signInAs, test, type Page } from './support'

const OUT = '../../.context/responsive'
const sizes = (process.env.SIZES ?? '390x844,768x846,768x1024,820x1180,1024x768,1180x820,1440x900').split(',')

async function shot(page: Page, size: string, name: string, report: string[]) {
  await page.waitForTimeout(250)
  const overflow = await page.evaluate(() => {
    const width = document.documentElement.clientWidth
    const wide = Array.from(document.querySelectorAll<HTMLElement>('body *')).filter((el) => {
      const r = el.getBoundingClientRect()
      return r.width > 0 && (r.right > width + 1) && getComputedStyle(el).position !== 'fixed'
    }).slice(0, 4).map((el) => `${el.tagName.toLowerCase()}.${Array.from(el.classList).join('.')}(${Math.round(el.getBoundingClientRect().right)})`)
    return { scroll: document.documentElement.scrollWidth, width, wide }
  })
  report.push(`${size} ${name}: scrollWidth=${overflow.scroll} width=${overflow.width} ${overflow.wide.join(' ')}`)
  await page.screenshot({ path: `${OUT}/${size}-${name}.png`, fullPage: true })
}

for (const size of sizes) {
  const [width, height] = size.split('x').map(Number)
  test.describe(size, () => {
    test.use({ viewport: { width, height }, hasTouch: width < 1300 })
    test(`capture ${size}`, async ({ page, clinic }) => {
      test.setTimeout(120_000)
      const report: string[] = []
      await page.clock.setFixedTime(new Date('2026-11-09T01:00:00Z'))
      clinic.fake.openIntake()
      for (const [name, birthDate] of [['Ana Cruz', '1990-05-01'], ['Lito Ramos', '1950-02-02'], ['Maria Santos', '1988-08-08']]) {
        clinic.fake.handle('POST', `/api/intake/${clinic.fake.state.session!.token}/check-in`, JSON.stringify({ name, phone: '09171234567', birthDate, sex: 'Female', allergyStatus: 'none', reason: 'Fever and cough for three days' }))
      }
      await page.goto('/')
      await shot(page, size, '01-login', report)
      await page.getByRole('button', { name: 'Explore demo workspace' }).click()
      await expect(page.getByRole('heading', { name: /Good morning, Maya/ })).toBeVisible()
      await shot(page, size, '02-dashboard', report)
      const nav = async (label: RegExp) => {
        const menu = page.getByRole('button', { name: 'Open navigation' })
        if (await menu.isVisible()) await menu.click()
        await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: label }).click()
      }
      if (await page.getByRole('button', { name: 'Open navigation' }).isVisible()) {
        await page.getByRole('button', { name: 'Open navigation' }).click()
        await shot(page, size, '02b-nav-open', report)
        await page.getByRole('button', { name: 'Close navigation' }).click({ position: { x: width - 20, y: 100 } })
      }
      await nav(/^Patients/); await shot(page, size, '03-patients', report)
      await nav(/^Appointments/); await shot(page, size, '04-appointments', report)
      await nav(/^Daily queue/); await shot(page, size, '05-queue', report)
      await openChart(page, 'Sofia Reyes'); await shot(page, size, '06-chart-overview', report)
      await page.locator('.chart-tabs').getByRole('button', { name: /^Visit notes/ }).click(); await shot(page, size, '07-chart-visit', report)
      await page.locator('.chart-tabs').getByRole('button', { name: /^Medical history/ }).click(); await shot(page, size, '08-chart-history', report)
      await page.locator('.chart-tabs').getByRole('button', { name: /^Prescriptions/ }).click(); await shot(page, size, '09-chart-rx', report)
      await page.getByRole('button', { name: /^Cloud sync:/ }).click(); await shot(page, size, '10-sync-panel', report)
      await page.keyboard.press('Escape')
      await signInAs(page, 'Attendant')
      await expect(page.getByRole('heading', { name: 'Reception workspace' })).toBeVisible()
      await shot(page, size, '11-reception', report)
      await page.getByRole('button', { name: 'New walk-in' }).click(); await shot(page, size, '12-walkin-modal', report)
      await page.keyboard.press('Escape')
      await signInAs(page, 'Patient')
      await expect(page.getByRole('heading', { name: /Welcome, Sofia/ })).toBeVisible()
      await shot(page, size, '13-patient', report)
      await page.goto(`/?queue=${clinic.fake.state.session!.token}`)
      await expect(page.getByRole('textbox', { name: /Full name/ })).toBeVisible()
      await shot(page, size, '14-checkin', report)
      console.log(report.join('\n'))
    })
  })
}
