// The time clock (build step 6; docs/plans/time-clock.md). Part 1: the reception phone, PINs and clocking.
export { CLOCK_ACTIONS, clock, deviceNotRegistered, identify, matchShift, openSession } from './clock.service';
export type { ClockAction, ClockInput, ClockResult, ClockState, KioskContext, KioskPerson, PlannedShift } from './clock.service';
export {
  DISPLAY_LOCALES,
  kioskContextOf,
  kioskDeviceForKey,
  kioskSetupOf,
  listKioskDevices,
  registerKioskDevice,
  revokeKioskDevice,
  updateKioskDevice,
} from './devices.service';
export type { DeviceInput, KioskDeviceSession, KioskDeviceView, KioskSetupHotel } from './devices.service';
export { assignPin, listPinStates, pinCardOf, pinStateOf } from './pins.service';
export type { PinCard, PinList, PinPerson, PinState } from './pins.service';
export { assertTimeClockOn, hasActivePin, revokePinOf, timeClockOn } from './shared';
