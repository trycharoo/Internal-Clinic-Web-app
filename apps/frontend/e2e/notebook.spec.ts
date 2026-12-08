import { expect, openChart, test } from './support'

// A landscape tablet with a touch screen. Taps in this browser are touch pointer events, as on an iPad or Android tablet.
test.use({ viewport: { width: 1180, height: 820 }, hasTouch: true })

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-11-09T01:00:00Z'))
  await page.goto('/')
})

test('VIS-05: on a tablet, visit notes open as a full-screen notebook page that saves to the chart and survives reload', async ({ page }) => {
  await page.getByRole('button', { name: 'Explore demo workspace' }).click()
  await openChart(page, 'Sofia Reyes')
  await page.locator('.chart-tabs').getByRole('button', { name: /^Visit notes/ }).click()

  await page.getByLabel(/^Interview notes/).tap()
  const notebook = page.getByRole('dialog', { name: 'Interview notes notebook' })
  await expect(notebook).toBeVisible()
  const sheet = await notebook.boundingBox()
  expect(sheet!.height).toBeGreaterThan(700)
  const notebookPage = notebook.getByRole('textbox', { name: 'Interview notes, notebook page' })
  await expect(notebookPage).toBeFocused()
  await notebookPage.fill('')
  await notebookPage.pressSequentially('Tablet note written in the notebook')
  await notebook.getByRole('button', { name: 'Done' }).tap()
  await expect(notebook).toBeHidden()
  await expect(page.getByLabel(/^Interview notes/)).toHaveValue('Tablet note written in the notebook')

  await page.getByLabel(/^Signs/).tap()
  const signs = page.getByRole('dialog', { name: 'Signs notebook' })
  await signs.getByRole('textbox', { name: 'Signs, notebook page' }).pressSequentially('Clear lungs')
  await signs.getByRole('button', { name: 'Done' }).tap()

  // A mouse click keeps the ordinary inline field.
  await page.getByLabel('Assessment / diagnosis').fill('Tablet visit')
  await page.getByLabel(/^Symptoms/).click()
  await expect(page.getByRole('dialog', { name: 'Symptoms notebook' })).toHaveCount(0)

  await page.getByRole('button', { name: 'Save visit to chart' }).tap()
  await expect(page.getByRole('heading', { name: 'Medical history', exact: true })).toBeVisible()
  await page.reload()
  await page.getByRole('button', { name: 'Explore demo workspace' }).click()
  await openChart(page, 'Sofia Reyes')
  await page.locator('.chart-tabs').getByRole('button', { name: /^Medical history/ }).click()
  await expect(page.getByText('Tablet note written in the notebook', { exact: true })).toBeVisible()
  await expect(page.getByText('Clear lungs')).toBeVisible()
})

test('VIS-05: on a tablet, the Write page keeps handwriting as written, saves it with the visit, and shows it after reload', async ({ page }) => {
  await page.getByRole('button', { name: 'Explore demo workspace' }).click()
  await openChart(page, 'Sofia Reyes')
  await page.locator('.chart-tabs').getByRole('button', { name: /^Visit notes/ }).click()

  await page.getByLabel(/^Signs/).tap()
  const notebook = page.getByRole('dialog', { name: 'Signs notebook' })
  await notebook.getByRole('button', { name: 'Write' }).tap()
  const writingPage = notebook.getByRole('application', { name: 'Signs, handwriting page' })
  await expect(writingPage).toBeVisible()
  await expect(notebook.getByRole('textbox')).toHaveCount(0)

  // Two strokes, written with a stylus-like pointer (a mouse drag here; the page draws for pen, finger, or mouse).
  const box = (await writingPage.boundingBox())!
  for (const row of [0, 1]) {
    await page.mouse.move(box.x + 120, box.y + 60 + row * 50)
    await page.mouse.down()
    for (let step = 1; step <= 12; step += 1) await page.mouse.move(box.x + 120 + step * 25, box.y + 60 + row * 50 + (step % 2) * 14)
    await page.mouse.up()
  }
  await expect(writingPage.locator('path.ink-stroke')).toHaveCount(2)
  await notebook.getByRole('button', { name: 'Done' }).tap()
  await expect(page.getByRole('img', { name: 'Handwritten signs' })).toBeVisible()
  await expect(page.getByLabel(/^Signs/)).toHaveValue('')

  await page.getByRole('button', { name: 'Save visit to chart' }).tap()
  await expect(page.getByRole('heading', { name: 'Medical history', exact: true })).toBeVisible()
  await page.reload()
  await page.getByRole('button', { name: 'Explore demo workspace' }).click()
  await openChart(page, 'Sofia Reyes')
  await page.locator('.chart-tabs').getByRole('button', { name: /^Medical history/ }).click()
  const saved = page.getByRole('img', { name: 'Handwritten signs' }).first()
  await expect(saved).toBeVisible()
  await expect(saved.locator('path.ink-stroke')).toHaveCount(2)
})
