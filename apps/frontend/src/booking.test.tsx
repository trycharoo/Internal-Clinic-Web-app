import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { dateKey } from './clinic'
import { appointment, patient, storageKeys } from './test/fixtures'
import { testClinic } from './test/testClinic'
import { createUser, openChart, renderDemo, savedAppointments, secondPatient, seedAppointments, seedBaseStorage, signIntoDemo } from './test/helpers'

// Bookings, booking days and the calendar come from the clinic server (the contract fake in these tests).
// Each test seeds the server directly and then drives the screen; assertions read what the server now holds.

beforeEach(() => {
  seedBaseStorage()
})

describe('staff appointment booking and calendar navigation', () => {
  it('defaults booking from a chart to that patient and rejects invalid dates without altering existing bookings', async () => {
    seedAppointments([appointment({ id: 'appointment-keep', patientId: 'patient-a', time: '11:00' })])
    const user = createUser()
    renderDemo()
    await openChart(user, 'Bea Cruz')
    await user.click(screen.getByRole('button', { name: 'Schedule' }))
    expect(screen.getByRole('combobox', { name: /^Patient/ })).toHaveValue('patient-b')

    const dialog = screen.getByRole('dialog', { name: 'Book an appointment' })
    fireEvent.change(within(dialog).getByLabelText(/^Date/), { target: { value: '' } })
    fireEvent.submit(dialog.querySelector('form')!)
    expect(await screen.findByRole('alert')).toHaveTextContent('Choose a valid appointment date.')
    expect(savedAppointments().map((item) => item.id)).toEqual(['appointment-keep'])

    fireEvent.change(within(dialog).getByLabelText(/^Date/), { target: { value: dateKey(new Date()) } })
    await user.selectOptions(within(dialog).getByLabelText(/^Start time/), '12:00')
    await user.click(screen.getByRole('button', { name: 'Confirm appointment' }))
    await waitFor(() => expect(savedAppointments()).toHaveLength(2))
    expect(savedAppointments()[1]).toMatchObject({ patientName: 'Bea Cruz', time: '12:00', reason: 'Office visit', status: 'scheduled', source: 'staff' })
  })

  it('keeps an overlapping booking open for Doctor and Attendant and saves an adjacent slot after correction', async () => {
    seedAppointments([appointment({ id: 'original-booking', patientId: 'patient-a', time: '11:00', duration: 45, reason: 'Original synthetic follow-up' })])
    const user = createUser()
    const view = renderDemo()
    await user.click(screen.getByRole('button', { name: 'Schedule appointment' }))
    await user.click(screen.getByRole('button', { name: 'Confirm appointment' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('That time overlaps an existing appointment')
    expect(savedAppointments()).toHaveLength(1)
    await user.selectOptions(screen.getByRole('combobox', { name: /Start time/ }), '12:00')
    await user.click(screen.getByRole('button', { name: 'Confirm appointment' }))
    await waitFor(() => expect(savedAppointments()).toHaveLength(2))
    view.unmount()

    render(<App />)
    await signIntoDemo(user, 'Attendant')
    await user.click(screen.getByRole('button', { name: 'Book appointment' }))
    const dialog = within(screen.getByRole('dialog', { name: 'Book an appointment' }))
    await user.selectOptions(dialog.getByRole('combobox', { name: /^Patient/ }), 'patient-b')
    await user.type(dialog.getByRole('textbox', { name: 'Visit type' }), 'Synthetic reception booking')
    await user.click(dialog.getByRole('button', { name: 'Confirm appointment' }))
    expect(await dialog.findByRole('alert')).toHaveTextContent('That time overlaps an existing appointment')
    await user.selectOptions(dialog.getByRole('combobox', { name: /^Start time/ }), '13:00')
    await user.click(dialog.getByRole('button', { name: 'Confirm appointment' }))
    expect(await within(screen.getByRole('region', { name: 'Today’s appointments' })).findByText('Synthetic reception booking')).toBeVisible()
    expect(savedAppointments()).toHaveLength(3)
  })

  it('navigates between week and day calendar views and across dates', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 10, 9, 9, 0, 0))
    seedAppointments([
      appointment({ id: 'mon', patientId: 'patient-a', date: '2026-11-09', time: '09:00', reason: 'Monday follow-up' }),
      appointment({ id: 'wed', patientId: 'patient-b', date: '2026-11-11', time: '10:00', reason: 'Wednesday review' }),
      appointment({ id: 'next-mon', patientId: 'patient-a', date: '2026-11-16', time: '11:00', reason: 'Next week visit' }),
    ])
    const user = createUser()
    renderDemo()
    await user.click(within(screen.getByRole('navigation', { name: 'Main navigation' })).getByRole('button', { name: /^Appointments/ }))

    expect(await screen.findByText('2 appointments this work week')).toBeInTheDocument()
    expect(screen.getAllByText(/Monday follow-up/).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/Wednesday review/).length).toBeGreaterThan(0)
    expect(screen.queryByText(/Next week visit/)).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Next week' }))
    expect(await screen.findByText('1 appointment this work week')).toBeInTheDocument()
    expect(screen.getAllByText(/Next week visit/).length).toBeGreaterThan(0)

    await user.click(screen.getByRole('button', { name: 'Today' }))
    expect(await screen.findByText('2 appointments this work week')).toBeInTheDocument()

    await user.selectOptions(screen.getByRole('combobox', { name: 'Calendar view' }), 'day')
    expect(screen.getByRole('heading', { name: 'Day schedule' })).toBeInTheDocument()
    expect(await screen.findByText('1 appointment on this day')).toBeInTheDocument()
    expect(screen.queryByText(/Wednesday review/)).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Next day' }))
    await user.click(screen.getByRole('button', { name: 'Next day' }))
    expect((await screen.findAllByText(/Wednesday review/)).length).toBeGreaterThan(0)
    await user.click(screen.getByRole('button', { name: 'Previous day' }))
    await user.click(screen.getByRole('button', { name: 'Previous day' }))
    expect((await screen.findAllByText(/Monday follow-up/)).length).toBeGreaterThan(0)
  })

  it('refreshes today’s dashboard schedule across midnight without reload', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    vi.setSystemTime(new Date(2026, 10, 9, 23, 59, 45))
    seedAppointments([
      appointment({ id: 'mon', patientId: 'patient-a', date: '2026-11-09', time: '09:00', reason: 'Monday follow-up' }),
      appointment({ id: 'tue', patientId: 'patient-b', date: '2026-11-10', time: '10:00', reason: 'Tuesday consultation' }),
    ])
    renderDemo()
    expect(await screen.findByText('Monday follow-up')).toBeInTheDocument()
    expect(screen.queryByText('Tuesday consultation')).not.toBeInTheDocument()

    await act(async () => {
      vi.setSystemTime(new Date(2026, 10, 10, 0, 0, 15))
      vi.advanceTimersByTime(30_000)
    })
    // The clock tick is faked, so wait with Vitest's real-timer polling rather than Testing Library's interval.
    await vi.waitFor(() => expect(screen.queryByText('Monday follow-up')).not.toBeInTheDocument())
    await vi.waitFor(() => expect(screen.getByText('Tuesday consultation')).toBeInTheDocument())
  })
})

