import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { testClinic } from './test/testClinic'
import { createUser, seedQueue, seedBaseStorage, signIntoDemo } from './test/helpers'

// The patient's phone opens ?queue=<token>. The page reads whether check-in is allowed, posts the form, and shows the
// ticket number and lane, then the number being served from the names-free summary. It never reads the queue itself, so
// other patients' details cannot appear on it.

const TOKEN = 'test-daily-token'

function openCheckIn(token = TOKEN) {
  window.history.replaceState({}, '', `/?queue=${token}`)
  return render(<App />)
}

async function fillForm(user: ReturnType<typeof createUser>, { name = 'Ana Cruz', phone = '0917 000 0001', birthDate = '1990-05-10' } = {}) {
  await user.type(await screen.findByRole('textbox', { name: /Full name/ }), name)
  await user.type(screen.getByRole('textbox', { name: /Phone number/ }), phone)
  fireEvent.change(document.querySelector<HTMLInputElement>('input[type="date"]')!, { target: { value: birthDate } })
  await user.selectOptions(screen.getByRole('combobox', { name: /Sex/ }), 'Female')
  await user.selectOptions(screen.getByRole('combobox', { name: /Allergy status/ }), 'none')
}

beforeEach(() => {
  seedBaseStorage()
})

afterEach(() => {
  window.history.replaceState({}, '', '/')
})

