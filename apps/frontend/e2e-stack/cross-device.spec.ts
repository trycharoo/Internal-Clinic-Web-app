import { expect, test, type BrowserContext, type Page } from '@playwright/test'

// Cross-device journeys against the REAL clinic API and PostgreSQL (the Compose stack from scripts/test-stack.sh).
// Each device is its own browser context, so nothing is shared through localStorage: all the state a device sees
// comes from the server. Synthetic data only.
//
// The stack's PUBLIC_APP_URL is a documentation address (192.0.2.10), which this test host cannot reach. The check-in
// link the server reports is therefore checked for its exact value, and the patient's device opens the same path and
// token on the frontend the test is driving. That is the route a phone would use on the clinic Wi-Fi.

const EXPECTED_PUBLIC_APP_URL = process.env.CLINIC_PUBLIC_APP_URL ?? ''

// The calendar day this run books on: the Tuesday two weeks after this week's Monday, in clinic time (Asia/Manila).
function clinicToday(): Date {
  const key = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' })
  return new Date(`${key}T12:00:00Z`)
}

function addDaysUtc(date: Date, days: number): Date {
  return new Date(date.getTime() + days * 86_400_000)
}

function dateKeyUtc(date: Date): string {
  return date.toISOString().slice(0, 10)
}

const today = clinicToday()
const weekdayIndex = (today.getUTCDay() + 6) % 7 // Monday = 0
const thisMonday = addDaysUtc(today, -weekdayIndex)
const bookingDay = dateKeyUtc(addDaysUtc(thisMonday, 15)) // Tuesday, two weeks ahead
const weeksAhead = 2

async function signIn(page: Page, role: 'Doctor' | 'Patient') {
  await page.goto('/login')
  await page.getByRole('button', { name: role, exact: true }).click()
  await page.getByText('Demo credentials', { exact: true }).click()
  await page.getByRole('button', { name: 'Use demo credentials' }).click()
  await page.getByRole('button', { name: `Sign in as ${role}` }).click()
}

async function openDailyQueue(doctor: Page) {
  await doctor.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: /^Daily queue/ }).click()
}

async function serverIntake(page: Page): Promise<{ session: { token: string; status: string } | null; checkInUrl: string | null }> {
  return page.evaluate(async () => (await fetch('/api/intake/today')).json())
}

// The address the patient's phone opens, on the frontend this test drives.
function reachableCheckInUrl(baseURL: string | undefined, serverUrl: string): string {
  const reported = new URL(serverUrl)
  return new URL(`${reported.pathname}${reported.search}`, baseURL).toString()
}

