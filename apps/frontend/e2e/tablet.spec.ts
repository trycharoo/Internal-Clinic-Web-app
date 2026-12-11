import { expect, test } from './support'

// The doctor's iPad is the clinic's main device. At tablet portrait width the login must stack the
// story above a centered form (never squeeze the two side by side, and never push the primary
// sign-in action below the first screen), and at tablet landscape it must sit side by side without
// scrolling the sign-in action away. Input text must be at least 16px on touch widths so iPad
// Safari does not auto-zoom when a field is focused.
async function box(page: import('./support').Page, selector: string) {
  return page.locator(selector).evaluate((element) => {
    const rect = element.getBoundingClientRect()
    return { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right, width: rect.width, height: rect.height }
  })
}

test.describe('tablet portrait 768x846', () => {
  test.use({ viewport: { width: 768, height: 846 }, hasTouch: true })

  test('login stacks over a centered form with the sign-in action in the first screen', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-11-09T01:00:00Z'))
    await page.goto('/')

    const story = await box(page, '.login-story')
    const form = await box(page, '.login-main')
    // Stacked: the form starts below the story eyebrow, not beside it, and is centered on the width.
    expect(form.top).toBeGreaterThan(story.top)
    expect(Math.abs(form.left - (768 - form.right))).toBeLessThanOrEqual(2)
    expect(form.width).toBeLessThanOrEqual(560)

    // The primary action is reachable without scrolling at 846px tall.
    const submit = page.getByRole('button', { name: 'Sign in as Doctor' })
    await expect(submit).toBeVisible()
    const submitBox = await box(page, '.login-submit')
    expect(submitBox.bottom).toBeLessThanOrEqual(846)

    // Touch targets and the iOS anti-zoom input size hold at tablet width.
    expect(submitBox.height).toBeGreaterThanOrEqual(48)
    const emailFontSize = await page.getByLabel('Email address', { exact: true }).evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize))
    expect(emailFontSize).toBeGreaterThanOrEqual(16)
    const roleHeight = await box(page, '.login-role.is-selected')
    expect(roleHeight.height).toBeGreaterThanOrEqual(44)

    // Tablet portrait never slides: the three consultation photos stack statically to fill
    // the whole hero background, the main interior is hidden, and there are no dots.
    const slides = page.locator('.login-hero-slide')
    await expect(slides).toHaveCount(4)
    await expect(page.locator('.login-hero-dots')).toBeHidden()
    await expect(page.locator('.login-hero-main')).toBeHidden()
    const strips = [0, 1, 2].map((index) => box(page, `.login-hero-slide:nth-of-type(${index + 2})`))
    const hero = await box(page, '.login-hero')
    const stripBoxes = await Promise.all(strips)
    for (const strip of stripBoxes) expect(Math.abs(strip.height - hero.height / 3)).toBeLessThanOrEqual(2)
    expect(Math.abs(stripBoxes[1].top - (stripBoxes[0].top + stripBoxes[0].height))).toBeLessThanOrEqual(2)
    expect(Math.abs(stripBoxes[2].top - (stripBoxes[1].top + stripBoxes[1].height))).toBeLessThanOrEqual(2)
    await page.clock.runFor(18_000)
    const afterWait = await box(page, '.login-hero-slide:nth-of-type(2)')
    expect(afterWait.top).toBeCloseTo(stripBoxes[0].top, 0)
    await expect(page.locator('.login-hero-dots')).toBeHidden()

    // Signing in still works at this size, and the workspace has no horizontal overflow.
    await page.getByLabel('Email address', { exact: true }).fill('doctor@northstar.demo')
    await page.getByLabel('Password', { exact: true }).fill('DoctorDemo123!')
    await submit.click()
    await expect(page.getByRole('heading', { name: /Good morning, Maya/ })).toBeVisible()
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
    expect(overflow).toBe(true)
  })
})

test.describe('tablet landscape 1024x768', () => {
  test.use({ viewport: { width: 1024, height: 768 }, hasTouch: true })

  test('login sits side by side with the sign-in action in the first screen', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-11-09T01:00:00Z'))
    await page.goto('/')

    const story = await box(page, '.login-story')
    const form = await box(page, '.login-main')
    // Side by side: the form's left edge is to the right of the story's center.
    expect(form.left).toBeGreaterThan(story.left + story.width / 2)

    const submitBox = await box(page, '.login-submit')
    expect(submitBox.bottom).toBeLessThanOrEqual(768)

    // Landscape tablet is a wide screen: the hero slides through all four images with dots.
    await expect(page.locator('.login-hero-dots')).toBeVisible()
    const opacities = await page.locator('.login-hero-slide').evaluateAll((slides) => slides.map((slide) => getComputedStyle(slide).opacity))
    expect(opacities).toEqual(['1', '0', '0', '0'])
    await page.clock.runFor(6_100)
    await expect(page.locator('.login-hero-slide').nth(1)).toHaveClass(/is-active/)

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
    expect(overflow).toBe(true)
  })
})
