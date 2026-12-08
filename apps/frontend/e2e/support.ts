import { test as base, expect, type BrowserContext, type Page } from '@playwright/test'
import { createFakeClinicApi, type FakeClinicApi } from '../src/test/fakeClinicApi'

// The legacy browser suite runs against an in-memory clinic (the contract fake in src/test/fakeClinicApi.ts), routed
// in place of /api. The real API and PostgreSQL are exercised by e2e-stack/cross-device.spec.ts in scripts/test-stack.sh.
// Browser clock and clinic clock move together: the clinic fake reads the same frozen instant as the page.

// 9 November 2026, 09:00 in Manila: the clinic day this suite runs on.
export const FROZEN_CLOCK = '2026-11-09T01:00:00Z'
export const CLINIC_TIME_ZONE = 'Asia/Manila'
export const QUEUE_OVERLAY_KEY = 'northstar-demo-queue-overlay-v1'

export type Clinic = { fake: FakeClinicApi; now: () => Date; setNow: (time: Date) => void }

export function createClinic(): Clinic {
  let current = new Date(FROZEN_CLOCK)
  const fake = createFakeClinicApi({ now: () => current, timeZone: CLINIC_TIME_ZONE })
  // The bookings the demo clinic starts with, so the existing journeys find the same calendar.
  const bookings: Array<{ name: string; birthDate: string; phone: string; date: string; time: string; duration: number; reason: string; status: 'scheduled' | 'confirmed' | 'checked_in' }> = [
    { name: 'Sofia Reyes', birthDate: '1994-05-12', phone: '0917-555-0142', date: '2026-11-09', time: '09:00', duration: 30, reason: 'Follow-up · headache', status: 'checked_in' },
    { name: 'Mateo Cruz', birthDate: '2017-11-03', phone: '0917-555-0186', date: '2026-11-09', time: '09:30', duration: 30, reason: 'Cough and congestion', status: 'confirmed' },
    { name: 'Elena Santos', birthDate: '1982-01-29', phone: '0917-555-0108', date: '2026-11-09', time: '10:30', duration: 45, reason: 'Annual wellness visit', status: 'scheduled' },
    { name: 'Paolo Mendoza', birthDate: '1990-07-08', phone: '0917-555-0173', date: '2026-11-09', time: '13:00', duration: 30, reason: 'Medication review', status: 'scheduled' },
    { name: 'Liza Garcia', birthDate: '2001-03-17', phone: '0917-555-0112', date: '2026-11-10', time: '10:00', duration: 30, reason: 'New patient consultation', status: 'confirmed' },
  ]
  for (const item of bookings) {
    const created = fake.seedAppointment({ name: item.name, birthDate: item.birthDate, phone: item.phone, date: item.date, time: item.time, duration: item.duration, reason: item.reason, source: 'staff' })
    fake.updateAppointment(created.id, { status: item.status })
  }
  return { fake, now: () => current, setNow: (time) => { current = time } }
}

// Sends every /api request in this browser context to the in-memory clinic, as the Vite proxy would reach the API.
export async function routeClinic(context: BrowserContext, clinic: Clinic) {
  await context.route('**/api/**', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const result = clinic.fake.handle(request.method(), `${url.pathname}${url.search}`, request.postData())
    if (result === 'network') {
      await route.abort('failed')
      return
    }
    await route.fulfill({
      status: result.status,
      contentType: 'application/json',
      headers: { 'cache-control': 'no-store' },
      body: JSON.stringify(result.body),
    })
  })
}

// Fails any journey that throws an unhandled error in the application.
export const test = base.extend<{ clinic: Clinic; page: Page; runtimeErrors: void }>({
  clinic: async ({ context }, use) => {
    const clinic = createClinic()
    await routeClinic(context, clinic)
    await use(clinic)
  },
  // The browser clock and the clinic clock move together. The clock methods these tests use are wrapped so that the
  // clinic reads the same instant after each call. The page fixture depends on the clinic, so routes are in place first.
  page: async ({ page, clinic }, use) => {
    const real = page.clock
    const moveClinicTo = (time: string | number | Date) => clinic.setNow(new Date(time))
    const wrapped = {
      install: async (options?: { time?: string | number | Date }) => {
        await real.install(options)
        if (options?.time !== undefined) moveClinicTo(options.time)
      },
      setFixedTime: async (time: string | number | Date) => {
        await real.setFixedTime(time)
        moveClinicTo(time)
      },
      setSystemTime: async (time: string | number | Date) => {
        await real.setSystemTime(time)
        moveClinicTo(time)
      },
      pauseAt: async (time: string | number | Date) => {
        await real.pauseAt(time)
        moveClinicTo(time)
      },
      // After jumping the clock, let its timers run again, so polling and rendering continue as they would in a browser.
      runFor: async (ticks: number) => {
        await real.runFor(ticks)
        await real.resume()
        moveClinicTo(new Date(clinic.now().getTime() + ticks))
      },
      fastForward: async (ticks: number) => {
        await real.fastForward(ticks)
        await real.resume()
        moveClinicTo(new Date(clinic.now().getTime() + ticks))
      },
      resume: () => real.resume(),
    }
    Object.defineProperty(page, 'clock', { value: wrapped, configurable: true })
    await use(page)
  },
  runtimeErrors: [async ({ page }, use) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await use()
    expect(errors, 'The browser should have no unhandled application errors').toEqual([])
  }, { auto: true }],
})