test.describe.serial('clinic devices share one server', () => {
  let doctorContext: BrowserContext
  let patientContext: BrowserContext
  let doctor: Page
  let patient: Page
  let ticketNumber = ''
  let checkInName = ''
  let oldToken = ''
  let oldCheckInUrl = ''

  test.beforeAll(async ({ browser }) => {
    doctorContext = await browser.newContext({ timezoneId: 'Asia/Manila' })
    patientContext = await browser.newContext({ timezoneId: 'Asia/Manila' })
    doctor = await doctorContext.newPage()
    patient = await patientContext.newPage()
  })

  test.afterAll(async () => {
    await doctorContext.close()
    await patientContext.close()
  })

  test('a patient books online on one device and the doctor’s calendar on another shows it without a reload', async () => {
    await signIn(doctor, 'Doctor')
    await doctor.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: /^Appointments/ }).click()
    const panel = doctor.getByRole('region', { name: 'Online booking' })
    await panel.getByLabel('Online booking date').fill(bookingDay)
    await panel.getByRole('button', { name: 'Accept online bookings for this day' }).click()
    await expect(panel.getByRole('button', { name: 'Stop online bookings for this day' })).toBeVisible()

    await signIn(patient, 'Patient')
    const booking = patient.getByRole('region', { name: 'Book online' })
    await booking.getByLabel('Date', { exact: true }).fill(bookingDay)
    const openSlot = booking.getByRole('button', { name: /· Open$/ }).first()
    await expect(openSlot).toBeEnabled()
    const slotLabel = (await openSlot.getAttribute('aria-label')) ?? ''
    expect(slotLabel).toMatch(/· Open$/)
    await openSlot.click()
    await booking.getByLabel(/Reason for visit/).fill('Follow-up from another device')
    await booking.getByRole('button', { name: 'Confirm booking' }).click()
    await expect(booking.getByRole('status')).toContainText('Reference')

    const bookedTime = slotLabel.replace(' · Open', '')
    const server = await patient.evaluate(async (date) => (await (await fetch(`/api/appointments?from=${date}&to=${date}`)).json()).appointments, bookingDay)
    expect(server).toEqual([expect.objectContaining({ patientName: 'Sofia Reyes', source: 'online', date: bookingDay, status: 'scheduled' })])

    // The doctor's calendar is on the same week as the booking. Move the calendar there without reloading the page.
    await doctor.getByRole('button', { name: 'Today' }).click()
    for (let step = 0; step < weeksAhead; step += 1) await doctor.getByRole('button', { name: 'Next week' }).click()
    const event = doctor.locator('.calendar-event', { hasText: 'Sofia Reyes' })
    await expect(event).toBeVisible({ timeout: 20_000 })
    await expect(event).toContainText(bookedTime.replace(/^0/, ''))
  })

  test('a check-in from the clinic’s QR link gives a ticket number that appears in the doctor’s queue without a reload', async ({ baseURL }) => {
    await openDailyQueue(doctor)
    const generate = doctor.getByRole('button', { name: 'Generate today’s QR' })
    if (await generate.isVisible()) await generate.click()
    await expect(doctor.getByAltText('QR code for today’s patient check-in')).toBeVisible()

    const intake = await serverIntake(doctor)
    expect(intake.session?.status).toBe('open')
    expect(intake.checkInUrl).not.toBeNull()
    if (EXPECTED_PUBLIC_APP_URL) expect(intake.checkInUrl).toBe(`${EXPECTED_PUBLIC_APP_URL}/?queue=${intake.session?.token}`)
    // The printed link on the doctor's screen is the address the QR encodes.
    await expect(doctor.locator('#print-daily-qr > small')).toHaveText(intake.checkInUrl!)

    checkInName = `Ana Cruz ${Date.now()}`
    oldToken = intake.session!.token
    oldCheckInUrl = reachableCheckInUrl(baseURL, intake.checkInUrl!)
    await patient.goto(oldCheckInUrl)
    await patient.getByLabel(/^Full name/).fill(checkInName)
    await patient.getByLabel(/^Phone number/).fill('0917 555 4321')
    await patient.getByLabel(/^Date of birth/).fill('1990-05-10')
    await patient.getByLabel(/^Sex/).selectOption('Female')
    await patient.getByLabel(/^Allergy status/).selectOption('none')
    await patient.getByRole('button', { name: 'Get my queue number' }).click()

    const receipt = patient.getByTestId('check-in-receipt')
    await expect(receipt).toBeVisible()
    ticketNumber = (await receipt.locator('.queue-ticket-number').innerText()).trim()
    expect(ticketNumber).toMatch(/^R-\d{3}$/)
    await expect(receipt).toContainText('Regular (adult)')

    const row = doctor.locator('.queue-table-row', { hasText: checkInName })
    await expect(row).toBeVisible({ timeout: 20_000 })
    await expect(row.locator('.queue-number')).toHaveText(ticketNumber)
  })

  test('after the doctor replaces the QR, the old link is refused on every device', async () => {
    await openDailyQueue(doctor)
    await doctor.getByRole('button', { name: 'Rotate QR' }).click()
    await doctor.getByRole('button', { name: 'Replace QR code' }).click()
    await expect.poll(async () => (await serverIntake(doctor)).session?.token).not.toBe(oldToken)
    const rotated = await serverIntake(doctor)
    expect(rotated.session?.token).toBeTruthy()

    const status = await patient.evaluate(async (token) => (await fetch(`/api/intake/${token}`)).status, oldToken)
    expect(status).toBe(404)

    await patient.goto(oldCheckInUrl)
    await expect(patient.getByRole('alert')).toContainText('This check-in link isn’t valid')
    await expect(patient.getByLabel(/^Full name/)).toHaveCount(0)

    // The same person still has their ticket: rotation keeps today's tickets.
    await openDailyQueue(doctor)
    await expect(doctor.locator('.queue-table-row', { hasText: checkInName }).locator('.queue-number')).toHaveText(ticketNumber)
  })
})

