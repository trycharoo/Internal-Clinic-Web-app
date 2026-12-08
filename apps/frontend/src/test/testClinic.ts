import { createFakeClinicApi } from './fakeClinicApi'

// The clinic server used by component tests. setup.ts resets it before each test.
export const testClinic = createFakeClinicApi()