describe('SRS APT-07 to APT-09: online booking', () => {
  const tomorrow = '2026-11-10'
  const today = '2026-11-09'
  const sofiaChart = () => patient({ id: 'p-1001', name: 'Sofia Reyes', initials: 'SR', patientNumber: 'PT-10482', phone: '0917-555-0142', email: 'sofia.reyes@example.test', birthDate: '1994-05-12' })
  const bookingRegion = () => within(screen.getByRole('region', { name: 'Book online' }))

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 10, 9, 9, 0, 0))
  })

  async function openOnlineBookingFor(user: ReturnType<typeof createUser>, date: string) {
    renderDemo()
    await user.click(within(screen.getByRole('navigation', { name: 'Main navigation' })).getByRole('button', { name: /^Appointments/ }))
    const panel = within(screen.getByRole('region', { name: 'Online booking' }))
    fireEvent.change(panel.getByLabelText('Online booking date'), { target: { value: date } })
    return panel
  }

  it('keeps the selected date intact when cleared on both the doctor and patient online booking panels', async () => {
    localStorage.setItem(storageKeys.patients, JSON.stringify([sofiaChart(), secondPatient()]))
    testClinic.handle('PUT', '/api/booking-days', JSON.stringify({ dates: [tomorrow] }))
    const user = createUser()

    const doctor = await openOnlineBookingFor(user, tomorrow)
    fireEvent.change(doctor.getByLabelText('Online booking date'), { target: { value: '' } })
    expect(doctor.getByLabelText('Online booking date')).toHaveValue(tomorrow)
    cleanup()

    render(<App />)
    await signIntoDemo(user, 'Patient')
    const dateInput = bookingRegion().getByLabelText('Date', { exact: true })
    fireEvent.change(dateInput, { target: { value: tomorrow } })
    fireEvent.change(dateInput, { target: { value: '' } })
    expect(dateInput).toHaveValue(tomorrow)
    expect(await bookingRegion().findByRole('button', { name: /11:00 AM · Open/ })).toBeEnabled()
  })

  it('lets a doctor open and stop online booking for a day, and lets Sofia book an open slot', async () => {
    localStorage.setItem(storageKeys.patients, JSON.stringify([sofiaChart(), secondPatient()]))
    const user = createUser()
    const doctor = await openOnlineBookingFor(user, tomorrow)
    await user.click(doctor.getByRole('button', { name: 'Accept online bookings for this day' }))
    await waitFor(() => expect(testClinic.state.bookingDays).toEqual([tomorrow]))
    cleanup()

    render(<App />)
    await signIntoDemo(user, 'Patient')
    fireEvent.change(bookingRegion().getByLabelText('Date', { exact: true }), { target: { value: tomorrow } })
    await user.click(await bookingRegion().findByRole('button', { name: /11:00 AM · Open/ }))
    await user.type(bookingRegion().getByLabelText(/Reason for visit/), 'Follow-up on blood pressure')
    await user.click(bookingRegion().getByRole('button', { name: 'Confirm booking' }))
    expect(await bookingRegion().findByRole('status')).toHaveTextContent(/Booked for .*11:00 AM.*Reference/)
    expect(savedAppointments()).toEqual([expect.objectContaining({
      patientName: 'Sofia Reyes', date: tomorrow, time: '11:00', duration: 30, status: 'scheduled', source: 'online', reason: 'Online booking · Follow-up on blood pressure',
    })])
    cleanup()

    const doctorAgain = await openOnlineBookingFor(user, tomorrow)
    await user.click(await doctorAgain.findByRole('button', { name: 'Stop online bookings for this day' }))
    await waitFor(() => expect(testClinic.state.bookingDays).toEqual([]))
  })

  it('hides other patient names, enforces open-day and passed-time limits, and refuses a second booking the same day', async () => {
    localStorage.setItem(storageKeys.patients, JSON.stringify([sofiaChart(), secondPatient()]))
    testClinic.handle('PUT', '/api/booking-days', JSON.stringify({ dates: [today] }))
    seedAppointments([
      appointment({ id: 'a-bea', patientId: 'patient-b', date: tomorrow, time: '10:00', duration: 30 }),
      appointment({ id: 'a-sofia', patientId: 'p-1001', date: tomorrow, time: '09:00', duration: 30 }),
    ])
    const user = createUser()
    render(<App />)
    await signIntoDemo(user, 'Patient')

    expect(await bookingRegion().findByRole('button', { name: /9:00 AM · Passed/ })).toBeDisabled()
    expect(bookingRegion().getByRole('button', { name: /9:30 AM · Open/ })).toBeEnabled()

    fireEvent.change(bookingRegion().getByLabelText('Date', { exact: true }), { target: { value: tomorrow } })
    expect(await bookingRegion().findByRole('button', { name: /10:00 AM · Booked/ })).toBeDisabled()
    expect(bookingRegion().getByRole('button', { name: /11:00 AM · Not open online/ })).toBeDisabled()
    expect(bookingRegion().getByText(/not accepting online bookings on this day/)).toBeInTheDocument()
    expect(screen.queryByText(/Bea Cruz/)).not.toBeInTheDocument()
    // Regression: the patient view used to download every booking, names included, and hide them on screen. It now
    // reads only names-free routes, so no other patient's details reach this device at all.
    const read = testClinic.state.requests.map((item) => `${item.method} ${item.path}`)
    expect(read).toContain('GET /api/availability')
    expect(read).toContain('POST /api/appointments/mine')
    expect(read).toContain('GET /api/queue/today/summary')
    expect(read).not.toContain('GET /api/appointments')
    expect(read).not.toContain('GET /api/queue/today')

    testClinic.handle('PUT', '/api/booking-days', JSON.stringify({ dates: [today, tomorrow] }))
    cleanup()
    render(<App />)
    await signIntoDemo(user, 'Patient')
    fireEvent.change(bookingRegion().getByLabelText('Date', { exact: true }), { target: { value: tomorrow } })
    await user.click(await bookingRegion().findByRole('button', { name: /11:00 AM · Open/ }))
    await user.click(bookingRegion().getByRole('button', { name: 'Confirm booking' }))
    expect(await bookingRegion().findByRole('alert')).toHaveTextContent('You already have an appointment on this day.')
    expect(savedAppointments()).toHaveLength(2)
  })

  describe('patient booking card presentation', () => {
    async function openPatientBooking(options: { accepting?: string[]; appointments?: ReturnType<typeof appointment>[] } = {}) {
      localStorage.setItem(storageKeys.patients, JSON.stringify([sofiaChart(), secondPatient()]))
      testClinic.handle('PUT', '/api/booking-days', JSON.stringify({ dates: options.accepting ?? [tomorrow] }))
      if (options.appointments) seedAppointments(options.appointments)
      const user = createUser()
      render(<App />)
      await signIntoDemo(user, 'Patient')
      fireEvent.change(bookingRegion().getByLabelText('Date', { exact: true }), { target: { value: tomorrow } })
      await bookingRegion().findByRole('button', { name: /11:00 AM · Open/ })
      return user
    }

    it('shows a selection summary with the long date and visit length, and marks only the chosen slot as pressed', async () => {
      const user = await openPatientBooking()
      expect(bookingRegion().queryByText('Your selection')).not.toBeInTheDocument()

      await user.click(bookingRegion().getByRole('button', { name: /11:00 AM · Open/ }))

      expect(bookingRegion().getByText('Your selection')).toBeInTheDocument()
      expect(bookingRegion().getByText('Tuesday, November 10, 2026')).toBeInTheDocument()
      expect(bookingRegion().getByText('11:00 AM · 30 min')).toBeInTheDocument()
      expect(bookingRegion().getByRole('button', { name: /11:00 AM · Open/ })).toHaveAttribute('aria-pressed', 'true')
      expect(bookingRegion().getByRole('button', { name: /11:30 AM · Open/ })).toHaveAttribute('aria-pressed', 'false')

      await user.click(bookingRegion().getByRole('button', { name: /11:30 AM · Open/ }))
      expect(bookingRegion().getByText('11:30 AM · 30 min')).toBeInTheDocument()
      expect(bookingRegion().queryByText('11:00 AM · 30 min')).not.toBeInTheDocument()
      expect(bookingRegion().getByRole('button', { name: /11:00 AM · Open/ })).toHaveAttribute('aria-pressed', 'false')
      expect(bookingRegion().getByRole('button', { name: /11:30 AM · Open/ })).toHaveAttribute('aria-pressed', 'true')
    })

    it('explains each time state in a labelled legend', async () => {
      await openPatientBooking()
      const legend = within(bookingRegion().getByRole('list', { name: 'What each time means' }))
      expect(legend.getAllByRole('listitem').map((item) => item.textContent)).toEqual(['Open', 'Selected', 'Booked', 'Passed or not open'])
    })

    it('shows an accepting or not accepting pill that follows the chosen day', async () => {
      await openPatientBooking({ accepting: [tomorrow] })
      expect(bookingRegion().getByText('Accepting bookings')).toBeInTheDocument()
      expect(bookingRegion().queryByText('Not accepting bookings')).not.toBeInTheDocument()

      fireEvent.change(bookingRegion().getByLabelText('Date', { exact: true }), { target: { value: today } })
      expect(bookingRegion().getByText('Not accepting bookings')).toBeInTheDocument()
      expect(bookingRegion().queryByText('Accepting bookings')).not.toBeInTheDocument()
    })

    it('lists an upcoming appointment with a decorative date tile and its status badge, and ignores cancelled or other patients’ visits', async () => {
      await openPatientBooking({ appointments: [
        appointment({ id: 'mine', patientId: 'p-1001', date: tomorrow, time: '14:00', status: 'confirmed', reason: 'Synthetic review' }),
        appointment({ id: 'mine-cancelled', patientId: 'p-1001', date: '2026-11-12', time: '10:00', status: 'cancelled', reason: 'Cancelled synthetic visit' }),
        appointment({ id: 'theirs', patientId: 'patient-b', date: '2026-11-13', time: '10:00', reason: 'Someone else’s visit' }),
      ] })

      await bookingRegion().findByText('Tuesday, November 10, 2026')
      const row = (await bookingRegion().findByText('Tuesday, November 10, 2026')).closest('li')!
      expect(row.parentElement!.querySelectorAll(':scope > li')).toHaveLength(1)
      const item = within(row)
      expect(item.getByText('Tuesday, November 10, 2026')).toBeInTheDocument()
      expect(item.getByText('2:00 PM · Synthetic review')).toBeInTheDocument()
      expect(item.getByText('Confirmed')).toBeInTheDocument()
      const tile = row.querySelector('time')!
      expect(tile).toHaveAttribute('aria-hidden', 'true')
      expect(tile).toHaveAttribute('datetime', tomorrow)
      expect(tile).toHaveTextContent('Nov10')
      expect(bookingRegion().queryByText(/Cancelled synthetic visit/)).not.toBeInTheDocument()
      expect(bookingRegion().queryByText(/Someone else/)).not.toBeInTheDocument()
    })

    it('announces a confirmed booking as a status and a refused booking as an alert', async () => {
      const user = await openPatientBooking({ accepting: [today, tomorrow] })
      expect(bookingRegion().queryByRole('status')).not.toBeInTheDocument()
      expect(bookingRegion().queryByRole('alert')).not.toBeInTheDocument()

      await user.click(bookingRegion().getByRole('button', { name: /11:00 AM · Open/ }))
      await user.click(bookingRegion().getByRole('button', { name: 'Confirm booking' }))
      expect(await bookingRegion().findByRole('status')).toHaveTextContent(/Booked for .*11:00 AM.*Reference/)
      expect(bookingRegion().queryByRole('alert')).not.toBeInTheDocument()
      expect(savedAppointments()).toHaveLength(1)

      await user.click(bookingRegion().getByRole('button', { name: /11:30 AM · Open/ }))
      expect(bookingRegion().queryByRole('status')).not.toBeInTheDocument()
      await user.click(bookingRegion().getByRole('button', { name: 'Confirm booking' }))
      expect(await bookingRegion().findByRole('alert')).toHaveTextContent('You already have an appointment on this day.')
      expect(bookingRegion().queryByRole('status')).not.toBeInTheDocument()
      expect(savedAppointments()).toHaveLength(1)
    })
  })
})