// SYN-01..SYN-04 against the real API and PostgreSQL: a doctor's laptop and the clinic tablet each keep charts on the
// device, work offline, and meet in the cloud. Sofia Reyes (p-1001) is one of the demo's sample charts on every device.
test.describe.serial('charts written offline reach the other device', () => {
  const run = Math.random().toString(36).slice(2, 8)
  const laptopNote = `Laptop visit written offline ${run}`
  const laptopFollowUp = `Laptop follow-up ${run}`
  const tabletNote = `Tablet visit written offline ${run}`
  let laptopContext: BrowserContext
  let tabletContext: BrowserContext
  let laptop: Page
  let tablet: Page

  const syncButton = (page: Page) => page.getByRole('button', { name: /^Cloud sync:/ })

  async function openSofia(page: Page) {
    await page.getByRole('textbox', { name: 'Search patients', exact: true }).fill('Sofia Reyes')
    await page.locator('.search-popover').getByRole('button', { name: /Sofia Reyes/ }).click()
    await expect(page.getByRole('heading', { name: 'Sofia Reyes', exact: true })).toBeVisible()
  }

  async function saveVisit(page: Page, note: string) {
    await openSofia(page)
    await page.locator('.chart-tabs').getByRole('button', { name: /^Visit notes/ }).click()
    await page.getByLabel(/^Interview notes/).fill(note)
    await page.getByRole('button', { name: 'Save visit to chart' }).click()
    await expect(page.getByRole('heading', { name: 'Medical history', exact: true })).toBeVisible()
  }

  async function syncNow(page: Page) {
    await syncButton(page).click()
    const panel = page.getByRole('dialog', { name: 'Charts on this device' })
    await panel.getByRole('button', { name: 'Sync now' }).click()
    await page.keyboard.press('Escape')
  }

  async function historyOf(page: Page) {
    await openSofia(page)
    await page.locator('.chart-tabs').getByRole('button', { name: /^Medical history/ }).click()
    return page.locator('main')
  }

  test.beforeAll(async ({ browser }) => {
    laptopContext = await browser.newContext()
    tabletContext = await browser.newContext()
    laptop = await laptopContext.newPage()
    tablet = await tabletContext.newPage()
    await signIn(laptop, 'Doctor')
    await signIn(tablet, 'Doctor')
    await expect(syncButton(laptop)).toHaveAccessibleName('Cloud sync: Saved to cloud', { timeout: 20_000 })
    await expect(syncButton(tablet)).toHaveAccessibleName('Cloud sync: Saved to cloud', { timeout: 20_000 })
  })

  test.afterAll(async () => {
    await laptopContext?.close()
    await tabletContext?.close()
  })

  test('a visit saved on the laptop with no connection uploads when it reconnects and appears on the tablet', async () => {
    await laptopContext.setOffline(true)
    await saveVisit(laptop, laptopNote)
    await expect(syncButton(laptop)).toHaveAccessibleName('Cloud sync: Offline · 1 waiting')
    const before = await tablet.evaluate(async () => (await fetch('/api/charts?since=0&limit=200')).json())
    const cloudCopy = (body: { charts: Array<{ id: string; chart: { records: Array<{ notes?: string }> } }> }) =>
      body.charts.find((item) => item.id === 'p-1001')?.chart.records.some((record) => record.notes === laptopNote) ?? false
    expect(cloudCopy(before)).toBe(false)

    await laptopContext.setOffline(false)
    await expect(syncButton(laptop)).toHaveAccessibleName('Cloud sync: Saved to cloud', { timeout: 20_000 })
    expect(cloudCopy(await tablet.evaluate(async () => (await fetch('/api/charts?since=0&limit=200')).json()))).toBe(true)

    await syncNow(tablet)
    await expect(await historyOf(tablet)).toContainText(laptopNote, { timeout: 20_000 })
  })

  test('when both devices change the chart, neither version is lost and the doctor chooses which continues', async () => {
    await tabletContext.setOffline(true)
    await saveVisit(tablet, tabletNote)
    await expect(syncButton(tablet)).toHaveAccessibleName('Cloud sync: Offline · 1 waiting')
    // Meanwhile the laptop, online, records another visit for the same patient.
    await saveVisit(laptop, laptopFollowUp)
    await expect(syncButton(laptop)).toHaveAccessibleName('Cloud sync: Saved to cloud', { timeout: 20_000 })

    await tabletContext.setOffline(false)
    await expect(syncButton(tablet)).toHaveAccessibleName('Cloud sync: 1 chart needs review', { timeout: 20_000 })
    // The tablet still shows its own visit; nothing was overwritten.
    await expect(await historyOf(tablet)).toContainText(tabletNote)

    await syncButton(tablet).click()
    const panel = tablet.getByRole('dialog', { name: 'Charts on this device' })
    await panel.getByRole('region', { name: 'Charts that need review' }).getByRole('button', { name: "Keep this device's version" }).click()
    await expect(panel.getByRole('status')).toHaveText('Every chart change on this device is saved in the cloud.', { timeout: 20_000 })
    await tablet.keyboard.press('Escape')

    await syncNow(laptop)
    await expect(await historyOf(laptop)).toContainText(tabletNote, { timeout: 20_000 })
  })
})