describe('SRS QUE-01 and QUE-02: public QR check-in against the clinic server', () => {
  it('shows the ticket number and lane prominently after a successful check-in', async () => {
    seedQueue({})
    const user = createUser()
    openCheckIn()
    await fillForm(user)
    await user.click(screen.getByRole('button', { name: 'Get my queue number' }))

    const receipt = await screen.findByTestId('check-in-receipt')
    expect(within(receipt).getByText('R-001')).toHaveClass('queue-ticket-number')
    expect(receipt).toHaveTextContent('Regular (adult)')
    expect(receipt).toHaveTextContent('Keep this screen open')
    expect(testClinic.state.tickets).toEqual([expect.objectContaining({ number: 'R-001', name: 'Ana Cruz' })])
  })

  it('numbers a senior in the priority lane and shows that lane', async () => {
    seedQueue({})
    const user = createUser()
    openCheckIn()
    await fillForm(user, { birthDate: '1950-02-03' })
    await user.click(screen.getByRole('button', { name: 'Get my queue number' }))
    expect(await screen.findByTestId('check-in-receipt')).toHaveTextContent('P-001')
    expect(screen.getByTestId('check-in-receipt')).toHaveTextContent('Priority (senior & pediatric)')
  })

  it('returns the same ticket for a repeat check-in with the same identity, without a new number', async () => {
    seedQueue({})
    const user = createUser()
    openCheckIn()
    await fillForm(user)
    await user.click(screen.getByRole('button', { name: 'Get my queue number' }))
    expect(await screen.findByTestId('check-in-receipt')).toHaveTextContent('R-001')
    expect(testClinic.state.tickets).toHaveLength(1)
  })

  it('shows nothing from the queue: no other patient’s name, and the queue is never requested', async () => {
    seedQueue({ entries: [{ id: 'q-other', number: 'R-009', name: 'Other Patient', joinedAt: new Date().toISOString(), status: 'waiting' }] })
    const user = createUser()
    openCheckIn()
    expect(await screen.findByRole('textbox', { name: /Full name/ })).toBeInTheDocument()
    expect(screen.queryByText(/Other Patient/)).not.toBeInTheDocument()
    await fillForm(user)
    await user.click(screen.getByRole('button', { name: 'Get my queue number' }))
    expect(await screen.findByTestId('check-in-receipt')).toBeInTheDocument()
    expect(screen.queryByText(/Other Patient/)).not.toBeInTheDocument()
    expect(testClinic.state.requests.some((request) => request.path === '/api/queue/today')).toBe(false)
  })

  it('shows the current queue number beside the patient’s own number, without the serving patient’s name', async () => {
    seedQueue({ entries: [{ id: 'q-serving', number: 'R-004', name: 'Serving Patient', joinedAt: new Date().toISOString(), status: 'called' }] })
    const user = createUser()
    openCheckIn()
    await fillForm(user)
    await user.click(screen.getByRole('button', { name: 'Get my queue number' }))

    const receipt = await screen.findByTestId('check-in-receipt')
    expect(receipt).toHaveTextContent('Your queue number')
    const own = receipt.querySelector('.queue-ticket-number')!.textContent
    expect(own).toMatch(/^R-\d{3}$/)
    expect(own).not.toBe('R-004')
    const current = within(receipt).getByTestId('current-queue-number')
    expect(current).toHaveTextContent('Current queue number')
    await waitFor(() => expect(current).toHaveTextContent('R-004'))
    expect(current).not.toHaveTextContent('your turn')
    expect(screen.queryByText(/Serving Patient/)).not.toBeInTheDocument()
    expect(testClinic.state.requests.some((request) => request.path === '/api/queue/today/summary')).toBe(true)
    expect(testClinic.state.requests.some((request) => request.path === '/api/queue/today')).toBe(false)
  })

  it('does not read the queue summary before the patient has checked in', async () => {
    seedQueue({})
    openCheckIn()
    expect(await screen.findByRole('textbox', { name: /Full name/ })).toBeInTheDocument()
    expect(testClinic.state.requests.some((request) => request.path === '/api/queue/today/summary')).toBe(false)
  })

  it('says no one is being served yet when the doctor has not called anyone', async () => {
    seedQueue({})
    const user = createUser()
    openCheckIn()
    await fillForm(user)
    await user.click(screen.getByRole('button', { name: 'Get my queue number' }))
    const current = await screen.findByTestId('current-queue-number')
    await waitFor(() => expect(current).toHaveTextContent('No one yet'))
  })

  it('updates the current number as the line moves and tells the patient when it is their turn', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    seedQueue({})
    const user = createUser()
    openCheckIn()
    await fillForm(user)
    await user.click(screen.getByRole('button', { name: 'Get my queue number' }))
    const current = await screen.findByTestId('current-queue-number')
    await waitFor(() => expect(current).toHaveTextContent('No one yet'))

    const [ticket] = testClinic.state.tickets
    testClinic.handle('PATCH', `/api/queue/${ticket.id}`, JSON.stringify({ status: 'called' }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000)
    })
    await waitFor(() => expect(current).toHaveTextContent('R-001'))
    expect(current).toHaveTextContent('It’s your turn. Please proceed to the doctor.')
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('It’s your turn')
    expect(screen.getByTestId('check-in-receipt')).toHaveClass('is-your-turn')
    vi.useRealTimers()
  })

  it('keeps the patient’s number and says the current number is unavailable when the summary cannot be read', async () => {
    seedQueue({})
    testClinic.failNext('GET', '/api/queue/today/summary')
    const user = createUser()
    openCheckIn()
    await fillForm(user)
    await user.click(screen.getByRole('button', { name: 'Get my queue number' }))
    const receipt = await screen.findByTestId('check-in-receipt')
    const current = within(receipt).getByTestId('current-queue-number')
    await waitFor(() => expect(current).toHaveTextContent('Unavailable'))
    expect(current).toHaveTextContent('Your number is kept.')
    expect(receipt).toHaveTextContent('R-001')
  })

  it('says the link is not valid for an unknown token, with no form', async () => {
    seedQueue({})
    openCheckIn('not-the-token')
    expect(await screen.findByRole('alert')).toHaveTextContent('This check-in link isn’t valid')
    expect(screen.queryByRole('textbox', { name: /Full name/ })).not.toBeInTheDocument()
  })

  it('says the link is not valid for a rotated token', async () => {
    seedQueue({})
    testClinic.handle('POST', '/api/intake/today', JSON.stringify({ action: 'rotate' }))
    openCheckIn()
    expect(await screen.findByRole('alert')).toHaveTextContent('This check-in link isn’t valid')
  })

  it('explains that check-in is paused, with no form', async () => {
    seedQueue({ isOpen: false })
    openCheckIn()
    expect(await screen.findByText('Check-in is paused')).toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: /Full name/ })).not.toBeInTheDocument()
  })

  it('explains that the day’s check-in has ended, with no form', async () => {
    seedQueue({ ended: true })
    openCheckIn()
    expect(await screen.findByText('Check-in for today has ended')).toBeInTheDocument()
  })

  it('explains that check-in has closed at the closing time, with no form', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 10, 9, 10, 0, 0))
    seedQueue({ closesAt: '08:00' })
    openCheckIn()
    expect(await screen.findByText('Check-in has closed for today')).toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: /Full name/ })).not.toBeInTheDocument()
  })

  it('stops a form that was open when intake was paused, and explains why nothing was saved', async () => {
    seedQueue({})
    const user = createUser()
    openCheckIn()
    await fillForm(user)
    testClinic.setSession({ isOpen: false })
    await user.click(screen.getByRole('button', { name: 'Get my queue number' }))
    expect(await screen.findByText('Check-in is paused')).toBeInTheDocument()
    expect(testClinic.state.tickets).toHaveLength(0)
  })

  it('keeps the form and explains a rejected entry, without creating a ticket', async () => {
    seedQueue({})
    const user = createUser()
    openCheckIn()
    await fillForm(user, { phone: 'no digits here' })
    await user.click(screen.getByRole('button', { name: 'Get my queue number' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Enter your name, phone, valid date of birth, sex, and allergy details when known.')
    expect(testClinic.state.tickets).toHaveLength(0)
  })

  it('replaces an open form with the notice when intake pauses while the form is still open', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    seedQueue({})
    const user = createUser()
    openCheckIn()
    await fillForm(user)
    testClinic.setSession({ isOpen: false })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000)
    })
    expect(await screen.findByText('Check-in is paused')).toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: /Full name/ })).not.toBeInTheDocument()
    vi.useRealTimers()
  })

  it('shows a visible banner with a retry when the server cannot be reached to read the link', async () => {
    seedQueue({})
    testClinic.failNext('GET', `/api/intake/${TOKEN}`)
    const user = createUser()
    openCheckIn()
    const banner = await screen.findByRole('alert')
    expect(banner).toHaveTextContent('Check-in can’t be loaded')
    expect(banner).toHaveTextContent('cannot be reached right now')
    expect(screen.queryByRole('textbox', { name: /Full name/ })).not.toBeInTheDocument()

    await user.click(within(banner).getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('textbox', { name: /Full name/ })).toBeInTheDocument()
  })

  it('reports a failed submission inline, says nothing was saved, and lets the patient send it again', async () => {
    seedQueue({})
    const user = createUser()
    openCheckIn()
    await fillForm(user)
    testClinic.failNext('POST', `/api/intake/${TOKEN}/check-in`)
    await user.click(screen.getByRole('button', { name: 'Get my queue number' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('cannot be reached right now. Nothing has been saved to the server.')
    expect(screen.getByRole('textbox', { name: /Full name/ })).toHaveValue('Ana Cruz')
    expect(testClinic.state.tickets).toHaveLength(0)

    await user.click(screen.getByRole('button', { name: 'Get my queue number' }))
    expect(await screen.findByTestId('check-in-receipt')).toHaveTextContent('R-001')
  })

  it('makes no change when the form is submitted twice quickly', async () => {
    seedQueue({})
    const user = createUser()
    openCheckIn()
    await fillForm(user)
    const submit = screen.getByRole('button', { name: 'Get my queue number' })
    await act(async () => {
      fireEvent.click(submit)
      fireEvent.click(submit)
    })
    await waitFor(() => expect(screen.getByTestId('check-in-receipt')).toBeInTheDocument())
    expect(testClinic.state.tickets).toHaveLength(1)
  })
})

describe('SRS QUE-04: the patient view keeps the patient’s own number after check-in', () => {
  async function checkInFromPatientView(user: ReturnType<typeof createUser>) {
    window.history.replaceState({}, '', '/')
    render(<App />)
    await signIntoDemo(user, 'Patient')
    await user.click(await screen.findByRole('button', { name: 'Open patient check-in' }))
    await fillForm(user)
    await user.click(screen.getByRole('button', { name: 'Get my queue number' }))
    await screen.findByTestId('check-in-receipt')
    await user.click(screen.getByRole('button', { name: 'Back to clinic' }))
  }

  it('shows only the current queue number and waiting count before the patient checks in', async () => {
    seedQueue({ entries: [{ id: 'q-serving', number: 'R-004', name: 'Serving Patient', joinedAt: new Date().toISOString(), status: 'called' }] })
    const user = createUser()
    window.history.replaceState({}, '', '/')
    render(<App />)
    await signIntoDemo(user, 'Patient')
    const summary = await screen.findByLabelText('Today’s queue')
    await waitFor(() => expect(within(summary).getByTestId('patient-serving-number')).toHaveTextContent('R-004'))
    expect(within(summary).getByTestId('patient-waiting-count')).toHaveTextContent('0')
    expect(screen.queryByTestId('patient-own-ticket')).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Where the line is now' })).toBeInTheDocument()
    expect(screen.queryByText(/Serving Patient/)).not.toBeInTheDocument()
  })

  it('shows "Your queue number" with the lane beside the current number after returning from check-in', async () => {
    seedQueue({})
    const user = createUser()
    await checkInFromPatientView(user)

    expect(window.location.pathname).toBe('/demo/patient')
    const own = await screen.findByTestId('patient-own-ticket')
    expect(own).toHaveTextContent('Your queue number')
    expect(own).toHaveTextContent('R-001')
    expect(own).toHaveTextContent('Regular (adult)')
    await waitFor(() => expect(screen.getByTestId('patient-serving-number')).toHaveTextContent('No one yet'))
    expect(screen.getByRole('heading', { name: 'You’re checked in for today' })).toBeInTheDocument()
    expect(screen.queryByText('It’s your turn. Please proceed to the doctor.')).not.toBeInTheDocument()
  })

  it('tells the patient on the patient view when their number is called', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    seedQueue({})
    const user = createUser()
    await checkInFromPatientView(user)
    await screen.findByTestId('patient-own-ticket')

    const [ticket] = testClinic.state.tickets
    testClinic.handle('PATCH', `/api/queue/${ticket.id}`, JSON.stringify({ status: 'called' }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000)
    })
    await waitFor(() => expect(screen.getByTestId('patient-serving-number')).toHaveTextContent('R-001'))
    expect(screen.getByText('It’s your turn. Please proceed to the doctor.')).toHaveAttribute('role', 'status')
    expect(screen.getByRole('heading', { name: 'It’s your turn' })).toBeInTheDocument()
    vi.useRealTimers()
  })

  it('forgets the number when someone logs in again on this device', async () => {
    seedQueue({})
    const user = createUser()
    await checkInFromPatientView(user)
    await screen.findByTestId('patient-own-ticket')

    await user.click(screen.getByRole('button', { name: 'Log in as' }))
    await signIntoDemo(user, 'Patient')
    await screen.findByLabelText('Today’s queue')
    expect(screen.queryByTestId('patient-own-ticket')).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Check in for today’s visit' })).toBeInTheDocument()
  })
})