export { expect }
export type { Page }

export const PATIENTS_KEY = 'northstar-demo-patients-v1'

export type Role = 'Doctor' | 'Attendant' | 'Patient'

export async function navigate(page: Page, name: RegExp) {
  const button = page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name })
  const mobileMenu = page.getByRole('button', { name: 'Open navigation' })
  if (await mobileMenu.isVisible()) await mobileMenu.click()
  await button.click()
}

export async function openChart(page: Page, name: string) {
  const globalSearch = page.getByRole('textbox', { name: 'Search patients', exact: true })
  if (await globalSearch.isVisible()) {
    await globalSearch.fill(name)
    await page.locator('.search-popover').getByRole('button', { name: new RegExp(name) }).click()
  } else {
    await navigate(page, /^Patients/)
    await page.getByPlaceholder('Search by name, patient ID, or phone').fill(name)
    await page.getByRole('row').filter({ hasText: name }).click()
  }
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible()
}

// Staff and patients sign in through the demo login page, as they would at the start of a shift.
export async function signInAs(page: Page, role: Role) {
  const logInAs = page.getByRole('button', { name: 'Log in as' })
  if (await logInAs.isVisible()) await logInAs.click()
  await page.getByRole('button', { name: role === 'Attendant' ? 'Attendant / Secretary' : role, exact: true }).click()
  await page.getByText('Demo credentials', { exact: true }).click()
  await page.getByRole('button', { name: 'Use demo credentials' }).click()
  await page.getByRole('button', { name: `Sign in as ${role}` }).click()
}

export type PatientCheckIn = {
  name: string
  phone: string
  birthDate: string
  sex?: string
  allergyStatus?: 'unknown' | 'none' | 'known'
  allergy?: string
  reason?: string
  symptoms?: string
}

// The patient opens check-in from their own view, fills in the form, and receives a queue number.
export async function checkInAsPatient(page: Page, details: PatientCheckIn) {
  await page.getByRole('button', { name: 'Open patient check-in' }).click()
  await page.getByLabel(/^Full name/).fill(details.name)
  await page.getByLabel(/^Phone number/).fill(details.phone)
  await page.getByLabel(/^Date of birth/).fill(details.birthDate)
  await page.getByLabel(/^Sex/).selectOption(details.sex ?? 'Female')
  await page.getByLabel(/^Allergy status/).selectOption(details.allergyStatus ?? 'unknown')
  if (details.allergyStatus === 'known') await page.getByLabel(/^Known allergies/).fill(details.allergy ?? '')
  if (details.reason) await page.getByLabel(/^What brings you in today/).fill(details.reason)
  if (details.symptoms) await page.getByLabel(/^How are you feeling/).fill(details.symptoms)
  await page.getByRole('button', { name: 'Get my queue number' }).click()
}

// The check-in address a patient's phone would open: the server's checkInUrl, or this page's origin when none is set.
export async function currentCheckInLink(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const body = await (await fetch('/api/intake/today')).json() as { session: { token: string } | null; checkInUrl: string | null }
    return body.checkInUrl ?? `${window.location.origin}/?queue=${body.session?.token ?? ''}`
  })
}

export type SavedChart = {
  id: string
  name: string
  allergyStatus: string
  allergy: string
  records: Array<{ diagnosis: string; symptoms?: string; allergyReview?: { decision: string; reportedStatus: string; documentedAllergy: string; reason: string } }>
}

// Reads a chart from the same browser storage the application writes. Null when no chart has that name.
export async function savedChart(page: Page, name: string): Promise<SavedChart | null> {
  return page.evaluate(({ key, name }) => {
    const patients = JSON.parse(localStorage.getItem(key) || '[]') as SavedChart[]
    return patients.find((patient) => patient.name === name) ?? null
  }, { key: PATIENTS_KEY, name })
}

// Number of charts in this browser's saved demo data.
export async function savedPatientCount(page: Page): Promise<number> {
  return page.evaluate((key) => (JSON.parse(localStorage.getItem(key) || '[]') as unknown[]).length, PATIENTS_KEY)
}

// Today's queue as the clinic holds it, with this browser's overlay (chart link, triage, allergy difference) applied.
export async function savedQueueEntries(page: Page): Promise<Array<{ number: string; status: string; stage?: string; allergyDiscrepancy?: unknown; patientId?: string; triage?: unknown }>> {
  return page.evaluate(async (overlayKey) => {
    const body = await (await fetch('/api/queue/today')).json() as { entries: Array<{ id: string; number: string; status: string; stage?: string }> }
    const overlay = JSON.parse(localStorage.getItem(overlayKey) || '{}') as Record<string, Record<string, unknown>>
    return body.entries.map((entry) => ({ ...entry, ...(overlay[entry.id] ?? {}) }))
  }, QUEUE_OVERLAY_KEY)
}