describe('server-backed booking: conflicts, live updates, and an unreachable server', () => {
  const tomorrow = '2026-11-10'
  const bookingRegion = () => within(screen.getByRole('region', { name: 'Book online' }))

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 10, 9, 9, 0, 0))
  })

  it('shows the server’s refusal when the doctor closes online booking while the patient is choosing a time', async () => {
    localStorage.setItem(storageKeys.patients, JSON.stringify([patient({ id: 'p-1001', name: 'Sofia Reyes', phone: '0917-555-0142', birthDate: '1994-05-12' }), secondPatient()]))
    testClinic.handle('PUT', '/api/booking-days', JSON.stringify({ dates: [tomorrow] }))
    const user = createUser()
    render(<App />)
    await signIntoDemo(user, 'Patient')
    fireEvent.change(bookingRegion().getByLabelText('Date', { exact: true }), { target: { value: tomorrow } })
    await user.click(await bookingRegion().findByRole('button', { name: /11:00 AM · Open/ }))

    // Another device stops online booking for that day before this patient confirms.
    testClinic.handle('PUT', '/api/booking-days', JSON.stringify({ dates: [] }))
    await user.click(bookingRegion().getByRole('button', { name: 'Confirm booking' }))
    expect(await bookingRegion().findByRole('alert')).toHaveTextContent('Dr. Reyes is not accepting online bookings on that date.')
    expect(savedAppointments()).toHaveLength(0)
  })

  it('shows a booking another device made on the calendar after the next poll, without a reload', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    vi.setSystemTime(new Date(2026, 10, 9, 9, 0, 0))
    const user = createUser()
    renderDemo()
    await user.click(within(screen.getByRole('navigation', { name: 'Main navigation' })).getByRole('button', { name: /^Appointments/ }))
    expect(await screen.findByText('0 appointments this work week')).toBeInTheDocument()

    testClinic.seedAppointment({ name: 'Remote Patient', birthDate: '1985-03-03', phone: '0917 555 0000', date: '2026-11-09', time: '14:00', duration: 30, reason: 'Booked elsewhere', source: 'staff' })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000)
    })
    await vi.waitFor(() => expect(screen.getAllByText(/Remote Patient/).length).toBeGreaterThan(0))
    expect(screen.getByText('1 appointment this work week')).toBeInTheDocument()
  })

  it('shows a banner and no calendar when the server is unreachable, and loads the calendar on retry', async () => {
    const user = createUser()
    renderDemo()
    // The overview reads today's schedule first; the failure is aimed at the calendar's own read.
    expect(await screen.findByText('Your schedule is clear')).toBeInTheDocument()
    testClinic.failNext('GET', '/api/appointments')
    await user.click(within(screen.getByRole('navigation', { name: 'Main navigation' })).getByRole('button', { name: /^Appointments/ }))
    const banner = await screen.findByRole('alert')
    expect(banner).toHaveTextContent('The calendar can’t be loaded')
    expect(screen.queryByText(/appointments? this work week/)).not.toBeInTheDocument()

    await user.click(within(banner).getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('0 appointments this work week')).toBeInTheDocument()
  })

  it('does not let the doctor change online booking days while they cannot be read, and says why', async () => {
    const user = createUser()
    testClinic.failNext('GET', '/api/booking-days')
    renderDemo()
    await user.click(within(screen.getByRole('navigation', { name: 'Main navigation' })).getByRole('button', { name: /^Appointments/ }))
    const panel = within(screen.getByRole('region', { name: 'Online booking' }))
    expect(await panel.findByRole('alert')).toHaveTextContent('Online booking days can’t be loaded')
    fireEvent.change(panel.getByLabelText('Online booking date'), { target: { value: tomorrow } })
    expect(panel.getByRole('button', { name: 'Accept online bookings for this day' })).toBeDisabled()
  })

  it('tells the patient the booked times cannot be shown, rather than showing every time as open', async () => {
    localStorage.setItem(storageKeys.patients, JSON.stringify([patient({ id: 'p-1001', name: 'Sofia Reyes', phone: '0917-555-0142', birthDate: '1994-05-12' }), secondPatient()]))
    testClinic.handle('PUT', '/api/booking-days', JSON.stringify({ dates: [tomorrow] }))
    testClinic.failNext('GET', '/api/availability')
    const user = createUser()
    render(<App />)
    await signIntoDemo(user, 'Patient')
    fireEvent.change(bookingRegion().getByLabelText('Date', { exact: true }), { target: { value: tomorrow } })
    expect(await bookingRegion().findByRole('alert')).toHaveTextContent('Booked times can’t be loaded')
    expect(bookingRegion().queryByRole('button', { name: /Open/ })).not.toBeInTheDocument()
    await user.click(bookingRegion().getByRole('button', { name: 'Try again' }))
    expect(await bookingRegion().findByRole('button', { name: /11:00 AM · Open/ })).toBeEnabled()
  })
})
