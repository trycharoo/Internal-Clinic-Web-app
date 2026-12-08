# Login hero images

The sign-in screen uses four bundled photographs. Wide screens rotate through all four over the full-height hero every 6 seconds. On narrow screens (tablet/phone) there is no rotation: the three consultation photographs stack statically to fill the whole background, and the clinic interior is hidden.

| File | Shows | Used on |
| --- | --- | --- |
| [`clinic-hero.jpg`](clinic-hero.jpg) | Empty clinic reception interior | Wide screens (first slide) |
| [`clinic-consultation-tablet.jpg`](clinic-consultation-tablet.jpg) | Doctor with a tablet talking with a patient | Wide rotation; top narrow strip |
| [`clinic-consultation-desk.jpg`](clinic-consultation-desk.jpg) | Doctor smiling across a desk from a patient | Wide rotation; middle narrow strip |
| [`clinic-consultation-interview.jpg`](clinic-consultation-interview.jpg) | Doctor interviewing a young patient at a table | Wide rotation; bottom narrow strip |

To change an image, replace its file keeping the same name (landscape JPEG, roughly 1600px wide), or update the `heroSlides` list in [`LoginPage.tsx`](../../src/LoginPage.tsx). Keep the clinic interior first: wide screens start on it, and the layout needs quiet space behind the headline and form. On narrow screens each consultation photo is cropped to a wide strip (the top third of the screen each), so keep faces in the upper-middle of each frame.

## Provenance

`clinic-hero.jpg` was generated with the built-in `imagegen` tool for this project. It depicts a fictional clinic interior and contains no actual patient imagery. The generated PNG was exported as this local JPEG for the website.

Generation prompt:

```text
Use case: photorealistic-natural. Asset type: full-bleed background hero photograph for a premium Philippine clinic login website, landscape 16:9. Primary request: a tranquil, sunlit modern boutique primary care clinic reception interior, inviting and human, understated premium editorial architectural photography. Composition: wide view, striking sculptural warm-white plaster reception counter in the LEFT third, light oak joinery, sage upholstered bench at far left, leafy tropical indoor plant, generous warm off-white textured walls and soft daylight and leaf shadows; center and RIGHT half are soft quiet architectural negative space to support a floating website login card and white text over the left. Camera at eye level 35mm lens, tangible materials, restrained natural palette of warm cream, honey oak and soft sage, subtle film grain, authentic high-end architecture magazine photo. No people, no text, no signage, no logo, no watermark, no medical instruments, no screens, no decorative graphic overlays. The room is a realistic small welcoming clinic, not a luxury hotel or hospital corridor. Photo only; do not draw a website or UI.
```

The three consultation photographs are stock photos from [Pexels](https://www.pexels.com/license/), downloaded at 1600px wide, re-exported as JPEG (which strips their EXIF metadata), and used under the Pexels License (free to use; attribution is not required):

- `clinic-consultation-tablet.jpg` — [A Doctor Talking to a Patient while Holding a Tablet](https://www.pexels.com/photo/a-doctor-talking-to-a-patient-while-holding-a-tablet-4266936/) (photo 4266936)
- `clinic-consultation-desk.jpg` — [A Doctor Talking the Patient](https://www.pexels.com/photo/a-doctor-talking-the-patient-7579831/) (photo 7579831)
- `clinic-consultation-interview.jpg` — [Doctor in White Lab Coat Sitting in Front Of Little Girl and Listening](https://www.pexels.com/photo/doctor-in-white-lab-coat-sitting-in-front-of-little-girl-and-listening-5998443/) (photo 5998443)

See [AUTH-01 in the SRS](../../../../docs/SRS.md) for the sign-in behavior.
