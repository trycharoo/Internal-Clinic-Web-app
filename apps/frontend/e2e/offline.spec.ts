import { expect, openChart, test, type Page } from './support'

// SYN-01..SYN-05: charts are saved on the device first and uploaded when there is a connection; the installed app opens
// without one. The clinic server is the routed test double (see support.ts); the real-stack journey is in e2e-stack.

const syncButton = (page: Page, label: string) => page.getByRole('button', { name: `Cloud sync: ${label}` })

async function saveVisit(page: Page, note: string) {
  await page.locator('.chart-tabs').getByRole('button', { name: /^Visit notes/ }).click()
  await page.getByLabel(/^Interview notes/).fill(note)
  await page.getByRole('button', { name: 'Save visit to chart' }).click()
  await expect(page.getByRole('heading', { name: 'Medical history', exact: true })).toBeVisible()
}

test.describe('offline-first charts', () => {
  test('SYN-01/02: a visit saved with no connection stays on the device and uploads when the connection returns', async ({ page, context, clinic }) => {
    await page.goto('/')
    await page.getByRole('button', { name: 'Explore demo workspace' }).click()
    // A fresh browser's sample charts are a local starting set: nothing is uploaded for them.
    await expect(syncButton(page, 'Saved to cloud')).toBeVisible()
    expect(clinic.fake.state.charts).toEqual([])

    await context.setOffline(true)
    await expect(syncButton(page, 'Offline · saved on this device')).toBeVisible()
    await openChart(page, 'Sofia Reyes')
    await saveVisit(page, 'Visit written in a dead zone.')
    await expect(syncButton(page, 'Offline · 1 waiting')).toBeVisible()
    expect(clinic.fake.state.charts).toEqual([])

    await syncButton(page, 'Offline · 1 waiting').click()
    const panel = page.getByRole('dialog', { name: 'Charts on this device' })
    await expect(panel.getByRole('region', { name: 'Charts waiting to upload' })).toContainText('Sofia Reyes')
    // Regression: the panel opened inside the sticky top bar and was clipped to it. Its controls must be reachable.
    await expect(panel.getByRole('button', { name: 'Sync now' })).toBeInViewport()
    await panel.getByRole('button', { name: 'Sync now' }).click({ trial: true, timeout: 3000 })
    await context.setOffline(false)
    await expect(panel.getByRole('status')).toHaveText('Every chart change on this device is saved in the cloud.')
    await page.keyboard.press('Escape')
    await expect(syncButton(page, 'Saved to cloud')).toBeVisible()

    const uploaded = clinic.fake.state.charts.find((chart) => chart.id === 'p-1001')
    expect(uploaded?.version).toBe(1)
    expect((uploaded?.chart as { records: Array<{ notes?: string }> }).records[0].notes).toBe('Visit written in a dead zone.')
  })

  test('SYN-03: a chart another device saved downloads to this one', async ({ page, clinic }) => {
    clinic.fake.seedChart({
      id: 'p-2001', name: 'Tomas Villanueva', initials: 'TV', birthDate: '1975-02-14', sex: 'Male', phone: '0917-555-0199', email: '',
      patientNumber: 'PT-10600', joined: '2026-11-08', allergy: 'No known allergies', allergyStatus: 'none', lastVisit: '2026-11-08',
      notes: '', records: [{ id: 'r-tablet', date: '2026-11-08', signs: 'BP 130/85', symptoms: 'Dizziness', diagnosis: 'Follow up' }], prescriptions: [], documents: [],
    }, 'device-clinic-tablet')
    await page.goto('/')
    await page.getByRole('button', { name: 'Explore demo workspace' }).click()
    await expect(syncButton(page, 'Saved to cloud')).toBeVisible()
    await openChart(page, 'Tomas Villanueva')
  })
})

test.describe('installed app', () => {
  test.use({ serviceWorkers: 'allow' })

  test('SYN-05: once loaded, the app opens with no connection, keeps offline work across reloads, and uploads it later', async ({ page, context, clinic }) => {
    await page.goto('/')
    await page.evaluate(async () => { await navigator.serviceWorker.ready })
    await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true)
    const manifest = await page.evaluate(async () => (await fetch('/manifest.webmanifest')).json())
    expect(manifest).toMatchObject({ display: 'standalone', start_url: '/' })

    await context.setOffline(true)
    await page.reload()
    await expect(page.getByRole('button', { name: 'Explore demo workspace' })).toBeVisible()
    await page.getByRole('button', { name: 'Explore demo workspace' }).click()
    await expect(page.getByRole('heading', { name: /Good morning, Maya/ })).toBeVisible()
    await expect(syncButton(page, 'Offline · saved on this device')).toBeVisible()
    await openChart(page, 'Sofia Reyes')
    await saveVisit(page, 'Written after opening the app offline.')
    await expect(syncButton(page, 'Offline · 1 waiting')).toBeVisible()

    // Closing the app or reloading keeps the waiting change on the device.
    await page.reload()
    await page.getByRole('button', { name: 'Explore demo workspace' }).click()
    await expect(syncButton(page, 'Offline · 1 waiting')).toBeVisible()
    expect(clinic.fake.state.charts).toEqual([])

    await context.setOffline(false)
    await expect(syncButton(page, 'Saved to cloud')).toBeVisible()
    const uploaded = clinic.fake.state.charts.find((chart) => chart.id === 'p-1001')
    expect((uploaded?.chart as { records: Array<{ notes?: string }> }).records[0].notes).toBe('Written after opening the app offline.')
  })
})
